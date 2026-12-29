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

export function cueKey(step: {maneuver:{type:string; instruction:string; location?:XY; modifier?:string}}, ahead:number) {
  const m=step.maneuver;
  const place=m.location?.map(n=>n.toFixed(4)).join(",") ?? m.instruction;
  const stage=ahead>2000 ? "cruise" : ahead>650 ? "prepare" : ahead>120 ? "approach" : "now";
  return [place,m.type,m.modifier,stage].join("|");
}

export function speedColor(speed:number, limit:number|null) {
  return limit == null || speed <= limit ? "#10233e" : speed-limit <= 5 ? "#a34606" : "#b91c1c";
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

export function previewDistance(m:Maneuver, speed:number|null) {
  return isJunction(m) ? 1610 : (speed ?? 0)>=45 ? 800 : 350;
}

// Use remaining route distance rather than a narrow GPS crossing window.
// Speak only the current stage, even if we missed an earlier one.
export function junctionCue(m:Maneuver, meters:number, stages:Map<string,number>) {
  if (!isJunction(m) || !(meters>=0 && meters<=1610)) return null;
  const stage=meters>805 ? 1 : meters>320 ? 2 : 3;
  const distance=meters>=250 ? (meters/1609.344).toFixed(1).replace(/^1\.0$/,"one") :
    String(Math.max(50,Math.round(meters*3.28084/50)*50));
  const units=meters<250 ? "feet" : distance==="one" ? "mile" : "miles";
  const prefix=meters<40 ? "" : "In "+distance+" "+units+", ";
  const key=cueKey({maneuver:m},0);
  if (stage <= (stages.get(key) ?? 0)) return null;
  const short=m.instruction.split(/ toward | towards /i)[0];
  return {stage,key,text:prefix+(stage===1 || !short.match(/\bexit\s+\d/i) ? m.instruction : short)};
}

// Fan out only when the recommended lanes form an outside group on the indicated side.
export function splitSide(m:Maneuver, lanes:{selected:boolean}[]) {
  if (!isJunction(m) || lanes.every(l=>l.selected)) return 0;
  const side=m.modifier?.includes("right") ? 1 : m.modifier?.includes("left") ? -1 : 0;
  const ordered=side===1 ? lanes.slice().reverse() : lanes;
  const end=ordered.findIndex(l=>!l.selected);
  return end>0 && ordered.slice(end).every(l=>!l.selected) ? side : 0;
}
