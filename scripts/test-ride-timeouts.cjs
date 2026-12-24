const fs = require("node:fs");
const ts = require("typescript");
const assert = require("node:assert/strict");
const env = { STRIPE_SECRET_KEY:"sk_test_mock", HDRIVEN_FINALIZE_TEST_FROM:new Date(Date.now()-600000).toISOString() };
env.HDRIVEN_RECOVERY_TEST_FROM=env.HDRIVEN_FINALIZE_TEST_FROM;
const logs = [];
function load(name, deps = {}) {
  const source = fs.readFileSync("lib/payments/"+name+".ts","utf8");
  const js = ts.transpileModule(source, {compilerOptions:{
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2020
  }}).outputText;
  const out = {};
  Function("exports","require","process","console",js)(out, k=>deps[k], {env},
    {info:()=>{},log:(_,v)=>logs.push(v), error:()=>logs.push("ERROR")});
  return out;
}
const timer = load("rideTimeout");
const enums = new Proxy({}, {get:()=>new Proxy({}, {get:(_,k)=>k})});
let p, pi, race, captures = [], writes = 0;
function reset() {
  race = false;
  const at = Date.now()-301000;
  p = {id:"p", rideId:"r", riderId:"u", provider:"STRIPE", paymentType:"CARD",
    currency:"usd", status:"AUTHORIZED", stripePaymentIntentId:"pi", amountCents:1500,
    finalAmountCents:1000, tipEligibleUntil:new Date(at+300000), tipStatus:"ELIGIBLE",
    refunds:[], disputes:[], updatedAt:new Date(at),
    ride:{status:"COMPLETED", tripCompletedAt:new Date(at), driverId:"d", usageFareCents:1000,
      bookings:[{id:"b", riderId:"u", status:"COMPLETED", paymentType:"CARD", finalAmountCents:1000}]}};
  pi = {id:"pi", status:"requires_capture", amount:1500, currency:"usd", capture_method:"manual",
    amount_capturable:1500, amount_received:0, metadata:{kind:"ride_authorization",rideId:"r",riderId:"u",bookingId:"b"},
    latest_charge:{id:"ch", payment_intent:"pi", amount_captured:0}};
}
const prisma = { finalAuthorization:{findUnique:()=>null}, rideCancellationFee:{count:()=>0}, ridePayment:{
  findMany:()=>[{id:"p"}], findUnique:()=>p, count:()=>1,
  findFirst:({where})=>where.id==="p"?p:null,
  updateMany:({data})=>{
    if (race) return {count:0};
    writes++;
    Object.assign(p,data);
    return {count:1};
  }
}};
let balance;
Object.assign(prisma, { $transaction:fn=>fn(prisma), $queryRaw:()=>[], transaction:{count:()=>0},
  fareRecovery:{findUnique:()=>balance,create:({data})=>{balance=data;}} });
const deps = { "./finalAuthorization":{replacementEnabled:()=>true},"@prisma/client":enums, "@/lib/prisma":{prisma},
  "@/lib/stripe":{stripe:{paymentIntents:{retrieve:()=>pi}}},
  "@/lib/payments/captureFinalCardPayment":{captureFinalCardPayment:args=>{
    assert.equal(args.expectedIntentId,"pi");
    captures.push(p.finalAmountCents+p.tipAmountCents);
    p.status="SUCCEEDED";
    return {ok:true};
  }},
  "./rideTimeout":timer};
