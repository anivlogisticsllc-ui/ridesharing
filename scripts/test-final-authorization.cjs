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
env.HDRIVEN_REPLACEMENT_SANDBOX="true";
function scenario(fare=1481,tip=296,mode="ok"){
  const q={id:"p",rideId:"r",riderId:"u",original:"old",held:fare===2132?2225:1500,fare,tip};
  const booking={id:"b",paymentType:"CARD",finalAmountCents:fare,stripePaymentIntentId:"old"};
  const p={...q,rider:{stripeCustomerId:"cus"},ride:{driverId:"d",status:"COMPLETED",
    tripCompletedAt:new Date(),meter:{stoppedAt:new Date(),fareCents:fare},
    usageFareCents:fare,bookings:[booking]},status:"AUTHORIZED",provider:"STRIPE",
    paymentType:"CARD",currency:"USD",amountCents:q.held,stripePaymentIntentId:"old",
    finalAmountCents:fare,tipAmountCents:tip,tipStatus:tip?"PENDING":"SKIPPED",
    tipSelectedAt:tip?new Date():null,tipPercent:tip?20:null,refunds:[],disputes:[]};
  let swap=null;
  const updateMany=target=>async({data})=>{Object.assign(target,data);return {count:1}};
  const prisma={ridePayment:{findUnique:async()=>structuredClone(p),count:async()=>1,updateMany:updateMany(p)},
    booking:{updateMany:updateMany(booking)},fareRecovery:{findUnique:async()=>null},
    rideCancellationFee:{count:async()=>0},$transaction:fn=>fn(prisma),
    finalAuthorization:{findUnique:async()=>swap,upsert:async({create})=>swap??=create,
      updateMany:args=>updateMany(swap)(args),update:args=>updateMany(swap)(args)}};
  const auth=(id,amount)=>({id,amount,amount_received:0,status:"requires_capture",
    amount_capturable:amount,latest_charge:{payment_intent:id,amount_captured:0}});
  const intents={old:{...auth("old",q.held),customer:"cus",currency:"usd",payment_method:"pm",
    capture_method:"manual",metadata:{kind:"ride_authorization",bookingId:"b",rideId:"r",riderId:"u"}}};
  const calls=[];
  const stripe={paymentMethods:{retrieve:async()=>({customer:"cus",type:"card"})},
    paymentIntents:{retrieve:async id=>structuredClone(intents[id]),
      create:async data=>{calls.push("draft");assert.equal(data.confirm,false);
        return intents.new={...data,id:"new",created:1,status:"requires_confirmation",amount_received:0}},
      confirm:async id=>{calls.push("confirm");if(mode==="decline")throw Error("declined");
        Object.assign(intents[id],auth(id,intents[id].amount))},
      cancel:async id=>{calls.push("release");assert.equal(id,"old");
        Object.assign(intents.old,{status:"canceled",amount_capturable:0,cancellation_reason:"abandoned"});
        if(mode==="lost")throw Error("lost")}}};
  const mod=load("finalAuthorization",{"@/lib/prisma":{prisma},"@/lib/stripe":{stripe},"./rideTimeout":timer});
  return {run:mode=>mod.replaceFinalAuthorization(q,mode),calls,p,booking,intents};
}
async function test(){
  for(const [s,lost] of [[scenario(),false],[scenario(2600,0),false],[scenario(1481,296,"lost"),true]]){
    const total=s.p.fare+s.p.tip;
    if(lost) await assert.rejects(s.run,/lost/);
    await s.run();
    assert.deepEqual(s.calls,["draft","confirm","release"]);
    assert.equal(s.p.amountCents,total);
    assert.equal(s.booking.stripePaymentIntentId,"new");
    assert.equal(s.intents.new.amount_capturable,total);
    await assert.rejects(s.run);
    assert.equal(s.calls.length,3);
  }
  function legacy() {
    const s=scenario(2132,426);
    Object.assign(s.p.ride,{usagePolicy:null,usageFareCents:null,usageFeeCents:null,
      totalPriceCents:2132,deductCardFee:false});
    return s;
  }
  const l=legacy();
  await assert.rejects(l.run);
  assert.equal(await l.run("inspectLocal"),"READY");
  assert.deepEqual(l.calls,[]);
  await l.run("repairLocal");
  assert.equal(l.intents.new.amount_capturable,2558);
  assert.deepEqual(l.calls,["draft","confirm","release"]);
  for(const change of [{usagePolicy:"bands:x"},{usageFareCents:2131},{usageFeeCents:213},
    {deductCardFee:true},{totalPriceCents:2131},{meter:null}]){
    const s=legacy();Object.assign(s.p.ride,change);
    await assert.rejects(s.run("repairLocal"));assert.deepEqual(s.calls,[]);
  }
  const d=scenario(1481,296,"decline");
  await assert.rejects(d.run,/declined/);
  assert.equal(d.intents.old.status,"requires_capture");
  for(const change of [p=>p.paymentType="CASH",p=>p.ride.meter.fareCents++,
      p=>p.refunds.push({}),p=>p.tipPercent=15,p=>p.capturedAt=new Date(),
      ()=>env.STRIPE_SECRET_KEY="sk_live_mock"]){
    const s=scenario();change(s.p);await assert.rejects(s.run);assert.deepEqual(s.calls,[]);
  }
  console.log("PASS: replacement hold, fare, tip, retry, decline, replay and safety checks");
}
test().catch(e=>{console.error(e);process.exitCode=1});
