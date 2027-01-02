type XY = [number, number];
export type Fix = {
  latitude: number; longitude: number; at: number; accuracy: number | null;
  speed?: number | null; heading?: number | null;
};
export type Limit = { speed?: number; unit?: string; unknown?: boolean; none?: boolean };
export type Lane = {
  active?: boolean; valid?: boolean; valid_indication?: string; indications?: string[];
  access?: { designated?: string[] };
};
const rad = Math.PI / 180;
export function mph(f: Fix | null, now: number) {
  if (!f || f.accuracy == null || !(f.accuracy >= 0 && f.accuracy <= 20) ||
      !(now - f.at >= -1000 && now - f.at <= 6000) ||
      f.speed == null || !(f.speed >= 0 && f.speed < 100)) return null;
  return Math.round(f.speed * 2.236936);
}

export function course(f: Fix, previous: Fix | null, last: number | null) {
  if (f.accuracy == null || !(f.accuracy >= 0 && f.accuracy <= 25)) return last;
  let angle = f.heading;
  const moving = f.speed != null && f.speed >= 0;
  if (moving && Number(f.speed) < 1.4) return last;
  if (!moving || angle == null || !(angle >= 0 && angle <= 360)) {
    if (!previous || f.at <= previous.at || f.at - previous.at > 15000) return last;
    const x = (f.longitude - previous.longitude) * 111320 * Math.cos(f.latitude * rad);
    const y = (f.latitude - previous.latitude) * 111320;
    if (Math.hypot(x,y) < Math.max(8, f.accuracy, previous.accuracy ?? 25)) return last;
    angle = Math.atan2(x,y) / rad;
  }
  if (last == null) return (angle + 360) % 360;
  const delta = (angle - last + 540) % 360 - 180;
  return Math.abs(delta) < 3 ? last : (last + delta * (Math.abs(delta)>30 ? 1 : 0.65) + 360) % 360;
}

// Only use a limit when nearby route segments agree. Never infer it from road class.
export function limitMph(f: Fix, points: XY[], limits?: Limit[]) {
  if (!limits || limits.length !== points.length-1 || f.accuracy == null || f.accuracy > 15) return null;
  const scale = 111320 * Math.cos(f.latitude * rad);
  let found: number | null = null;
  for (let i=0; i<limits.length; i++) {
    const a=points[i], b=points[i+1];
    const x=(a[0]-f.longitude)*scale, y=(a[1]-f.latitude)*111320;
    const dx=(b[0]-a[0])*scale, dy=(b[1]-a[1])*111320;
    const len=dx*dx+dy*dy;
    if (!len) continue;
    const t=Math.max(0, Math.min(1,-(x*dx+y*dy)/len));
    if (Math.hypot(x+t*dx,y+t*dy)>Math.max(8,f.accuracy)) continue;
    if ((f.speed ?? 0)>3 && f.heading != null && f.heading>=0 && f.heading<=360 &&
        Math.cos(Math.atan2(dx,dy)-f.heading*rad)<0.5) return null;
    const l=limits[i];
    if (!l || l.unknown || l.none || typeof l.speed !== "number" || !(l.speed>0)) return null;
    const value=Math.round(l.speed*(l.unit==="mph" ? 1 : l.unit==="km/h" ? 1/1.609344 : NaN));
    if (!(value>0 && value<=100) || (found!==null && found!==value)) return null;
    found=value;
  }
  return found;
}

export function laneGuide(lanes?: Lane[]) {
  if (!Array.isArray(lanes) || lanes.length<2 || lanes.length>8 ||
      lanes.some(l=>!l || typeof l.valid!=="boolean" || l.access?.designated?.length)) return null;
  const active=lanes.some(l=>typeof l.active==="boolean");
  const arrows: Record<string,string> = {left:"←",right:"→",straight:"↑","slight left":"↖",
    "slight right":"↗","sharp left":"↙","sharp right":"↘",uturn:"↶"};
  const result=lanes.map(l=>{
    const selected=!!l.valid && (!active || !!l.active);
    const direction=l.valid_indication ?? (l.indications?.length===1 ? l.indications[0] : "");
    return { selected, arrow:arrows[direction] || (selected ? "✓" : "·") };
  });
  return result.some(l=>l.selected) ? result : null;
}

