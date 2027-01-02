const ts = require('typescript');
const assert = require('node:assert/strict');
const source = require('node:fs').readFileSync(require.resolve('../components/navigation.ts'),'utf8');
const api = {};
new Function('exports',ts.transpileModule(source,{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020
}}).outputText)(api);
const {course, mph, limitMph, laneGuide} = api;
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
const {maneuverCue,previewDistance,splitSide,speedColor,departure,earlierRights,rightChoice}=api;
const exit={type:'off ramp',instruction:'Take exit 44 toward Avalon Drive.',modifier:'slight right',location:[-122,37]};
const entrance={...exit,type:"on ramp",instruction:"Take the CA 92 West ramp toward I 280/Half Moon Bay."};
const city={type:"turn",instruction:"Turn right onto Main Street.",modifier:"right",location:[-122,37]};
const heard=new Map();
function replay(m,distances,speed,rights=[]) {
  const prompts=[];
  for (const distance of distances) {
    const cue=maneuverCue({...m},distance,speed,rightChoice(rights,distance)==="second",heard,false);
    if (!cue) continue;
    heard.set(cue.key,1);
    prompts.push([distance,cue.text]);
  }
  return prompts;
}
assert.deepEqual(replay(exit,[3100,1610,900,805,830,710,241,340,100,0],65),[[805,"In 0.5 miles, Take exit 44 toward Avalon Drive."]]);
assert.equal(maneuverCue({...exit,instruction:"Take exit 44 toward Avalon Dr."},50,60,false,heard,false),null);
assert.ok(maneuverCue({...exit,modifier:"left"},50,60,false,heard,false));
assert.equal(replay(city,[300,160,150,90,40,0],25).length,1);
assert.ok(maneuverCue({...city,location:[-122,37.01]},80,25,false,heard,false));
assert.equal(previewDistance(entrance,40),483);
assert.equal(previewDistance(exit,65),805);
assert.equal(previewDistance(exit,75,true),966);
assert.equal(previewDistance(city,20),152.4);
const arrive={type:"arrive",instruction:"Your destination is on the right."};
assert.equal(maneuverCue(arrive,26,5,false,heard,true),null);
assert.match(maneuverCue(arrive,20,5,false,heard,true).text,/pickup/i);
console.log("PASS one prompt across distance changes and refreshes, new turns, timing and arrival");

// Synthetic approach, not a captured Mapbox response.
const points=[[-122,37],[-122,37.004],[-122,37.006]];
const skip={location:points[1],bearings:[0,27,180],entry:[true,true,false],in:2,out:0};
const example=(node)=>earlierRights({geometry:{coordinates:points},intersections:[{},node]},entrance);
const rights=example(skip);
assert.equal(rightChoice(rights,480),"second");
assert.equal(rightChoice(rights,225),"pending");
assert.equal(rightChoice(rights,195),"normal");
assert.deepEqual(replay(entrance,[1127,650,610,480,400,225,195,70],40,rights),
  [[610,"Take the second right onto CA 92 West toward I 280/Half Moon Bay."]]);
assert.deepEqual(example({...skip,entry:[true,false,false]}),[]);
assert.deepEqual(example({...skip,bearings:[0,330,180]}),[]);
assert.equal(rightChoice(example({...skip,bearings:[0,90,180]}),480),"pending");
assert.equal(rightChoice([...rights,...rights],480),"pending");
assert.deepEqual(example({}),[]);
assert.equal(rightChoice([],480),"normal");
console.log("PASS successive right branches, passed turn, restricted and uncertain alternatives");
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
console.log("PASS lane splits, speed colors and parallel road checks");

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

const west={...exit,instruction:"Take exit 357 onto CA 152 West toward Leavesley Road."};
const east={...exit,instruction:"Take exit 356 onto CA 152 East toward 10th Street."};
const i5={...entrance,instruction:"Turn right to take the I 5 South/Golden State Freeway ramp."};
assert.equal(api.junctionTitle(west),"Exit 357 · CA-152 West");
assert.equal(api.junctionTitle(east),"Exit 356 · CA-152 East");
assert.equal(api.junctionTitle(i5),"I-5 South");
const forkNode={bearings:[0,28,68,180],entry:[true,true,true,false],in:3,out:1};
assert.equal(api.junctionView(i5,forkNode,"normal").hint,"Middle branch");
assert.equal(api.junctionView(i5,{...forkNode,out:2},"normal").hint,"Right branch");
assert.equal(api.junctionView(i5,undefined,"normal").kind,"sign");
assert.equal(api.junctionView(i5,forkNode,"pending").kind,"sign");
assert.equal(api.junctionView(entrance,undefined,"second").kind,"second");
assert.equal(api.junctionArms({...forkNode,entry:[true,false,true,false]}),null);
assert.equal(api.junctionArms({...forkNode,bearings:[0,28,30,180]}),null);
assert.equal(api.junctionArms({...forkNode,entry:[false,true,true,false]}).length,2);
const indexed=earlierRights({geometry:{coordinates:points},intersections:[
  {geometry_index:52},{...skip,location:undefined,geometry_index:53}]},entrance);
