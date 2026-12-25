const assert=require("node:assert/strict");
const ts=require("typescript");
const src=require("node:fs").readFileSync("lib/payments/adminFareReview.ts","utf8");
const exportsObject={};
const now=new Date();
const original={id:"p",status:"AUTHORIZED",amountCents:603,tipSelectedAt:now,tipStatus:"PENDING",
  updatedAt:now,tipAmountCents:189,currency:"usd",_count:{refunds:0,disputes:0}};
const settled={...original,status:"SUCCEEDED",capturedAt:now,tipStatus:"SUCCEEDED",tipChargedAt:now,
  finalAmountCents:1135,stripePaymentIntentId:"next"};
const ride={id:"r",driverId:"d",transactions:[],totalPriceCents:946,ridePayments:[original]};
let swaps=[];
const prisma={finalAuthorization:{findMany:()=>swaps},ride:{findMany:query=>{
  assert.equal(query.where.status,"COMPLETED");
  assert.deepEqual(query.where.ridePayments.none,{recoverySource:{isNot:null}});
  return [ride];
}}};
Function("exports","require",ts.transpileModule(src,{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020
}}).outputText)(exportsObject,()=>({prisma}));
const read=()=>exportsObject.adminFareReview(now);
(async()=>{
  const [a]=await read();
  assert.equal(a.state,"NEEDS ATTENTION");
  assert.equal(a.fareCents,1135);
  assert.equal(a.review.hold,603);
  ride.ridePayments=[{...original,tipSelectedAt:null,tipStatus:"ELIGIBLE",tipEligibleUntil:new Date(+now+1000)}];
  assert.deepEqual(await read(),[]);
  ride.ridePayments[0].tipEligibleUntil=now;
  assert.equal((await read())[0].state,"NEEDS ATTENTION");
  ride.ridePayments=[settled];
  assert.match((await read())[0].review.issue,/missing/);
  ride.transactions=[{driverId:"d",grossAmountCents:1135}];
  assert.deepEqual(await read(),[]);
  swaps=[{rideId:"r",paymentId:"p",linkedAt:now,replacementId:"next",originalId:"first",
    originalCents:603,fareCents:946,tipCents:189}];
  const [b]=await read();
  assert.equal(b.state,"RECOVERED");
  assert.equal(b.source.stripePaymentIntentId,"first");
  ride.ridePayments.push(original);
  assert.equal((await read())[0].state,"NEEDS ATTENTION");
  ride.ridePayments=[{...settled,_count:{refunds:1,disputes:0}}];
  assert.deepEqual(await read(),[]);
  console.log("PASS: admin review, deadline, ledger, replacement history, duplicate and refund checks");
})().catch(e=>{console.error(e);process.exitCode=1});
