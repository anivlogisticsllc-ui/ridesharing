const ts = require("typescript");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const source = fs.readFileSync("lib/payments/rideQueue.ts", "utf8");
const js = ts.transpileModule(source, {compilerOptions:{
  module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2020
}}).outputText;
const sent = [];
let enabled = false;
const deps = {
  "node:crypto":require("node:crypto"),
  "./rideTimeout":{hostedSandbox:()=>enabled, usesShortWindow:d=>d.getTime()>0, tipWindowMs:300000},
  "@vercel/queue":{send:(...args)=>sent.push(args)}
};
const queue = {};
Function("exports","require","process","Date",js)(queue, key=>deps[key],
  {env:{HDRIVEN_QUEUE_SECRET:"x".repeat(32)}},{now:()=>2000});
(async()=>{
  await queue.schedulePayment("p",new Date(1000));
  enabled = true;
  await queue.schedulePayment("p",new Date(0));
  assert.equal(sent.length,0);
  await queue.schedulePayment("p",new Date(1000));
  assert.equal(sent.length,1);
  const [topic,msg,options] = sent[0];
  assert.equal(topic,"ride-finalize");
  assert.equal(msg.due,301000);
  assert.equal(options.delaySeconds,299);
  assert.equal(options.idempotencyKey,"ride-finalize-p");
  assert.notEqual(msg.tag,queue.signature("other",msg.due));
  console.log("PASS: hosted gate, cutoff, per-payment delay, deduplication key, signature");
})().catch(e=>{console.error(e);process.exitCode=1});
