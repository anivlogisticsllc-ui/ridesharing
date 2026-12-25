const ts=require("typescript");
const assert=require("node:assert/strict");
const source=require("node:fs").readFileSync("lib/payments/fareReviewDates.ts","utf8");
const api={};
Function("exports",ts.transpileModule(source,{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020
}}).outputText)(api);
const {reviewDay,reviewWindow}=api;
assert.equal(reviewDay("2026-12-24T07:59:59Z"),"2026-12-23");
assert.equal(reviewDay("2026-07-01T07:00:00Z"),"2026-07-01");
const now=new Date("2026-12-24T02:00:00Z");
const recent=reviewWindow("30","","",now);
assert(recent.includes("2026-11-24"));
assert(recent.includes("2026-12-23"));
assert(!recent.includes("2026-11-23"));
assert(!recent.includes("2026-12-24"));
assert(reviewWindow("7","","",new Date("2026-03-10T09:00Z")).includes("2026-03-04"));
assert(reviewWindow("90","","",now).includes("2026-11-15"));
assert(reviewWindow("custom","2026-11-15","2026-11-15").includes("2026-11-15"));
assert(reviewWindow("custom","2026-11-16","2026-11-15").invalid);
assert(reviewWindow("all","","").includes("2026-04-01"));
console.log("PASS: Pacific calendar, DST, inclusive windows, custom dates and all time");