deps["./finalizeExpiredRidePayment"]=load("finalizeExpiredRidePayment",deps);
const {runRideTimeouts}=load("runRideTimeouts",deps);
async function check(expected,apply=true) {
  await runRideTimeouts(apply);
  assert.equal(logs.pop(),expected);
}
(async()=>{
  reset();
  assert.equal(timer.tipWindowMs,300000);
  env.NODE_ENV="production";
  await assert.rejects(runRideTimeouts(true));
  Object.assign(env,{VERCEL:"1",VERCEL_ENV:"production",VERCEL_PROJECT_ID:"test",
    HDRIVEN_TEST_PROJECT_ID:"test",HDRIVEN_HOSTED_TIMEOUTS:"true",HDRIVEN_QUEUE_SECRET:"a".repeat(64),
    HDRIVEN_USAGE_SANDBOX:"true",HDRIVEN_CARD_FEE_SANDBOX:"true"});
  assert.equal(timer.timeoutCutoff(),null);
  env.HDRIVEN_HOSTED_TEST_FROM=env.HDRIVEN_FINALIZE_TEST_FROM;
  await check("WOULD_FINALIZE",false);
  for(const [key,value] of Object.entries({VERCEL_ENV:"preview",VERCEL_PROJECT_ID:"other",
    STRIPE_SECRET_KEY:"sk_live_mock",HDRIVEN_QUEUE_SECRET:"",HDRIVEN_HOSTED_TIMEOUTS:"false"})){
    const previous=env[key];
    env[key]=value;
    assert.equal(timer.timeoutCutoff(),null);
    env[key]=previous;
  }
  delete env.VERCEL;
  env.NODE_ENV="development";
  await check("WOULD_FINALIZE",false);
  assert.equal(writes,0);
  pi.livemode=true; await check("REVIEW_IDENTITY");
  reset(); pi.metadata.bookingId="wrong"; await check("REVIEW_IDENTITY");
  reset(); p.paymentType="CASH"; await check("SKIPPED");
  reset(); p.ride.bookings[0].originalPaymentType="CASH"; await check("REVIEW_LOCAL");
  reset(); p.ride.tripCompletedAt=new Date(0); p.tipEligibleUntil=new Date(300000); await check("SKIPPED");
  reset(); p.ride.tripCompletedAt=new Date(); p.tipEligibleUntil=new Date(Date.now()+300000); await check("SKIPPED");
  reset(); race=true; await check("SKIPPED");
  reset(); await check("CAPTURED"); await check("SKIPPED");
  reset(); Object.assign(p,{tipStatus:"PENDING",tipSelectedAt:new Date(),tipPercent:15,tipAmountCents:150});
  await check("CAPTURED");
  reset(); Object.assign(p,{tipStatus:"SKIPPED",tipAmountCents:0}); await check("CAPTURED");
  reset(); Object.assign(pi,{status:"canceled",canceled_at:123,amount_capturable:0});
  pi.canceled_at=null; await check("REVIEW_CANCELED"); pi.canceled_at=123;
  pi.cancellation_reason="duplicate"; await check("REVIEW_CANCELED");
  pi.cancellation_reason="expired";
  delete env.HDRIVEN_RECOVERY_TEST_FROM; await check("REVIEW_CANCELED");
  env.HDRIVEN_RECOVERY_TEST_FROM=env.HDRIVEN_FINALIZE_TEST_FROM;
  Object.assign(pi.latest_charge,{captured:false,amount:1500,currency:"usd",refunded:true,amount_refunded:1500});
  pi.latest_charge.amount_captured=335; await check("REVIEW_REFUND");
  pi.latest_charge.amount_captured=0; pi.latest_charge.amount_refunded=500; await check("REVIEW_REFUND");
  pi.latest_charge.amount_refunded=1500; pi.amount_received=335; await check("REVIEW_REFUND");
  pi.amount_received=0; pi.latest_charge.disputed=true; await check("REVIEW_IDENTITY");
  pi.latest_charge.disputed=false; pi.cancellation_reason="duplicate"; await check("REVIEW_CANCELED");
  pi.cancellation_reason=null;
  await check("WOULD_SYNC_CANCEL",false); await check("UNCOLLECTED");
  assert.equal(p.status,"CANCELED");
  assert.equal(balance.fareCents,1000); await check("SKIPPED");
  balance=null; reset(); Object.assign(p,{tipStatus:"PENDING",tipAmountCents:150,tipSelectedAt:new Date()});
  Object.assign(pi,{status:"canceled",canceled_at:123,amount_capturable:0});
  await check("UNCOLLECTED"); assert.equal(p.tipStatus,"FAILED"); assert.equal(balance.fareCents,1000);
  reset(); pi.status="processing"; await check("PROCESSING");
  reset(); Object.assign(p,{tipStatus:"PENDING",tipSelectedAt:new Date(),tipPercent:15,tipAmountCents:150});
  pi.amount=pi.amount_capturable=p.amountCents=1100;
  await check("WOULD_REPLACE_AUTHORIZATION",false);
  await check("CAPTURED");
  assert.equal(p.tipAmountCents,150);
  assert.equal(p.tipStatus,"PENDING");
  reset(); pi.amount=pi.amount_capturable=p.amountCents=900;
  await check("WOULD_REPLACE_AUTHORIZATION",false);
  await check("CAPTURED");
  assert.deepEqual(captures,[1000,1150,1000,1150,1000]);
  console.log("PASS: sandbox gates, preview, deadline, identity, CASH, race, retry, tip, skip, expiration, released holds and refund guards");
})().catch(e=>{console.error(e);process.exitCode=1});
