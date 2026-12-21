// Card accounting tests. No database or Stripe requests.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
function load(file, deps = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  Function("exports","require",code)(exports, name => deps[name]);
  return exports;
}
const rules=load("lib/payments/usageBands.ts");
const deduction=load("lib/payments/cardDeduction.ts");
const enums=new Proxy({}, {get:()=>new Proxy({}, {get:(_,key)=>key})});
const {buildDriverPayoutView}=load("lib/payouts/buildDriverPayoutView.ts",{
  "@/lib/payments/cardDeduction":deduction,
  "@/lib/payments/usageBands":rules,
  "@/lib/payments/rideUsageSnapshot":load("lib/payments/rideUsageSnapshot.ts"),
  "@prisma/client":enums,
  "./readDriverCancellationCompensation":{readDriverCancellationCompensation:async()=>[]},
  "./cancellationPayoutPlan":{cancellationPayoutEnabled:()=>true,
    readCancellationPayoutPlan:async()=>({allocations:[],unallocated:[],blockedReason:null})}
});
const at=new Date("2026-12-19T22:00Z");
const ride={id:"r",status:"COMPLETED",departureTime:at,tripCompletedAt:at,totalPriceCents:779,
  usagePolicy:"bands:v",usageFareCents:779,usageFeeCents:50,deductCardFee:true,driverId:"d"};
const booking={id:"b",rideId:"r",ride,riderId:"u",createdAt:at,paymentType:"CARD",baseAmountCents:779};
const payment={id:"p",rideId:"r",ride,riderId:"u",paymentType:"CARD",provider:"STRIPE",status:"SUCCEEDED",
  capturedAt:at,stripePaymentIntentId:"pi_mock",stripeChargeId:"ch_mock",baseAmountCents:779,
  tipStatus:"SUCCEEDED",tipAmountCents:76,finalAmountCents:855,cardFeeState:"PENDING",refunds:[]};
const many=(...rows)=>({findMany:async()=>rows});
const db={user:{findUnique:async()=>({role:"DRIVER"})},booking:many(booking),ridePayment:many(payment),
  usageFeeVersion:many({id:"v",bands:rules.proposedBands}),dispute:many(),refund:many(),payout:many(),membershipCharge:many()};
const charge={payment_intent:"pi_mock",id:"ch_mock",paid:true,captured:true,status:"succeeded",currency:"usd",
  amount_captured:855,balance_transaction:{source:"ch_mock",id:"txn_mock",currency:"usd",amount:855,fee:55,net:800}};
let writes=0;
const prisma={ridePayment:{findUnique:async()=>({...payment}),updateMany:async({where,data})=>{
  if(payment.cardFeeState!==where.cardFeeState)return {count:0};
  Object.assign(payment,data);
  return {count:1};
}},transaction:{updateMany:async({where,data})=>{
  assert.equal(where.netAmountCents,805);
  assert.equal(data.netAmountCents,750);
  writes++;
  return {count:1};
}},$transaction:async fn=>fn(prisma)};
const {recordRideCardFee}=load("lib/payments/recordRideCardFee.ts",{
  "@/lib/prisma":{prisma},"@/lib/stripe":{stripe:{charges:{retrieve:async()=>charge}}}
});
// The current Pacific week is always present, even when it has no rides.
function rideWeek(view) {
  const weeks = view.weeklyPayouts.filter(w => w.rides.some(r => r.rideId === ride.id));
  assert.equal(weeks.length, 1, "Expected exactly one payout week for the test ride");
  return weeks[0];
}
async function test(){
  const view=()=>buildDriverPayoutView("d",db);
  const pending=await view();
  assert.ok(rideWeek(pending).payoutBlockedReason);
  assert.equal(pending.transactions[0].payoutEligible,false);
  await Promise.all([recordRideCardFee("pi_mock"),recordRideCardFee("pi_mock")]);
  await recordRideCardFee("pi_mock");
  assert.equal(writes,1);
  const result=await view();
  const row=result.transactions[0], week=rideWeek(result);
  assert.equal(row.tipIncludedCents,76);
  assert.equal(row.grossAmountCents,855);
  assert.equal(row.serviceFeeCents,50);
  assert.equal(row.netAmountCents,750);
  assert.equal(row.netAfterDisputeFeeCents,750);
  assert.equal(week.cardProcessingCents,55);
  assert.equal(week.finalTransferAmountCents,750);
  assert.equal(week.payoutBlockedReason,null);
  ride.deductCardFee=false;
  assert.equal((await view()).transactions[0].netAmountCents,805);
  ride.deductCardFee=true;
  payment.cardFeeState="REVIEW";
  assert.ok(rideWeek(await view()).payoutBlockedReason);
  booking.paymentType="CASH";
  assert.equal((await view()).transactions[0].cardDeductedCents,0);
  assert.ok(deduction.cardDeduction(true,true,90,80).hold);
  console.log("PASS: verified capture, retries, tip, usage, weekly net, legacy, CASH and holds");
}
test().catch(err=>{console.error(err);process.exitCode=1});
