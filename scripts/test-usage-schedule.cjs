// Pure schedule planning tests. No database or Stripe requests.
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
const rules = load("lib/payments/usageBands.ts");
const {planChange, revision} = load("lib/payments/usageSchedule.ts", {"./usageBands":rules});
const now = new Date("2026-12-19T21:09Z");
const bands = rules.proposedBands;
const a = {id:"a",previousKey:"legacy",bands:[...bands,{from:7000,fee:400}],effectiveAt:new Date("2026-12-19T21:57Z"),removal:null};
const b = {id:"b",previousKey:"a",bands:[...a.bands,{from:10000,fee:500}],effectiveAt:new Date("2026-12-20T21:02Z"),removal:null};
const rows = [b,a];
const request = {revision:revision(rows),bands,target:"a",effectiveAt:a.effectiveAt.toISOString()};
const run = (action, opts={}) => planChange(rows,{...request,action,...opts},now);
assert.deepEqual(run("REMOVE").remove,["a"]);
assert.deepEqual(run("REMOVE",{target:"b"}).remove,["b"]);
assert.deepEqual(run("EDIT").remove,["a"]);
assert.equal(run("EDIT").create.previousKey,"b");
assert.throws(()=>run("EDIT",{effectiveAt:b.effectiveAt.toISOString()}));
assert.throws(()=>run("EDIT",{effectiveAt:now.toISOString()}));
assert.throws(()=>run("REMOVE",{revision:"old"}));
assert.throws(()=>run("APPLY",{revision:"old"}));
const applied=run("APPLY");
assert.equal(applied.create.effectiveAt.getTime(),now.getTime());
assert.deepEqual(applied.remove,[]);
assert.deepEqual(run("APPLY",{replaceCount:2}).remove,[]);
const current = {...applied.create,id:"current",removal:null};
const timeline = [b,a,current];
const nextRequest = {...request,revision:revision(timeline)};
const later = new Date(now.getTime()+1000);
assert.throws(()=>planChange(timeline,{...nextRequest,action:"APPLY"},later),/already apply/);
const changed = planChange(timeline,{...nextRequest,action:"APPLY",bands:a.bands},later);
assert.deepEqual(changed.remove,[]);
assert.equal(changed.create.previousKey,"current");
assert.deepEqual(planChange(timeline,{...nextRequest,action:"REMOVE",target:"b"},later).remove,["b"]);
assert.throws(()=>planChange(timeline,{...nextRequest,action:"EDIT",target:"current"},later));
assert.deepEqual(run("SCHEDULE",{effectiveAt:"2026-12-19T21:10Z"}).remove,[]);
assert.throws(()=>planChange(rows,{...request,action:"REMOVE"},a.effectiveAt));
const after=[b,{...a,removal:{reason:"REMOVE"}}];
assert.throws(()=>planChange(after,{...request,action:"EDIT",revision:revision(after)},now));
assert.deepEqual(planChange(after,{...request,action:"SCHEDULE",revision:revision(after)},now).remove,[]);
console.log("PASS: remove, edit, apply preserves future schedules, stale data, date conflicts, protected history");