export function cueKey(step:{maneuver:Maneuver}) {
  const m=step.maneuver;
  const place=m.location?.map(n=>n.toFixed(5)).join(",") ?? m.instruction;
  return [place,m.type,m.modifier,m.instruction.split(/ towards? /i)[0]].join("|");
}

export function speedColor(speed:number, limit:number|null) {
  return limit == null || speed <= limit ? "#10233e" : speed-limit < 5 ? "#a34606" : "#b91c1c";
}

export function departure(f:Fix, gap:number, bearing:number) {
  if (!Number.isFinite(gap) || f.accuracy == null || f.accuracy < 0 || f.accuracy > 40) return false;
  if (f.accuracy > 20) return gap > Math.max(65,2*f.accuracy);
  const diverging = (f.speed ?? 0) >= 5 && f.heading != null && f.heading >= 0 &&
    f.heading < 360 && Math.cos((bearing-f.heading)*rad) < 0.34;
  return gap > Math.max(16, 1.6*f.accuracy) || (diverging && gap > Math.max(10,f.accuracy));
}

type Maneuver = { type:string; instruction:string; modifier?:string; location?:XY };
export function isJunction(m:Maneuver) {
  return ["off ramp","on ramp","fork"].includes(m.type) || /\b(?:exit|ramp)\b/i.test(m.instruction);
}

export function previewDistance(m:Maneuver, speed:number|null, complex=false) {
  if (m.type==="arrive") return 25;
  if (!isJunction(m)) return (speed ?? 0)>=45 ? 240 : 152.4;
  const entrance=m.type==="on ramp" || (m.type!=="off ramp" && /\bramp\b/i.test(m.instruction) && !/\bexit\b/i.test(m.instruction));
  const nominal=entrance ? 483 : 805;
  const lead=speed==null ? nominal : Math.round(speed*0.44704*(entrance ? 27 : 30));
  // Give a pair of branches extra lead time before the first split.
  if (complex) return Math.min(966,Math.max(640,lead));
  return Math.min(nominal, Math.max(entrance ? 320 : 480, lead));
}

export type Crossing = {
  geometry_index?:number; location?:XY; bearings?:number[]; entry?:boolean[]; in?:number; out?:number; lanes?:Lane[];
};
type Approach = {geometry:{coordinates:XY[]}; intersections?:Crossing[]};
const deltaAngle=(a:number,b:number)=>(a-b+540)%360-180;

