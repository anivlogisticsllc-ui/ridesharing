import { prisma } from "@/lib/prisma";

// Admin display only. Never create a balance or infer a collectible debt here.
export async function adminFareReview(now = new Date()) {
  const swaps = await prisma.finalAuthorization.findMany({
    select:{rideId:true,paymentId:true,originalId:true,replacementId:true,
      fareCents:true,tipCents:true,originalCents:true,linkedAt:true}
  });
  const byRide = new Map(swaps.map(s=>[s.rideId,s] as const));
  const card = {provider:"STRIPE",paymentType:"CARD",cancellationFee:null} as const;
  const rides = await prisma.ride.findMany({
    where:{
      status:"COMPLETED",ridePayments:{some:card,none:{recoverySource:{isNot:null}}},
      OR:[
        {id:{in:swaps.map(s=>s.rideId)}},
        {transactions:{none:{}}},
        {ridePayments:{some:{...card,OR:[{capturedAt:null},{status:{not:"SUCCEEDED"}}]}}}
      ]
    },
    select:{
      id:true,originCity:true,destinationCity:true,tripCompletedAt:true,totalPriceCents:true,
      driverId:true,driver:{select:{name:true}},
      transactions:{select:{driverId:true,grossAmountCents:true}},
      ridePayments:{where:card,orderBy:{createdAt:"desc"},select:{
        id:true,riderId:true,rider:{select:{name:true,email:true}},updatedAt:true,
        currency:true,status:true,amountCents:true,finalAmountCents:true,capturedAt:true,
        stripePaymentIntentId:true,tipEligibleUntil:true,tipSelectedAt:true,
        tipAmountCents:true,tipStatus:true,tipChargedAt:true,
        _count:{select:{refunds:true,disputes:true}}
      }}
    },orderBy:{tripCompletedAt:"desc"}
  });
  const rows = [];
  for (const ride of rides) {
    const attempts=ride.ridePayments;
    if (!attempts.length || attempts.some(p=>p.currency.toLowerCase()!=="usd" ||
        p.status==="REFUNDED" || p._count.refunds || p._count.disputes)) continue;
    const swap=byRide.get(ride.id);
    const captured=attempts.filter(p=>p.capturedAt || p.status==="SUCCEEDED");
    const p=captured[0] ?? attempts[0];
    const settled=p.status==="SUCCEEDED" && !!p.capturedAt;
    const ledger=ride.transactions.filter(t=>t.driverId===ride.driverId);
    const open=attempts.filter(a=>a.status==="AUTHORIZED" || a.status==="PENDING");
    const fare=swap?.fareCents ?? ride.totalPriceCents;
    const tip=swap?.tipCents ?? (p.tipSelectedAt ? p.tipAmountCents ?? 0 : 0);
    const total=fare+tip;
    const hold=swap?.originalCents ?? (p.status==="AUTHORIZED" ? p.amountCents : null);
    let issue="";
    if (captured.length>1 || open.length>1 || (settled && open.length)) {
      issue="Multiple payment attempts need review. Verify all charges before taking action.";
    } else if (captured.length && !settled) {
      issue="Capture time and payment status disagree.";
    } else if (settled) {
      if (!ledger.length) issue="Capture recorded. Driver transaction missing.";
      else if (!swap) continue;
      else if (!swap.linkedAt || swap.paymentId!==p.id || swap.replacementId!==p.stripePaymentIntentId ||
          p.finalAmountCents!==total || ledger.length!==1 || ledger[0].grossAmountCents!==total ||
          (tip>0 && (p.tipStatus!=="SUCCEEDED" || !p.tipChargedAt || p.tipAmountCents!==tip))) {
        issue="Replacement payment and settlement records need review.";
      }
    } else {
      if (p.tipEligibleUntil && p.tipEligibleUntil>now && !p.tipSelectedAt &&
          p.tipStatus==="ELIGIBLE") continue;
      if (swap) issue="Replacement authorization started. Capture unconfirmed.";
      else if (p.status==="FAILED" || p.status==="CANCELED") issue="Payment failed or was canceled. Verify the remaining balance.";
      else if (hold!==null && total>hold) issue="Recorded authorization is below the fare and selected tip.";
      else issue="Completed ride with no confirmed capture.";
    }
    rows.push({
      state:issue?"NEEDS ATTENTION":"RECOVERED",rideId:ride.id,riderId:p.riderId,rider:p.rider,
      fareCents:total,updatedAt:p.updatedAt,
      source:{stripePaymentIntentId:swap?.originalId ?? p.stripePaymentIntentId,
        ride:{originCity:ride.originCity,destinationCity:ride.destinationCity,
          tripCompletedAt:ride.tripCompletedAt,driver:ride.driver}},
      review:{issue,hold,fare,tip,paymentId:p.id,replacement:swap?.replacementId,
        capturedAt:p.capturedAt,status:p.status}
    });
  }
  const history=rows.filter(r=>r.state==="RECOVERED")
    .sort((a,b)=>b.updatedAt.getTime()-a.updatedAt.getTime()).slice(0,100);
  return [...rows.filter(r=>r.state==="NEEDS ATTENTION"),...history];
}
