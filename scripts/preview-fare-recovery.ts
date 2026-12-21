import { config } from "dotenv";
config({path:[".env.development.local",".env.local",".env.development",".env"], quiet:true});

async function main() {
  const {timeoutCutoff} = await import("../lib/payments/rideTimeout");
  const cutoff = timeoutCutoff();
  const recovery = Date.parse(process.env.HDRIVEN_RECOVERY_TEST_FROM ?? "");
  console.log({cutoff, recoveryFrom:Number.isFinite(recovery)?new Date(recovery):"missing or invalid"});
  if (!cutoff || process.env.VERCEL || process.env.NODE_ENV === "production") {
    console.error("Local sandbox settings required."); process.exitCode=1; return;
  }
  const {prisma} = await import("../lib/prisma");
  try {
    const {stripe} = await import("../lib/stripe");
    const {processOne} = await import("../lib/payments/runRideTimeouts");
    const rideId = process.argv[2];
    const rows = await prisma.ridePayment.findMany({
      where:{provider:"STRIPE",paymentType:"CARD",stripePaymentIntentId:{not:null},
        ...(rideId ? {rideId} : {capturedAt:null,ride:{status:"COMPLETED",tripCompletedAt:{gte:cutoff}}})},
      orderBy:{createdAt:"desc"},take:10,
      include:{ride:true,recoverySource:true}
    });
    console.log("Matching payments (up to 10):",rows.length);
    for (const p of rows) {
      if (!p.stripePaymentIntentId) continue;
      const pi = await stripe.paymentIntents.retrieve(p.stripePaymentIntentId,{expand:["latest_charge"]});
      const ch = typeof pi.latest_charge === "object" ? pi.latest_charge : null;
      const at = p.ride.tripCompletedAt;
      console.log({
        rideId:p.rideId, local:p.status, fareCents:p.finalAmountCents, completed:at,
        deadline:p.tipEligibleUntil, recoveryActive:!!at && at.getTime()>=recovery,
        balance:p.recoverySource?.state ?? null, stripe:pi.status, reason:pi.cancellation_reason,
        hold:pi.amount,received:pi.amount_received,capturable:pi.amount_capturable,
        captured:ch?.captured,capturedCents:ch?.amount_captured,refunded:ch?.refunded,
        refundedCents:ch?.amount_refunded, ledgerRows:await prisma.transaction.count({where:{rideId:p.rideId}}),
        preview:await processOne(p.id,cutoff,false),
      });
    }
  } finally { await prisma.$disconnect(); }
}
main().catch(e=>{console.error("Preview failed", e?.code ?? e?.name);process.exitCode=1;});
