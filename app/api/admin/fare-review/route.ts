import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";

function answer(message:string,status=200,lines:string[]=[]){
  return Response.json({message,lines},{status,headers:{"Cache-Control":"private, no-store"}});
}
const usd=(v:number)=>"$"+(v/100).toFixed(2);

export async function POST(req:Request){
  const session=await getServerSession(authOptions);
  const id=(session?.user as {id?:string}|undefined)?.id;
  if (!id || !await prisma.user.findFirst({where:{id,role:"ADMIN"},select:{id:true}}))
    return answer("Administrator access required.",403);
  if (process.env.NODE_ENV!=="development" || process.env.VERCEL ||
      !process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_"))
    return answer("Verification requires a local development server with a Stripe test key.",403);
  if (req.headers.get("X-HDRIVEN-Review")!=="1" || req.headers.get("origin")!==new URL(req.url).origin)
    return answer("Open this page on the local development server.",403);
  const body=await req.json().catch(()=>null);
  if (typeof body?.paymentId!=="string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(body.paymentId))
    return answer("Invalid payment reference.",400);
  try {
    const p=await prisma.ridePayment.findUnique({where:{id:body.paymentId},include:{
      rider:{select:{stripeCustomerId:true}},cancellationFee:true,recoverySource:true,
      _count:{select:{disputes:true,refunds:true}},
      ride:{include:{meter:true,transactions:true,bookings:true,_count:{select:{ridePayments:true}}}}
    }});
    if (!p || p.updatedAt.toISOString()!==body.updatedAt || p.ride.status!=="COMPLETED" ||
        p.paymentType!=="CARD" || p.provider!=="STRIPE" || p.currency.toLowerCase()!=="usd" ||
        p.cancellationFee || p.recoverySource || !p.stripePaymentIntentId)
      return answer("Refresh the list and review the ride and payment references.",409);
    const r=p.ride;
    const swap=await prisma.finalAuthorization.findUnique({where:{rideId:r.id}});
    if (r._count.ridePayments!==1 || r.bookings.length!==1 || p._count.refunds || p._count.disputes ||
        (swap && (swap.paymentId!==p.id || ![swap.originalId,swap.replacementId].includes(p.stripePaymentIntentId))))
      return answer("Review all attempts, refunds and disputes on this ride. Do not retry collection.",409);
    const refs=swap?[swap.originalId,swap.replacementId]:[p.stripePaymentIntentId];
    const intents=await Promise.all(refs.map(ref=>stripe.paymentIntents.retrieve(ref,{expand:["latest_charge"]})));
    const customer=p.rider.stripeCustomerId;
    const booking=r.bookings[0];
    if (!customer || (p.stripeCustomerId && p.stripeCustomerId!==customer) ||
        intents.some((i,k)=>i.livemode || i.id!==refs[k] || i.customer!==customer || i.currency!=="usd" ||
          i.metadata.kind!=="ride_authorization" || i.metadata.rideId!==r.id || i.metadata.riderId!==p.riderId ||
          (i.metadata.bookingId && i.metadata.bookingId!==booking.id) ||
          (i.metadata.driverId && i.metadata.driverId!==r.driverId)) ||
        (swap && (intents[1].metadata.replaces!==swap.originalId || intents[1].metadata.paymentId!==p.id)))
      return answer("Unable to match Stripe to this rider and ride. Check the original references manually.",409);
    const lines=intents.map((i,k)=>(k?"Replacement":"Original")+" · "+i.status+" · Received "+usd(i.amount_received)+" · Capturable "+usd(i.amount_capturable));
    const result=(message:string)=>answer(message,200,lines);
    if (intents.some(i=>{
      const c=i.latest_charge;
      return typeof c==="string" || (c && (c.disputed || c.refunded || c.amount_refunded || c.livemode || c.payment_intent!==i.id)) ||
        (i.amount_received>0 && (!c || !c.captured || c.amount_captured!==i.amount_received));
    })) return result("Inspect the charge, refunds and disputes in Stripe. Do not retry payment.");
    const pi=intents[intents.length-1];
    if (swap && (intents[0].status!=="canceled" || intents[0].amount_received || !swap.linkedAt ||
        p.stripePaymentIntentId!==pi.id)) return result("Check both authorizations and the replacement link before any further action.");
    const fare=r.totalPriceCents;
    const tip=p.tipSelectedAt ? p.tipAmountCents ?? 0 : 0;
    const total=fare+tip;
    if (pi.status==="succeeded" || pi.amount_received || p.capturedAt || p.status==="SUCCEEDED"){
      if (pi.status!=="succeeded" || pi.amount_received!==total || total<=0 || !p.capturedAt ||
          p.status!=="SUCCEEDED" || p.finalAmountCents!==total || (tip>0 && p.tipStatus!=="SUCCEEDED"))
        return result("The payment records disagree. Reconcile the captured amount and tip before any further action. Do not charge again.");
      if (r.transactions.length!==1 || r.transactions[0].driverId!==r.driverId || r.transactions[0].grossAmountCents!==total)
        return result("Stripe received the payment. Review the driver ledger only. Do not charge again.");
      return result("Stripe received the recorded total and driver gross matches. No collection needed.");
    }
    if (r.transactions.length) return result("A driver transaction already exists. Check its source and all payments before taking action.");
    if (pi.status==="canceled") return result("This authorization is closed. Check for another payment and validate the fare. A canceled hold alone does not establish debt.");
    if (pi.status!=="requires_capture") return result("Check the payment timeline and any pending rider action in Stripe. Do not retry while the outcome is unclear.");
    if (p.status!=="AUTHORIZED" || !r.meter?.stoppedAt || r.meter.fareCents!==fare ||
        booking.finalAmountCents!==fare || p.finalAmountCents!==fare || pi.amount!==p.amountCents ||
        fare<=0 || tip<0 || !r.usagePolicy || r.usageFareCents!==fare || r.usageFeeCents===null ||
        !r.tripCompletedAt || r.tripCompletedAt.getTime()<Date.now()-30*86400000)
      return result("Manual review required. Check the trip duration, mileage, pricing history, booking and original authorization. Do not collect from this preview.");
    if (p.tipStatus==="ELIGIBLE" && p.tipEligibleUntil && p.tipEligibleUntil.getTime()>Date.now())
      return result("The tipping window is open. Wait for the rider or timeout worker.");
    return result(total>pi.amount_capturable ?
      "Hold is short by "+usd(total-pi.amount_capturable)+". Review the selected tip and fare for possible replacement authorization. No payment was attempted." :
      "The hold covers the recorded total. Check the timeout worker and capture history before considering a retry.");
  } catch {
    return answer("Verification unavailable. Check the sandbox account and payment reference. No changes made.",502);
  }
}
