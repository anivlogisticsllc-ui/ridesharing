const ts=require("typescript"), assert=require("node:assert/strict");
const src=require("node:fs").readFileSync("app/api/admin/fare-review/route.ts","utf8");
const api={}, now=new Date(), env={NODE_ENV:"development",STRIPE_SECRET_KEY:"sk_test_mock"};
let admin=false, reads=0, swap=null;
const ride={id:"r",status:"COMPLETED",bookings:[{id:"b",finalAmountCents:946}],transactions:[],
  driverId:"d",_count:{ridePayments:1},totalPriceCents:946,tripCompletedAt:now,
  meter:{stoppedAt:now,fareCents:946},usagePolicy:"test",usageFareCents:946,usageFeeCents:50};
const p={ride,updatedAt:now,id:"p",paymentType:"CARD",provider:"STRIPE",currency:"usd",riderId:"u",
  _count:{refunds:0,disputes:0},stripePaymentIntentId:"old",rider:{stripeCustomerId:"cus"},
  amountCents:603,status:"AUTHORIZED",tipSelectedAt:now,tipAmountCents:189,finalAmountCents:946};
const pi={id:"old",currency:"usd",customer:"cus",status:"requires_capture",amount:603,amount_received:0,
  amount_capturable:603,metadata:{kind:"ride_authorization",rideId:"r",riderId:"u",bookingId:"b"}};
const intents={old:pi};
const deps={"next-auth":{getServerSession:()=>({user:{id:"admin"}})},
  "@/lib/prisma":{prisma:{user:{findFirst:()=>admin},ridePayment:{findUnique:()=>p},finalAuthorization:{findUnique:()=>swap}}},
  "@/lib/stripe":{stripe:{paymentIntents:{retrieve:id=>{reads++;return intents[id]}}}}};
Function("exports","require","process",ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,
  target:ts.ScriptTarget.ES2020}}).outputText)(api,k=>deps[k]||{},{env});
async function run(status=200,origin="http://localhost:3000"){
  const res=await api.POST(new Request("http://localhost:3000/api/admin/fare-review",{method:"POST",
    headers:{origin,"X-HDRIVEN-Review":"1"},body:JSON.stringify({paymentId:"p",updatedAt:now})}));
  assert.equal(res.status,status);
  return (await res.json()).message;
}
(async()=>{
  await run(403);admin=true;await run(403,"https://example.org");
  env.NODE_ENV="production";await run(403);env.NODE_ENV="development";
  env.STRIPE_SECRET_KEY="invalid";await run(403);env.STRIPE_SECRET_KEY="sk_test_mock";assert.equal(reads,0);
  assert.match(await run(),/5\.32/);
  pi.customer="other";await run(409);pi.customer="cus";
  pi.status="canceled";pi.amount_capturable=0;assert.match(await run(),/closed/);
  swap={paymentId:"p",originalId:"old",replacementId:"next",linkedAt:now};
  intents.next={...pi,id:"next",status:"succeeded",amount_received:1135,
    metadata:{...pi.metadata,paymentId:"p",replaces:"old"},latest_charge:{captured:true,amount_captured:1135,payment_intent:"next"}};
  p.stripePaymentIntentId="next";assert.match(await run(),/disagree/);
  Object.assign(p,{capturedAt:now,status:"SUCCEEDED",tipStatus:"SUCCEEDED",finalAmountCents:1135});
  assert.match(await run(),/ledger/);
  ride.transactions.push({driverId:"d",grossAmountCents:1135});assert.match(await run(),/No collection/);
  intents.next.latest_charge.disputed=true;assert.match(await run(),/disputes/);
  ride._count.ridePayments=2;await run(409);
  console.log("PASS: admin, origin, sandbox, identity, hold, canceled, replacement, ledger, dispute and duplicate checks");
})().catch(e=>{console.error(e);process.exitCode=1});