// Walk the approach backwards along the same geometry used by progress().
// Do not assign a road name to an unused branch from bearing data.
export function earlierRights(step:Approach|undefined,m:Maneuver) {
  const result:{meters:number; split:boolean}[]=[];
  if (!step || !isJunction(m) || !m.modifier?.includes("right")) return result;
  const points=step.geometry?.coordinates, nodes=step.intersections;
  if (!Array.isArray(points) || !Array.isArray(nodes) || !points.length || !points[points.length-1]) return result;
  const scale=111320*Math.cos(points[points.length-1][1]*rad);
  const offsets=new Map<string,number>();
  const ambiguous=new Set<string>();
  let distance=0;
  for (let i=points.length-1;i>0;i--) {
    const a=points[i], b=points[i-1];
    if (!a || !b) return [];
    distance+=Math.hypot((a[0]-b[0])*scale,(a[1]-b[1])*111320);

    if (offsets.has(b.join())) ambiguous.add(b.join());
    offsets.set(b.join(),distance);
  }
  for (const node of nodes.slice(1)) {
    if (!node) return [];
    const base=nodes[0]?.geometry_index;
    const index=base!=null && node.geometry_index!=null ? node.geometry_index-base : -1;
    const point=node.location ?? (base!=null && base>=0 && Number.isInteger(index) && index>0 ? points[index] : undefined);
    if (!point || ambiguous.has(point.join())) return [];
    const meters=offsets.get(point.join());
    if (meters==null) return [];
    if (meters<12 || meters>1050) continue;
    const {bearings:b,entry,in:from,out:to}=node;
    if (!Array.isArray(b) || !Array.isArray(entry) || from==null || to==null || from===to ||
        !entry[to] || b.length!==entry.length || !b.every(Number.isFinite) ||
        !Number.isFinite(b[from]) || !Number.isFinite(b[to])) return [];
    const inbound=(b[from]+180)%360;
    for (let i=0;i<b.length;i++) {
      if (i===to || i===from || !entry[i]) continue;
      const angle=deltaAngle(b[i],inbound);
      const separation=deltaAngle(b[i],b[to]);
      if (angle<5 || angle>130 || separation<5) continue;
      const signedLane=node.lanes?.some(l=>l.valid===false && l.indications?.some(d=>d.includes("right")));
      const split=meters>=60 && meters<=500 && Math.abs(deltaAngle(b[to],inbound))<=30 &&
        (angle<=55 || !!signedLane) && b.length===3;
      result.push({meters,split});
    }
  }
  return result;
}

export function rightChoice(rights:ReturnType<typeof earlierRights>,ahead:number) {
  const pending=rights.filter(r=>r.meters<=ahead+18);
  if (!pending.length) return "normal";
  if (pending.length===1 && pending[0].split && ahead-pending[0].meters>22) return "second";
  return "pending";
}

export function rampText(m:Maneuver, second:boolean) {
  if (!second) return m.instruction;
  const target=m.instruction.match(/^Take (?:the )?(.+?) ramp\b(.*)$/i);
  return target ? "Take the second right onto "+target[1]+target[2] :
    "Take the second right. "+m.instruction;
}

// Distance, route refresh timestamps and changing display text are not maneuver identities.
export function maneuverCue(m:Maneuver, ahead:number, speed:number|null, second:boolean,
  spoken:Map<string,number>, pickup:boolean) {
  if (!(ahead>=0 && ahead<=previewDistance(m,speed,second))) return null;
  const key=cueKey({maneuver:m});
  if (spoken.has(key)) return null;
  const feet=Math.max(50,Math.round(ahead*3.28084/50)*50);
  const distance=ahead<250 ? feet+" feet" : (ahead/1609.344).toFixed(1)+" miles";
  const prefix=ahead<40 || second ? "" : "In "+distance+", ";
  const instruction=rampText(m,second);
  return {key,text:prefix+(pickup ? instruction.replace(/your destination/gi,"your pickup") : instruction)};
}

// Fan out only when the recommended lanes form an outside group on the indicated side.
export function splitSide(m:Maneuver, lanes:{selected:boolean}[]) {
  if (!isJunction(m) || lanes.every(l=>l.selected)) return 0;
  const side=m.modifier?.includes("right") ? 1 : m.modifier?.includes("left") ? -1 : 0;
  const ordered=side===1 ? lanes.slice().reverse() : lanes;
  const end=ordered.findIndex(l=>!l.selected);
  return end>0 && ordered.slice(end).every(l=>!l.selected) ? side : 0;
}

// A late ACCEPTED snapshot must never resurrect pickup after a confirmed start.
export function tripPhase(ride: {
  rideId:string; status:string; meter?:{rideId:string; running:boolean}|null;
}, startedId:string) {
  const running = ride.meter?.rideId===ride.rideId && ride.meter.running;
  return ride.status==="ACCEPTED" && (running || startedId===ride.rideId)
    ? "IN_ROUTE" : ride.status;
}

