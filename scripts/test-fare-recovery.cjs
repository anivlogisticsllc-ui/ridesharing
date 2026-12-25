// Isolated handler and booking tests. No Stripe or database calls.
const fs = require("node:fs");
const ts = require("typescript");
const assert = require("node:assert/strict");
function load(path,deps) {
  const js=ts.transpileModule(fs.readFileSync(path,"utf8"),{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020
  }}).outputText;
  const out={};
  Function("exports","require",js)(out,k=>deps[k] || {});
  return out;
}
const due={rideId:"ride",sourceId:"source",riderId:"rider",fareCents:420,state:"OPEN",updatedAt:new Date()};
const old={id:"old",metadata:{rideId:"ride",riderId:"rider",kind:"ride_authorization"},
  customer:"cus",amount_received:0,status:"canceled"};
const source={...due,id:"source",stripePaymentIntentId:"old",status:"CANCELED",paymentType:"CARD",
  tipAmountCents:84,finalAmountCents:420,ride:{status:"COMPLETED",usageFareCents:420,tripCompletedAt:new Date(),driverId:"d"}};
let role="RIDER", payment, intent, attempts=0, captures=0, waiver, replay=false;
const prisma={
  user:{findUnique:()=>({id:"rider",stripeCustomerId:"cus",role})},
  fareRecovery:{findFirst:()=>due,updateMany:({data})=>{if(data.state==="WAIVED") waiver=data;return {count:1};}},
  ridePayment:{findUniqueOrThrow:({where})=>where.id==="source"?source:payment,count:()=>0,
    create:({data})=>payment={id:"replacement",...data}},
  ride:{findFirst:()=>replay}, transaction:{count:()=>0},
  paymentMethod:{findFirst:()=>({id:"card",stripePaymentMethodId:"pm_1",last4:"4242"})},
  $transaction:fn=>fn(prisma)
};
const stripe={paymentMethods:{retrieve:()=>({customer:"cus",type:"card",card:{last4:"4242"}})},
  paymentIntents:{
    create:data=>{attempts++;return intent={...data,id:"new",status:"requires_payment_method"};},
    retrieve:id=>id==="old"?old:intent,
    confirm:()=>({...intent,status:"requires_capture",amount_capturable:420})
  }};
let reviews=0;
const {GET,POST}=load("app/api/fare-recovery/route.ts",{
  "@/lib/payments/adminFareReview":{adminFareReview:()=>{reviews++;return []}},
  "next-auth":{getServerSession:()=>({user:{id:"rider"}})},
  "@/lib/prisma":{prisma},"@/lib/stripe":{stripe},
  "@/lib/payments/rideTimeout":{timeoutCutoff:()=>new Date(0)},
  "@/lib/payments/captureFinalCardPayment":{captureFinalCardPayment:args=>{
    assert.equal(args.expectedIntentId,"new");captures++;return {ok:true};
  }}
});
function post(action,extra={}) {
  return POST(new Request("http://localhost/api/fare-recovery",{method:"POST",
    headers:{"sec-fetch-site":"same-origin","content-type":"application/json","x-hdriven-fare":"1"},
    body:JSON.stringify({...due,action,cardId:"card",...extra})}));
}
(async()=>{
  const adminRequest=new Request("https://example.com/api/fare-recovery?admin=1");
  assert.equal((await GET(adminRequest)).status,403);
  prisma.fareRecovery.findMany=({where,select})=>{
    if(role==="RIDER"){
      assert.equal(where.riderId,"rider");
      assert.equal(select.reason,undefined);
      assert.equal(select.source.select.stripePaymentIntentId,undefined);
      return [];
    }
    return where.state.in.includes("PAID")?[{...due,state:"PAID",paymentId:"replacement"}]:[];
  };
  assert.equal((await GET(new Request("https://example.com/api/fare-recovery"))).status,200);
  role="ADMIN";
  prisma.user.findMany=()=>[{id:"rider",name:"Test Rider"}];
  prisma.ridePayment.findMany=()=>[{id:"replacement",stripePaymentIntentId:"pi_test"}];
  assert.equal(reviews,0);
  const history=await (await GET(adminRequest)).json();
  assert.equal(reviews,1);
  assert.equal(history.rows[0].rider.name,"Test Rider");
  assert.equal(history.rows[0].recovery.stripePaymentIntentId,"pi_test");
  role="RIDER";
  const gate=load("lib/payments/fareGate.ts",{"./outstandingCancellationFees":{lockCancellationRider:async()=>{}}});
  await assert.rejects(gate.checkFare(prisma,"rider","new"),gate.FareDue);
  replay=true; await gate.checkFare(prisma,"rider","existing");
  assert.equal((await post("waive")).status,403);
  assert.equal((await post("pay",{fareCents:504})).status,409);
  old.status="processing"; assert.equal((await post("pay")).status,409);
  old.status="canceled"; old.amount_received=10; assert.equal((await post("pay")).status,409);
  assert.equal(attempts,0);
  old.amount_received=0;
  assert.equal((await post("pay")).status,200);
  assert.equal(intent.amount,420); assert.equal(payment.tipAmountCents,0);
  assert.equal(source.tipAmountCents,84); assert.equal(captures,1);
  due.paymentId=payment.id;due.state="PAYING";intent.status="processing";
  assert.equal((await post("pay")).status,409);
  assert.equal(attempts,1);assert.equal(captures,1);
  role="ADMIN"; assert.equal((await post("waive",{reason:"Test case"})).status,409);
  due.paymentId=null;due.state="OPEN";
  assert.equal((await post("waive",{reason:"Test case"})).status,200);
  assert.equal(waiver.reason,"Test case");
  console.log("PASS: booking block, replay, original payment checks, fare only, pending retry, waiver");
})().catch(err=>{console.error(err);process.exitCode=1});
