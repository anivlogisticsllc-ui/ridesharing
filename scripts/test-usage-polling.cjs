"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
function load(file, imports, globals = {}) {
  const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020
  }}).outputText;
  const out = {};
  const mock = name => {
    assert.ok(Object.hasOwn(imports, name), name);
    return imports[name];
  };
  new Function("exports", "require", ...Object.keys(globals), js)(out, mock, ...Object.values(globals));
  return out;
}
const flush = () => new Promise(r => setImmediate(r));
async function lifecycle(native) {
  let listener, handle = 0, reads = 0, finish;
  const timers = new Map();
  const clock = {
    setTimeout(fn, ms) { timers.set(++handle, {fn, ms}); return handle; },
    clearTimeout(id) { timers.delete(id); }
  };
  const doc = {
    hidden: true,
    addEventListener(_, fn) { listener = fn; },
    removeEventListener(_, fn) { assert.equal(listener, fn); listener = null; }
  };
  const AppState = {
    currentState: "background",
    addEventListener(_, fn) { listener = fn; return {remove(){ listener = null; }}; }
  };
  function show(yes) {
    doc.hidden = !yes;
    listener(yes ? "active" : "background");
  }
  const poll = native
    ? load("mobile/services/foregroundPoll.ts", {"react-native": {AppState}}, clock).foregroundPoll
    : load("components/visiblePoll.ts", {}, {window:clock, document:doc}).visiblePoll;
  const stop = poll(() => {
    reads++;
    return new Promise(r => { finish = r; });
  }, native ? 5000 : () => 30000);
  assert.equal(reads, 0);
  show(true);
  assert.equal(reads, 1);
  show(false); show(true);
  assert.equal(reads, 1);
  function fire(ms) {
    assert.equal(timers.size, 1);
    const [id, item] = [...timers][0];
    assert.equal(item.ms, ms);
    timers.delete(id);
    item.fn();
  }
  finish(); await flush();
  if (native) fire(0);
  assert.equal(reads, 2);
  finish(); await flush();
  fire(native ? 5000 : 30000);
  assert.equal(reads, 3);
  show(false);
  finish(); await flush();
  assert.equal(timers.size, 0);
  show(true);
  assert.equal(reads, 4);
  finish(); await flush();
  show(false);
  assert.equal(timers.size, 0);
  show(true);
  stop(); finish(); await flush();
  assert.equal(listener, null);
  assert.equal(timers.size, 0);
}
async function api() {
  let session = null, calls = [], rows = [];
  const table = name => ({findMany: async q => {
    calls.push([name, q]);
    return q.select?.bookings ? rows : [];
  }});
  const handler = load("pages/api/rider/bookings.ts", {
    "next-auth": {getServerSession: async () => session},
    "../auth/[...nextauth]": {},
    "../../../lib/prisma": {prisma:{ride:table("ride"), booking:table("booking")}},
    "@prisma/client": {NotificationType:{RIDE_CANCELLED_BY_RIDER:"cancel"},BookingStatus:{PENDING:"PENDING"}},
    "@/lib/rides/resolveRideCancelledAt": {}
  }).default;
  async function request(query, method = "GET") {
    calls = [];
    const res = {
      setHeader(k,v){this[k]=v;}, status(n){this.code=n;return this;},
      json(data){this.data=data;}
    };
    await handler({method, query},res);
    return res;
  }
  const activity = {view:"activity",riderId:"other"};
  assert.equal((await request(activity)).code,401);
  assert.equal(calls.length,0);
  session = {user:{id:"me"}};
  assert.equal((await request(activity,"POST")).code,405);
  assert.equal((await request(activity)).data.watching,false);
  rows = [
    {id:"a",status:"OPEN",departureTime:new Date(),bookings:[]},
    {id:"b",status:"IN_ROUTE",departureTime:new Date(),bookings:[{id:"x",status:"ACCEPTED"}]}
  ];
  const r = await request(activity);
  assert.equal(r.code,200);
  assert.match(r["Cache-Control"],/no-store/);
  assert.equal(calls.length,1);
  const q = calls[0][1];
  assert.deepEqual(q.where.OR, [
    {bookings:{some:{riderId:"me"}}},{riderId:"me",bookings:{none:{}}}
  ]);
  assert.deepEqual(q.where.status.in,["OPEN","ACCEPTED","IN_ROUTE"]);
  assert.deepEqual(q.select.bookings.where,{riderId:"me"});
  assert.equal(r.data.watching,true);
  assert.deepEqual(r.data.bookings.map(b=>[b.rideId,b.bookingId,b.isRideOnly]),[["a",null,true],["b","x",false]]);
  assert.equal((await request({rideId:["a","b"]})).code,400);
  assert.equal(calls.length,0);
  for(const rideId of ["a",undefined]){
    assert.equal((await request({rideId})).code,200);
    assert.equal(calls.length,3);
    for(const [name,query] of calls){
      assert.equal(query.where.riderId,"me");
      assert.equal(query.where[name==="ride"?"id":"rideId"],rideId);
    }
  }
}
(async()=>{
  await lifecycle(false);
  await lifecycle(true);
  await api();
  console.log("PASS web and mobile polling lifecycle, rider scope, activity and history filters");
})().catch(err=>{console.error(err);process.exitCode=1;});