export function approachLanes(m:Maneuver, raw?:Lane[]) {
  const lanes=laneGuide(raw);
  if (!raw || !lanes || lanes.every(l=>l.selected) || m.type==="arrive") return null;
  const turn=m.modifier?.includes("left") ? "left" : m.modifier?.includes("right") ? "right" : "";
  if (turn && lanes.some((lane,i)=>{
    if (!lane.selected) return false;
    const l=raw[i];
    const directions=l.valid_indication ? [l.valid_indication] : l.indications ?? [];
    return directions.length>0 && !directions.some(d=>d.includes(turn));
  })) return null;
  const side=splitSide(m,lanes);
  const indices=lanes.flatMap((l,i)=>l.selected ? [i+1] : []);
  const n=indices.length;
  const edge=indices[n-1]===n ? "left" : indices[0]===lanes.length-n+1 ? "right" : "";
  const label=edge ? (n===1 ? "Use the "+edge+" lane" : "Use the "+edge+" "+n+" lanes") :
    (n===1 ? "Lane " : "Lanes ")+indices.join(", ")+" from left";
  return {lanes,side,label};
}

export type PickupMark = { trip:string; latitude:number; longitude:number; yards:number };
export function pickupMark(trip:string, originLat:number|undefined, originLng:number|undefined,
  fix:(Fix & {trip:string})|null, now:number):PickupMark|null {
  if (!trip || !fix || fix.trip!==trip || originLat==null || originLng==null ||
      fix.accuracy==null || ![originLat,originLng,fix.latitude,fix.longitude,fix.at,now,fix.accuracy].every(Number.isFinite) ||
      Math.abs(originLat)>90 || Math.abs(originLng)>180 || Math.abs(fix.latitude)>90 ||
      Math.abs(fix.longitude)>180 || fix.accuracy<0 || fix.accuracy>25 ||
      now<fix.at || now-fix.at>6000) return null;
  const {latitude,longitude}=fix;
  const a=Math.sin((latitude-originLat)*rad/2)**2 +
    Math.cos(originLat*rad)*Math.cos(latitude*rad)*Math.sin((longitude-originLng)*rad/2)**2;
  const meters=2*6371008.8*Math.asin(Math.sqrt(Math.min(1,a)));
  if (meters<=274.32+1e-8) return null;
  return {trip,latitude,longitude,yards:meters/0.9144};
}

// Junction arms and approach lanes describe different things.
// Sort legal forward choices left to right relative to the incoming road.
export function junctionArms(node?:Crossing) {
  if (!node) return null;
  const {bearings:b,entry,in:from,out:to}=node;
  if (!Array.isArray(b) || !Array.isArray(entry) || b.length!==entry.length ||
      from==null || to==null || from===to || !entry[to] || b[from]==null ||
      !b.every(v=>Number.isFinite(v) && v>=0 && v<=360) ||
      !entry.every(v=>typeof v==="boolean")) return null;
  const arms=b.map((v,i)=>({angle:deltaAngle(v,(b[from]+180)%360),selected:i===to,i}))
    .filter(a=>a.i!==from && entry[a.i] && Math.abs(a.angle)<=130)
    .sort((a,b)=>a.angle-b.angle);
  if (arms.filter(a=>Math.abs(a.angle)<=12).length>1 || arms.length<2 || arms.length>4 || !arms.some(a=>a.selected) ||
      arms.some((a,i)=>i>0 && a.angle-arms[i-1].angle<5)) return null;
  return arms;
}

export function junctionTitle(m:Maneuver) {
  const exit=m.instruction.match(/\bexit\s+(\d+[A-Z]?)(?=\b)/i)?.[1];
  const road=m.instruction.match(/\b(I|US|CA)[ -]?(\d+[A-Z]?)\b(?:\s+(North|South|East|West)\b)?/i);
  const route=road ? road[1].toUpperCase()+"-"+road[2]+(road[3] ? " "+road[3] : "") : "";
  return [exit ? "Exit "+exit : "",route].filter(Boolean).join(" · ") ||
    (m.type==="fork" ? "Road split" : m.type==="off ramp" ? "Exit" : "Ramp");
}

