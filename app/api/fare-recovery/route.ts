import { adminFareReview } from "@/lib/payments/adminFareReview";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import { timeoutCutoff } from "@/lib/payments/rideTimeout";
import { captureFinalCardPayment, reconcileSucceededCardPayment } from "@/lib/payments/captureFinalCardPayment";
import { recordRideCardFee } from "@/lib/payments/recordRideCardFee";

export const dynamic = "force-dynamic";
const reply = (message:string,status=409) => Response.json({message},{status});
async function actor() {
  const session = await getServerSession(authOptions);
  const id = (session?.user as {id?:string}|undefined)?.id;
  if (!id) return null;
  return prisma.user.findUnique({where:{id},select:{id:true,role:true,stripeCustomerId:true}});
}
const active = {in:["OPEN","PAYING"]};
export async function GET(req:Request) {
  const user = await actor();
  if (!user) return reply("Sign in required",401);
  const admin = new URL(req.url).searchParams.has("admin");
  if (admin && user.role !== "ADMIN") return reply("Forbidden",403);
  const select = {
    rideId:true,state:true,fareCents:true,updatedAt:true,
    source:{select:{ride:{select:{originCity:true,destinationCity:true,tripCompletedAt:true}}}}
  } as const;
  const headers = {"Cache-Control":"private, no-store"};
  if (admin) {
    const fields = {...select,riderId:true,waivedBy:true,reason:true,paymentId:true,
      source:{select:{stripePaymentIntentId:true,ride:{select:{
        ...select.source.select.ride.select,driver:{select:{name:true}}
      }}}}
    } as const;
    const [open,history] = await Promise.all([
      prisma.fareRecovery.findMany({where:{state:active},select:fields,orderBy:{createdAt:"asc"}}),
      prisma.fareRecovery.findMany({where:{state:{in:["PAID","WAIVED"]}},select:fields,
        orderBy:{updatedAt:"desc"},take:100})
    ]);
    const list = [...open,...history.filter(h=>!open.some(o=>o.rideId===h.rideId))];
    const people = await prisma.user.findMany({
      where:{id:{in:list.flatMap(r=>r.waivedBy?[r.riderId,r.waivedBy]:[r.riderId])}},
      select:{id:true,name:true,email:true}
    });
    const payments = await prisma.ridePayment.findMany({
      where:{id:{in:list.flatMap(r=>r.paymentId?[r.paymentId]:[])}},
      select:{id:true,stripePaymentIntentId:true,status:true}
    });
    const existing = new Set(list.map(r=>r.rideId));
    const review = (await adminFareReview()).filter(r=>!existing.has(r.rideId));
    return Response.json({rows:[...review,...list.map(r=>({...r,
      rider:people.find(u=>u.id===r.riderId),
      actor:people.find(u=>u.id===r.waivedBy)?.name,
      recovery:payments.find(p=>p.id===r.paymentId)
    }))]},{headers});
  }
  const rows = await prisma.fareRecovery.findMany({
    where:{state:active,riderId:user.id},select,orderBy:{createdAt:"asc"}
  });
  const card = !admin && rows.length ? await prisma.paymentMethod.findFirst({
    where:{userId:user.id,provider:"STRIPE",isDefault:true},
    select:{id:true,last4:true}
  }) : null;
  return Response.json({rows,card},{headers:{"Cache-Control":"private, no-store"}});
}

