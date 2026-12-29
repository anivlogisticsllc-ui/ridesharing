const ts = require('typescript');
const assert = require('node:assert/strict');
const source = require('node:fs').readFileSync(require.resolve('../components/navigation.ts'),'utf8');
const api = {};
new Function('exports',ts.transpileModule(source,{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020
}}).outputText)(api);
const {course, mph, limitMph, laneGuide, cueKey} = api;
const f={at:1000,latitude:37,longitude:-122,accuracy:5,speed:20,heading:270};
assert.equal(course(f,null,null),270);
assert.equal(course({...f,speed:0},null,40),40);
assert.ok(course({...f,heading:3},null,357)<4);
assert.equal(course({...f,heading:-1},{...f,at:0,longitude:-121.999},null),270);
assert.equal(mph(f,1200),45);
assert.equal(mph(f,8000),null);
assert.equal(mph({...f,speed:-1},1100),null);
const road=[[-121.999,37],[-122.001,37]];
assert.equal(limitMph(f,road,[{speed:65,unit:'mph'}]),65);
assert.equal(limitMph(f,road,[{speed:56,unit:'km/h'}]),35);
assert.equal(limitMph(f,road,[{unknown:true}]),null);
assert.equal(limitMph({...f,heading:90},road,[{speed:65,unit:'mph'}]),null);
assert.equal(limitMph({...f,latitude:37.001},road,[{speed:65,unit:'mph'}]),null);
assert.equal(limitMph(f,[road[0],[-122,37],road[1]],[{speed:45,unit:'mph'},{speed:25,unit:'mph'}]),null);
assert.equal(laneGuide(),null);
assert.equal(laneGuide([{valid:false},{valid:false}]),null);
const lanes=laneGuide([{valid:true},{valid:true,active:true,valid_indication:'right'}]);
assert.deepEqual(lanes,[{selected:false,arrow:'·'},{selected:true,arrow:'→'}]);
const step={maneuver:{type:'off ramp',location:[-122,37],modifier:'left'}};
assert.equal(cueKey(step,21400),cueKey(step,14300));
assert.notEqual(cueKey(step,14300),cueKey(step,1500));
assert.notEqual(cueKey(step,400),cueKey(step,45));
console.log("PASS course, speed, limits, lanes and maneuver keys");

const {junctionCue,previewDistance,splitSide,speedColor,departure}=api;
const exit={type:'off ramp',instruction:'Take exit 44 toward Avalon Drive.',modifier:'slight right',location:[-122,37]};
const stages=new Map();
const prompts=[];
for (const distance of [3100,1670,1490,1410,900,731,810,710,241,340,100,0]) {
  const cue=junctionCue({...exit},distance,stages);
  if (!cue) continue;
  stages.set(cue.key,cue.stage);
  prompts.push(cue.stage);
}
assert.deepEqual(prompts,[1,2,3]);
assert.equal(junctionCue(exit,240,new Map()).stage,3);
assert.equal(junctionCue({...exit,type:'turn',instruction:'Turn right.'},120,new Map()),null);
assert.equal(previewDistance(exit,20),1610);
assert.equal(previewDistance({type:'turn',instruction:'Turn right.'},20),350);
const group=laneGuide([{valid:false},{valid:true},{valid:true}]);
assert.equal(splitSide(exit,group),1);
assert.equal(splitSide({...exit,modifier:'left'},group),0);
assert.equal(splitSide({...exit,modifier:'left'},group.slice().reverse()),-1);
assert.equal(splitSide(exit,[group[1],group[0],group[2]]),0);
assert.equal(laneGuide([{valid:false},{valid:true,access:{designated:['bus']}}]),null);
assert.equal(speedColor(65,65),speedColor(76,null));
assert.equal(speedColor(69,65),'#a34606');
assert.equal(speedColor(70,65),'#b91c1c');
assert.equal(speedColor(60,55),'#b91c1c');
assert.equal(speedColor(71,65),'#b91c1c');
const routeApi={};
new Function('exports',ts.transpileModule(require('node:fs').readFileSync(
  require.resolve('../components/routeProgress.ts'),'utf8'),{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020
}}).outputText)(routeApi);
const segment=[{geometry:{coordinates:road}}];
const match=routeApi.progress([-122,37.0002],segment);
assert.equal(match.bearing,-90);
assert.equal(departure(f,match.gap,match.bearing),true);
assert.equal(departure({...f,accuracy:19},match.gap,match.bearing),false);
assert.equal(departure(f,12,270),false);
assert.equal(departure(f,12,90),true);
assert.equal(departure({...f,speed:0},12,90),false);
console.log("PASS early junction prompts, lane splits, speed colors and parallel road checks");

const {tripPhase,approachLanes}=api;
const accepted={rideId:"abc",status:"ACCEPTED"};
assert.equal(tripPhase(accepted,""),"ACCEPTED");
assert.equal(tripPhase(accepted,"abc"),"IN_ROUTE");
assert.equal(tripPhase(accepted,"other"),"ACCEPTED");
assert.equal(tripPhase({...accepted,meter:{rideId:"abc",running:true}},""),"IN_ROUTE");
assert.equal(tripPhase({...accepted,meter:{rideId:"other",running:true}},""),"ACCEPTED");
for (const status of ["COMPLETED","CANCELLED"]) {
  assert.equal(tripPhase({...accepted,status},"abc"),status);
}
const turnLeft={type:"turn",modifier:"left",instruction:"Turn left onto Ralston Avenue."};
const leftLane={valid:true,indications:["left"]};
const through={valid:false,indications:["straight"]};
const dual=approachLanes(turnLeft,[leftLane,leftLane,through]);
assert.equal(dual.label,"Use the left 2 lanes");
assert.equal(dual.side,0);
assert.deepEqual(dual.lanes.map(l=>l.selected),[true,true,false]);
const ramp=approachLanes(exit,[through,through,{valid:true,valid_indication:"slight right"}]);
assert.equal(ramp.label,"Use the right lane");
assert.equal(ramp.side,1);
assert.equal(approachLanes(exit,[through,leftLane]),null);
assert.equal(approachLanes(turnLeft,[leftLane,leftLane]),null);
assert.equal(approachLanes(turnLeft),null);
assert.equal(approachLanes({type:"arrive"},[through,leftLane]),null);
console.log("PASS meter handoff, late pickup updates, dual turn lanes and exit preview");

const atYards=(yards,extra={})=>api.pickupMark("abc",0,0,{
  trip:"abc",latitude:yards*0.9144/6371008.8*180/Math.PI,longitude:0,
  accuracy:5,at:1000,...extra
},2000);
for (const yards of [0,199,250,299.99,300]) assert.equal(atYards(yards),null);
assert.ok(atYards(300.01));
assert.equal(Math.round(atYards(450).yards),450);
for (const bad of [{accuracy:null},{accuracy:26},{at:-5000},{trip:"xyz"},{latitude:NaN}])
  assert.equal(atYards(450,bad),null);
assert.equal(api.pickupMark("abc",undefined,0,{...f,trip:"abc"},2000),null);
console.log("PASS actual pickup threshold, trip identity, GPS quality and freshness");
