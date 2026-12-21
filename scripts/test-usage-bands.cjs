// In-memory tests only. No database or Stripe access.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
function load(file, deps = {}) {
  const text = fs.readFileSync(file, "utf8");
  const exports = {};
  const code = ts.transpileModule(text, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
  }}).outputText;
  Function("exports", "require", "process", code)(exports, name => {
    if (!deps[name]) throw Error("Unexpected dependency " + name);
    return deps[name];
  }, {env:{NODE_ENV:"development", HDRIVEN_USAGE_SANDBOX:"true", STRIPE_SECRET_KEY:"sk_test_mock"}});
  return exports;
}
const rules = load("lib/payments/usageBands.ts");
const legacy = load("lib/payments/rideUsageSnapshot.ts");
const {priceAtCompletion} = load("lib/payments/activeUsage.ts", {
  "./rideTimeout":load("lib/payments/rideTimeout.ts"),
  "./usageBands":rules, "./rideUsageSnapshot":legacy,
});
const bands = rules.parseBands(rules.proposedBands);
for (const [fare, expected] of [[0,0],[379,0],[499,0],[500,50],[999,50],[1000,100],
  [1999,100],[2000,200],[3499,200],[3500,300],[99999,300]]) {
  assert.equal(rules.feeFor(bands,fare),expected);
}
assert.equal(rules.warnings(bands).length,0);
for (const bad of [[],[{from:1,fee:0}], [...bands,bands[0]], [{from:0,fee:1}],
  [...bands,{from:4000,fee:1.5}]]) assert.throws(()=>rules.parseBands(bad));
const warning = [...bands,{from:5000,fee:501}];
assert.throws(()=>rules.overrideReason(warning,false,"exception"));
assert.throws(()=>rules.overrideReason(warning,true," "));
assert.equal(rules.overrideReason(warning,true,"test exception"),"test exception");
async function run() {
  const tx = {usageFeeVersion:{findFirst:async ({where})=>{
    const t = where.effectiveAt.lte.getTime();
    return t<100 ? null : t<200 ? {id:"one",bands} : {id:"two",bands:[{from:0,fee:0}]};
  }}};
  const saved = await priceAtCompletion(tx,new Date(100),850);
  assert.equal(saved.usageFeeCents,50);
  assert.equal(saved.usagePolicy,"bands:one");
  assert.equal((await priceAtCompletion(tx,new Date(99),850)).usageFeeCents,85);
  assert.equal((await priceAtCompletion(tx,new Date(200),850)).usageFeeCents,0);
  assert.equal(saved.usageFeeCents,50);
  console.log("PASS: pricing boundaries, validation, overrides, version selection");
}
run().catch(e=>{console.error(e);process.exitCode=1;});