export async function POST(req:Request) {
  if (req.headers.get("x-hdriven-fare") !== "1" ||
      req.headers.get("sec-fetch-site") !== "same-origin" ||
      !req.headers.get("content-type")?.startsWith("application/json")) return reply("Forbidden",403);
  const user = await actor();
  if (!user) return reply("Sign in required",401);
  const cutoff = timeoutCutoff();
  if (!cutoff) return reply("Sandbox recovery disabled",403);
  const body = await req.json().catch(()=>null);
  if (!body || typeof body.rideId !== "string" || !["pay","waive","check"].includes(body.action))
    return reply("Invalid request",400);
  const waive = body.action === "waive";
  if (waive && user.role !== "ADMIN") return reply("Forbidden",403);
  const due = await prisma.fareRecovery.findFirst({where:{
    rideId:body.rideId,state:active,...(waive?{}:{riderId:user.id})
  }});
  if (!due || due.updatedAt.toISOString() !== body.updatedAt || body.fareCents !== due.fareCents)
    return reply("Balance changed. Refresh the page.");
  const {rideId,riderId,sourceId,fareCents} = due;
  try {
    const source = await prisma.ridePayment.findUniqueOrThrow({
      where:{id:sourceId},include:{ride:true,rider:{select:{stripeCustomerId:true}}}
    });
    if (!source.stripePaymentIntentId || source.rideId !== rideId || source.riderId !== riderId ||
        source.status !== "CANCELED" || source.capturedAt || source.paymentType !== "CARD" ||
        source.finalAmountCents !== fareCents || source.ride.usageFareCents !== fareCents ||
        source.ride.status !== "COMPLETED" || !source.ride.tripCompletedAt ||
        source.ride.tripCompletedAt < cutoff || !source.ride.driverId ||
        await prisma.ridePayment.count({where:{rideId,id:{notIn:[sourceId,...(due.paymentId?[due.paymentId]:[])]}}}) ||
        await prisma.transaction.count({where:{rideId}})) return reply("Ride requires review.");
    const old = await stripe.paymentIntents.retrieve(source.stripePaymentIntentId);
    if (old.livemode || old.status !== "canceled" || old.amount_received || old.amount_capturable ||
        old.metadata.rideId !== rideId || old.metadata.riderId !== riderId ||
        old.metadata.kind !== "ride_authorization") return reply("Original charge requires review.");
    let payment = due.paymentId ? await prisma.ridePayment.findUniqueOrThrow({where:{id:due.paymentId}}) : null;
    if (payment && (payment.rideId !== rideId || payment.riderId !== riderId || payment.capturedAt ||
        payment.finalAmountCents !== fareCents || payment.tipAmountCents || payment.tipStatus !== "SKIPPED" ||
        payment.status !== "PENDING" || !payment.stripePaymentIntentId)) return reply("Payment requires review.");
    if (waive) {
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (reason.length < 5 || reason.length > 500) return reply("Provide a reason (5 to 500 characters).");
      if (payment?.stripePaymentIntentId) {
        const pi = await stripe.paymentIntents.retrieve(payment.stripePaymentIntentId);
        if (pi.livemode || pi.metadata.sourceId !== sourceId || pi.metadata.kind !== "fare_recovery" ||
            pi.amount_received || !["canceled","requires_payment_method","requires_action","requires_confirmation"].includes(pi.status))
          return reply("Resolve the pending payment before waiving.");
        const closed = pi.status === "canceled" ? pi : await stripe.paymentIntents.cancel(pi.id);
        if (closed.status !== "canceled" || closed.amount_received) return reply("Payment requires review.");
      }
      await prisma.$transaction(async tx=>{
        const changed = await tx.fareRecovery.updateMany({where:{rideId,state:due.state,updatedAt:due.updatedAt},
          data:{state:"WAIVED",reason,waivedBy:user.id}});
        if (!changed.count) throw Error("Stale");
        if (due.paymentId) await tx.ridePayment.update({where:{id:due.paymentId},data:{status:"CANCELED",canceledAt:new Date()}});
      });
      return reply("Fare waived. No payment collected.",200);
    }
    const customer = user.stripeCustomerId;
    if (!customer || old.customer !== customer) return reply("Original customer requires review.");
    const card = body.action === "pay" && typeof body.cardId === "string"
      ? await prisma.paymentMethod.findFirst({where:{id:body.cardId,userId:riderId,provider:"STRIPE",isDefault:true}}) : null;
    const method = card?.stripePaymentMethodId || card?.providerPaymentMethodId;
    if (body.action === "pay") {
      if (!card || !method || !method.startsWith("pm_")) return reply("Select a default card first.");
      const pm = await stripe.paymentMethods.retrieve(method);
      if (pm.livemode || pm.customer !== customer || pm.type !== "card" || pm.card?.last4 !== card.last4)
        return reply("Refresh and verify the saved card.");
    }
    if (!payment && card && method) {
      // No confirmation until one unique intent has won the database claim.
      const intent = await stripe.paymentIntents.create({
        customer,amount:fareCents,currency:"usd",capture_method:"manual",payment_method_types:["card"],
        metadata:{kind:"fare_recovery",sourceId,riderId,rideId},
      },{idempotencyKey:"fare-recovery-"+sourceId});
      if (intent.livemode || intent.status !== "requires_payment_method") return reply("Review required.");
      payment = await prisma.$transaction(async tx=>{
        const record = await tx.ridePayment.create({data:{
          rideId,riderId,amountCents:fareCents,baseAmountCents:fareCents,finalAmountCents:fareCents,
          status:"PENDING",paymentType:"CARD",stripePaymentIntentId:intent.id,stripeCustomerId:customer,
          paymentMethodId:card.id,tipAmountCents:0,tipStatus:"SKIPPED",tipSkippedAt:new Date(),
          idempotencyKey:"fare-recovery-"+sourceId,
        }});
        const claim = await tx.fareRecovery.updateMany({where:{rideId,state:"OPEN",updatedAt:due.updatedAt,paymentId:null},
          data:{paymentId:record.id,state:"PAYING",approvedAt:new Date()}});
        if (!claim.count) throw Error("Stale");
        return record;
      });
    }
    if (!payment?.stripePaymentIntentId) return reply("No payment in progress.");
    const intentId = payment.stripePaymentIntentId;
    let pi = await stripe.paymentIntents.retrieve(intentId,{expand:["latest_charge"]});
    if (pi.livemode || pi.customer !== customer || pi.metadata.sourceId !== sourceId ||
        pi.metadata.rideId !== rideId || pi.metadata.riderId !== riderId || pi.metadata.kind !== "fare_recovery" ||
        pi.amount !== fareCents || pi.currency !== "usd" || pi.capture_method !== "manual") return reply("Payment requires review.");
    if (pi.status === "requires_payment_method" && card && method) {
      if (due.paymentId) {
        await prisma.$transaction(async tx=>{
          const claim = await tx.fareRecovery.updateMany({where:{rideId,state:"PAYING",updatedAt:due.updatedAt},
            data:{approvedAt:new Date()}});
          if (!claim.count) throw Error("Stale");
          await tx.ridePayment.update({where:{id:payment!.id},data:{paymentMethodId:card.id}});
        });
      }
      pi = await stripe.paymentIntents.confirm(intentId,{payment_method:method,error_on_requires_action:true},
        {idempotencyKey:"fare-confirm-"+sourceId+"-"+due.updatedAt.getTime()});
    }
    if (pi.status === "requires_capture" && pi.amount_capturable === fareCents && !pi.amount_received) {
      const result = await captureFinalCardPayment({paymentId:payment.id,rideId,riderId,expectedIntentId:intentId});
      if (result.ok) return reply("Ride fare paid. Tip $0.00.",200);
    }
    if (pi.status === "succeeded") {
      const result = await reconcileSucceededCardPayment(pi,{paymentId:payment.id,finalFareCents:fareCents,tipAmountCents:0});
      if (result?.ok) {
        await recordRideCardFee(pi.id);
        return reply("Ride fare paid. Tip $0.00.",200);
      }
    }
    if (pi.status === "requires_payment_method")
      return Response.json({message:"Check your default card before trying again.",canRetry:true},{status:409});
    return reply("Payment pending or requires review. Check status before retrying.");
  } catch {
    console.warn("FARE_RECOVERY_CHECK",rideId);
    return reply("Payment or waiver unconfirmed. Refresh and check status before retrying.");
  }
}