export function junctionView(m:Maneuver,node:Crossing|undefined,choice:string) {
  const title=junctionTitle(m);
  if (choice==="second") return {title,kind:"second",hint:"Take the second right",arms:null};
  if (choice==="pending") return {title,kind:"sign",hint:"Follow signs for your route",arms:null};
  const arms=junctionArms(node);
  if (!arms) return {title,kind:"sign",hint:"",arms:null};
  const index=arms.findIndex(a=>a.selected);
  const angle=arms[index].angle;
  if ((m.modifier?.includes("right") && angle<0) || (m.modifier?.includes("left") && angle>0))
    return {title,kind:"sign",hint:"",arms:null};
  const hint=Math.abs(angle)<=12 ? (m.modifier?.match(/left|right/) ? "" : "Continue straight") : index===0 ? "Left branch" : index===arms.length-1 ? "Right branch" :
    arms.length===3 ? "Middle branch" : "Branch "+(index+1)+" from left";
  return {title,kind:"fork",hint,arms};
}

export function longFollow(m:Maneuver,ahead:number) {
  return ahead>3218.688 && /^keep (left|right) to stay on /i.test(m.instruction)
    ? m.instruction.replace(/^keep (left|right) to stay on /i,"Continue on ") : m.instruction;
}

export function fullJunction(view:ReturnType<typeof junctionView>|null,
    guide:ReturnType<typeof approachLanes>,close:boolean) {
  return !!view && close && (!!guide || view.kind==="second" || !!view.arms);
}

type RefreshOption={duration:number; legs:{steps:{maneuver:Maneuver}[]}[]};
// Compare only routes returned by this refresh. Never restore a route the
// provider dropped, or let an old selection block off-route recovery.
export function refreshChoice(upcoming:{maneuver:Maneuver}[], options:RefreshOption[],
    pinned:boolean, reset:boolean, ahead:number) {
  if (reset || !upcoming.length || !options.length) return 0;
  const expected=upcoming.slice(0,3).map(cueKey);
  const score=options.map(option=>{
    const turns=option.legs[0]?.steps.filter(s=>s.maneuver.type!=="depart") ?? [];
    let n=0;
    while (n<expected.length && turns[n] && cueKey(turns[n])===expected[n]) n++;
    return n;
  });
  const best=Math.max(...score);
  if (!best) return 0;
  const index=score.indexOf(best);
  const gain=options[index].duration-options[0].duration;
  if (pinned || ahead<=1000 || gain<120) return index;
  return 0;
}

