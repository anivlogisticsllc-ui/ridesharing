const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const file = "lib/vehiclePublisher.ts";
const js = ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText;
const policy = {};
new Function("exports", js)(policy);
const old = { gpsPublisher:"phone", gpsBrowser:"phone", gpsInTrip:true, nativeGps:false,
  latitude:37.5, longitude:-122.3, recordedAt:new Date(100000) };
const next = { publisher:"phone", nativeGps:false, claim:false, inTrip:true,
  latitude:37.5002, longitude:-122.3, recordedAt:new Date(105000) };
const native = {...old, nativeGps:true, gpsPublisher:"app"};
const laptop = {...next, publisher:"laptop"};
const stale = {...next, recordedAt:new Date(126000)};
const allow = policy.allowVehicleFix;
assert.equal(allow(undefined,laptop),false);
assert.equal(allow(undefined,{...next,claim:true}),true);
assert.equal(allow(old,laptop),false);
assert.equal(allow(old,{...laptop,recordedAt:new Date(600000)}),false);
assert.equal(allow(old,next),true);
assert.equal(allow(old,{...next,latitude:37.53}),false);
assert.equal(allow(old,{...next,recordedAt:new Date(99000)}),false);
assert.equal(allow(old,{...next,nativeGps:true,publisher:"app"}),true);
assert.equal(allow(native,{...next,claim:true}),false);
assert.equal(allow(native,{...next,nativeGps:true,publisher:"second-app"}),false);
assert.equal(allow(native,{...next,recordedAt:new Date(124999)}),false);
assert.equal(allow(native,stale),false);
assert.equal(allow(native,{...stale,publisher:"laptop"}),false);
assert.equal(allow({...native,gpsBrowser:null},stale),false);
assert.equal(allow({...native,gpsBrowser:null},{...stale,claim:true}),false);
assert.equal(allow({...old,gpsInTrip:false,gpsPublisher:"laptop",gpsBrowser:null},{...next,claim:true,latitude:37.54}),true);
assert.equal(allow(native,{...next,recordedAt:new Date(500000)}),false);
assert.equal(allow(native,{...next,claim:true,recordedAt:new Date(189999)}),false);
assert.equal(allow(native,{...next,claim:true,recordedAt:new Date(190000)}),true);
console.log("PASS 19 GPS ownership, fallback, timing and jump checks");
