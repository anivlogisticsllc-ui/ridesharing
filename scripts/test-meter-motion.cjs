const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");
const meter={};
new Function("exports",ts.transpileModule(fs.readFileSync("lib/meter/calculateGpsDistance.ts","utf8"),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}
}).outputText)(meter);
function simulate(points) {
  let anchor=null,last=null,total=0;
  for (const [t,m,speed=null,accuracy=5,reset=false] of points) {
    const point={latitude:37+m/111195,longitude:-122,accuracyMeters:accuracy,speedMetersSec:speed,recordedAt:new Date(t*1000)};
    const result=meter.calculateGpsDistance(anchor,{...point,previousLive:reset?null:last});
    if(result.accepted && !result.holdAnchor) anchor=point;
    total+=result.distanceMiles*1609.344;
    last=point;
  }
  return total;
}
assert.equal(simulate([[0,0],[5,16,null,20]]),0);
assert.equal(simulate([[0,0],[5,16],[10,0],[15,-12],[20,0]]),0);
assert.equal(simulate(Array.from({length:27},(_,i)=>[5*i,20*Math.sin(i),0,8])),0);
assert.equal(simulate([[0,0,1],[5,16,1,80],[10,60,1,75]]),0);
assert.equal(simulate([[0,0,8],[35,200,8]]),0);
assert.equal(simulate([[0,0,8],[5,40,8,5,true]]),0);
assert.equal(simulate([[0,0,3],[5,1000,3]]),0);
assert.equal(simulate([[0,0,8],[0,35,8]]),0);
for(const speed of [0.6,1,5,15]){
  const meters=simulate(Array.from({length:11},(_,i)=>[i*5,i*5*speed,speed]));
  assert.ok(Math.abs(meters-speed*50)<1);
}
assert.ok(Math.abs(simulate([[0,0],[5,4],[10,8],[15,12]])-12)<1);
console.log("PASS meter motion, drift, gaps, handoff, slow travel and missing speed");
