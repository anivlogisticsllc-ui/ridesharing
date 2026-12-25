import { bookingEstimateCents } from "./calculateFare";
type Coord = {lat:number; lng:number};

export async function routeQuote(a:Coord,b:Coord) {
  const token=process.env.MAPBOX_ACCESS_TOKEN?.trim();
  if(!token || ![a,b].every(p=>Number.isFinite(p.lat)&&Number.isFinite(p.lng)&&
    Math.abs(p.lat)<=90&&Math.abs(p.lng)<=180)) return null;
  try {
    const url="https://api.mapbox.com/directions/v5/mapbox/driving-traffic/"+
      a.lng+","+a.lat+";"+b.lng+","+b.lat+
      "?alternatives=true&overview=false&access_token="+encodeURIComponent(token);
    const res=await fetch(url,{cache:"no-store",signal:AbortSignal.timeout(10000)});
    if(!res.ok) return null;
    const data=await res.json();
    if(data.code!=="Ok" || !Array.isArray(data.routes)) return null;
    const routes:{distance:number;duration:number}[]=data.routes;
    const route=routes.filter(r=>Number.isFinite(r?.distance)&&r.distance>0&&
      Number.isFinite(r.duration)&&r.duration>0).sort((x,y)=>x.duration-y.duration)[0];
    if(!route) return null;
    const miles=route.distance/1609.344;
    const seconds=Math.ceil(route.duration);
    return {miles,seconds,baseCents:bookingEstimateCents(miles,seconds)};
  } catch { return null; }
}