assert.equal(rightChoice(indexed,450),"second");
const far={type:"fork",instruction:"Keep left to stay on I 5 South/Route 5."};
assert.equal(api.longFollow(far,291000),"Continue on I 5 South/Route 5.");
assert.equal(api.longFollow(far,700),far.instruction);
console.log("PASS independent exit signs, fork arms without lanes, indexed ramps and distant keep-left");

const forkView=api.junctionView(i5,forkNode,"normal");
const signView=api.junctionView(east,undefined,"normal");
const rampGuide=api.approachLanes(i5,[{valid:false},{valid:true},{valid:true}]);
assert.deepEqual(rampGuide.lanes.map(l=>l.selected),[false,true,true]);
assert.equal(api.fullJunction(forkView,rampGuide,true),true);
assert.equal(api.fullJunction(forkView,null,true),true);
assert.equal(api.fullJunction(signView,rampGuide,true),true);
assert.equal(api.fullJunction(signView,null,true),false);
assert.equal(api.fullJunction(null,rampGuide,true),false);
assert.equal(api.fullJunction(forkView,rampGuide,false),false);
assert.equal(api.fullJunction(api.junctionView(entrance,undefined,"second"),null,true),true);
console.log("PASS full junction display, dual lane selection, compact city and uncertain GPS fallback");

const plan=(duration,...turns)=>({duration,legs:[{steps:[{maneuver:{type:"depart"}},...turns.map(maneuver=>({maneuver}))]}]});
const currentTurns=[{maneuver:east},{maneuver:i5}];
const alternatives=[plan(800,west),plan(850,east,i5)];
assert.equal(api.refreshChoice(currentTurns,alternatives,false,false,7500),1);
assert.equal(api.refreshChoice(currentTurns,alternatives,false,true,500),0);
const faster=[plan(680,west),plan(850,east,i5)];
assert.equal(api.refreshChoice(currentTurns,faster,false,false,500),1);
assert.equal(api.refreshChoice(currentTurns,faster,true,false,8000),1);
assert.equal(api.refreshChoice(currentTurns,faster,false,false,8000),0);
assert.equal(api.refreshChoice(currentTurns,[plan(800,west)],true,false,500),0);
assert.equal(api.refreshChoice(currentTurns,[plan(800,east,city),plan(850,east,i5)],false,false,8000),1);
console.log("PASS exit stability, manual choice, significant savings, dropped route and rerouting");

// Synthetic loop ramp crosses back over the approach, with a long
// straight after it. No screen-space shortcuts across the loop.
{
  const xy=(x,y)=>[x/111320,y/111320];
  const at=(x,y)=>({longitude:x/111320,latitude:y/111320});
  const step=(m,...coordinates)=>({maneuver:m,geometry:{coordinates}});
  const before=step(city,xy(0,-800),xy(0,0));
  const loop=step(entrance,xy(0,0),xy(0,50),xy(50,100),xy(130,100),
    xy(160,70),xy(160,20),xy(130,-10),xy(0,-10),xy(-20000,-10));
  const here=at(0,-200);
  const trace=api.interchangeTrace(before,loop,200,true,here);
  assert.ok(trace.path.some(p=>p.longitude===xy(160,70)[0]));
  assert.ok(trace.path.at(-1).longitude<0);
  assert.ok(trace.path.at(-1).longitude>-0.003);
  for (const heading of [0,90,180,270]) {
    const {camera,arrow}=api.interchangeCamera(trace,here,heading,390,550);
    assert.equal(arrow.length,3);
    assert.equal(camera.heading,heading);
    assert.ok(arrow[1].longitude>arrow[0].longitude);
    assert.ok(arrow[1].latitude>arrow[2].latitude);
    const s=Math.sin(heading*Math.PI/180),c=Math.cos(heading*Math.PI/180);
    for(const p of [here,...trace.path]){
      const x=(p.longitude-camera.center.longitude)*111320;
      const y=(p.latitude-camera.center.latitude)*111320;
      assert.ok(Math.abs(x*c-y*s)<camera.altitude/2.5*390/550);
      assert.ok(Math.abs(x*s+y*c)<camera.altitude/2.5);
    }
  }
  assert.equal(api.interchangeTrace(before,undefined,200,true,here),null);
  assert.equal(api.interchangeTrace(before,loop,200,true,at(150,-200)),null);
  assert.equal(api.interchangeTrace(before,step(exit,xy(100,0),xy(50,5)),200,true,here),null);
  assert.equal(api.interchangeTrace(before,loop,200,false,here),null);
  const ramp=step(entrance,xy(0,0),xy(0,20000));
  const on=api.interchangeTrace(ramp,undefined,19900,false,at(0,100));
  assert.ok(Math.abs(on.path.at(-1).latitude*111320-700)<0.01);
  assert.equal(api.interchangeTrace(ramp,undefined,19400,false,at(0,600)),null);
  console.log("PASS loop ramp, arrow direction, camera framing, ramp handoff and disconnected geometry");
}