// Camera-only geometry. Keep the selected road's bends, even when the ramp
// loops back across the approach. Never join unrelated or missing segments.
type MapCoord={latitude:number;longitude:number};
type MapStep=Approach & {maneuver:Maneuver};
export function interchangeTrace(current:MapStep, next:MapStep|undefined, ahead:number,
    approaching:boolean, position:MapCoord) {
  const points=current.geometry?.coordinates;
  if (!Array.isArray(points) || points.length<2 || !Number.isFinite(ahead) || ahead<0 ||
      (!approaching && !isJunction(current.maneuver))) return null;
  const sx=111320*Math.cos(position.latitude*rad);
  const valid=(p:XY)=>p && Number.isFinite(p[0]) && Math.abs(p[0])<=180 &&
    Number.isFinite(p[1]) && Math.abs(p[1])<=90;
  const distance=(a:XY,b:XY)=>Math.hypot((a[0]-b[0])*sx,(a[1]-b[1])*111320);
  const mix=(a:XY,b:XY,t:number):XY=>[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])];
  const end=points[points.length-1];
  if (!valid(end)) return null;
  let left=ahead;
  const tail:XY[]=[end];
  for(let i=points.length-2;i>=0;i--){
    const a=points[i+1],b=points[i];
    if (!valid(b)) return null;
    const d=distance(a,b);
    if (d<0.01) continue;
    if (left<=d) {
      tail.push(mix(a,b,left/d));
      left=0;
      break;
    }
    tail.push(b);
    left-=d;
  }
  tail.reverse();
  if (left>2 || distance(tail[0],[position.longitude,position.latitude])>24) return null;
  let extra=0;
  if (approaching) {
    const out=next?.geometry?.coordinates;
    if (!out?.length || !valid(out[0]) || distance(end,out[0])>3) return null;
    for(let i=1;i<out.length;i++){
      const a=out[i-1],b=out[i];
      if (!valid(b)) return null;
      const d=distance(a,b);
      if (d<0.01) continue;
      const take=Math.min(d,600-extra);
      tail.push(mix(a,b,take/d));
      extra+=take;
      if (extra>=600) break;
    }
    if (extra<10) return null;
  } else {
    // Stay in interchange view briefly after entering the ramp, even if
    // the next instruction is many miles away.
    let traveled=-ahead;
    for(let i=1;i<points.length;i++){
      if (!valid(points[i-1]) || !valid(points[i])) return null;
      traveled+=distance(points[i-1],points[i]);
      if (traveled>500) return null;
    }
    if (ahead<30) return null;
  }
  const path:MapCoord[]=[];
  let length=0;
  for(let i=0;i<tail.length;i++){
    let p=tail[i];
    if (i>0) {
      const d=distance(tail[i-1],p);
      if (length+d>600 && !approaching) {
        p=mix(tail[i-1],p,(600-length)/d);
        length=600;
      } else length+=d;
    }
    path.push({longitude:p[0],latitude:p[1]});
    if (!approaching && length>=600) break;
  }
  return {path,arrowAt:approaching ? ahead+Math.min(70,extra*0.65) : Math.min(100,length*0.7)};
}

export function interchangeCamera(trace:NonNullable<ReturnType<typeof interchangeTrace>>,
    vehicle:MapCoord,heading:number,width:number,height:number) {
  const c=Math.cos(heading*rad),s=Math.sin(heading*rad);
  const sx=111320*Math.max(0.1,Math.cos(vehicle.latitude*rad));
  const toPoint=(x:number,y:number)=>({latitude:vehicle.latitude+y/111320,longitude:vehicle.longitude+x/sx});
  let l=0,r=0,t=0,b=0,remain=trace.arrowAt;
  let arrow:number[]|null=null;
  let prevX=0,prevY=0;
  trace.path.forEach((p,i)=>{
    const x=(p.longitude-vehicle.longitude)*sx, y=(p.latitude-vehicle.latitude)*111320;
    const right=x*c-y*s,forward=x*s+y*c;
    l=Math.min(l,right); r=Math.max(r,right); b=Math.min(b,forward); t=Math.max(t,forward);
    const dx=x-prevX,dy=y-prevY,d=Math.hypot(dx,dy);
    if (i && d>0 && remain>=0) {
      if (remain<=d) arrow=[prevX+dx*remain/d,prevY+dy*remain/d,dx/d,dy/d];
      remain-=d;
    }
    prevX=x; prevY=y;
  });
  const w=Math.max(240,width), h=Math.max(200,height);
  const span=Math.max(320,(t-b+110)*1.55,(r-l+110)*h/w*1.42);
  const across=(l+r)/2,along=(t+b)/2+span*0.055;
  const camera={center:toPoint(across*c+along*s,along*c-across*s),heading,pitch:24,
    altitude:span*1.25,zoom:Math.log2(156543.03*sx/111320*h/span)};
  const chevron=(a:number[])=>{
    const [x,y,u,v]=a,size=span*13/h;
    return [toPoint(x-size*(u+0.64*v),y-size*(v-0.64*u)),toPoint(x,y),
      toPoint(x-size*(u-0.64*v),y-size*(v+0.64*u))];
  };
  return {camera,arrow:arrow ? chevron(arrow) : []};
}
