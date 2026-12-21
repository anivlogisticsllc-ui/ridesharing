const cases = [
  [
    "cmxl45cpq000h8h1c5edi12ft",
    "cmxixrr070001ju08lmf2hdqh",
    "pi_3Um0m2HYRf6Xw2Dx10ITYnHB",
    6024,
    3012,
    "CANCELLED"
  ],
  [
    "cmxig7rfj0001jm082jmu7nzs",
    "cmx83tv81000p8hawc1nzra0x",
    "pi_3UlKrBHYRf6Xw2Dx1Hs4fsV8",
    1381,
    332,
    "COMPLETED"
  ],
  [
    "cmxdoawkn0001i908d8jwznlf",
    "cmxdoa1aq00018h2wfjykd06x",
    "pi_3Uk7jyHYRf6Xw2Dx1znjzU8j",
    6551,
    4694,
    "COMPLETED"
  ]
];
// Preview by default. Stripe access is read-only in both modes.
const check = require("node:assert/strict");
async function main() {
  require("@next/env").loadEnvConfig(process.cwd(), true);
  const apply = process.argv[2] === "--apply" && process.argv.length === 3;
  check(apply || process.argv.length === 2);
  const key = process.env.STRIPE_SECRET_KEY;
  check(key?.startsWith("sk_test_"));
  const url = new URL(process.env.DATABASE_URL);
  check(/^ep-blue-block-af37mm1v(-pooler)?\.c-2\.us-west-2\.aws\.neon\.tech$/.test(url.hostname));
  check(url.pathname === "/neondb" && (url.searchParams.get("schema") || "public") === "public");
  const stripe = require("stripe")(key);
  const verified = [];
  for (const [id,rideId,intent,amount,fare,status] of cases) {
    const pi = await stripe.paymentIntents.retrieve(intent, {expand:["latest_charge"]});
    const ch = pi.latest_charge;
    check(pi.id === intent && pi.livemode === false && pi.currency === "usd" && pi.amount === amount);
    check(pi.status === "canceled" && pi.cancellation_reason === "expired" && pi.canceled_at > 0);
    check(pi.amount_received === 0 && pi.amount_capturable === 0);
    check(ch?.payment_intent === intent && ch.livemode === false && ch.captured === false &&
      ch.amount_captured === 0 && ch.amount_refunded === 0 && !ch.disputed);
    verified.push({id,rideId,intent,amount,fare,status,canceledAt:new Date(pi.canceled_at*1000)});
  }
  const {PrismaClient} = require("@prisma/client");
  const db = new PrismaClient({datasourceUrl:url.href});
  try {
    const changes = await db.$transaction(async tx => {
      const result = [];
      for (const {id,rideId,intent,amount,fare,status,canceledAt} of verified) {
        const row = await tx.ridePayment.findUniqueOrThrow({where:{id},include:{ride:true}});
        const done = row.status === "CANCELED" && row.canceledAt?.getTime() === canceledAt.getTime();
        check(done || (row.status === "AUTHORIZED" && !row.canceledAt));
        const where = {id,rideId,stripePaymentIntentId:intent,amountCents:amount,finalAmountCents:fare,
          provider:"STRIPE",paymentType:"CARD",currency:"usd",capturedAt:null,stripeChargeId:null,
          failedAt:null,tipAmountCents:0,tipSelectedAt:null,tipChargedAt:null,stripeTipChargeId:null,
          refunds:{none:{}},disputes:{none:{}},cancellationFee:null,cardFeeState:null,
          ride:{status},updatedAt:row.updatedAt,status:row.status};
        check(await tx.ridePayment.count({where}) === 1);
        check(await tx.ridePayment.count({where:{rideId}}) === 1);
        check(await tx.rideCancellationFee.count({where:{rideId}}) === 0);
        if (apply && !done) {
          const update = await tx.ridePayment.updateMany({where,data:{status:"CANCELED",canceledAt}});
          check(update.count === 1);
        }
        result.push({rideId,status,canceledAt,result:done?"Already reconciled":apply?"Reconciled":"Preview only"});
      }
      return result;
    },{isolationLevel:"Serializable",timeout:30000});
    console.table(changes);
  } finally {await db.$disconnect();}
}
main().catch(e=>{console.error("Stopped. Check sandbox, database and payment evidence.",e?.code || "Verification failed");process.exitCode=1;});
