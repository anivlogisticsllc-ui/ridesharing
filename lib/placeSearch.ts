// Temporary results are display-only. Enable booking only with appropriate storage rights.
const airports = new Map([
  ["SFO","San Francisco International Airport"],
  ["OAK","Oakland International Airport"],
  ["SJC","San Jose International Airport"],
]);
const categories = new Map([["bar","bar"],["bars","bar"],["restaurants","restaurant"],
  ["hotels","hotel"],["movie theaters","movie_theater"],["cinemas","movie_theater"]]);
type Point = {latitude:number;longitude:number};
type Feature = {geometry?:{coordinates?:number[]};properties?:{
  feature_type:string;mapbox_id:string;name:string;address?:string;place_formatted?:string;
  coordinates?:{routable_points?:Point[]};
  context?:{place?:{name:string};locality?:{name:string};postcode?:{name:string};
    region?:{region_code:string};address?:{address_number:string;street_name:string}}
}};
export async function places(q:string,token:string,lat:number,lng:number,bbox:string) {
  const mode = process.env.HDRIVEN_PLACE_SEARCH;
  if (!["preview","booking"].includes(mode ?? "") || q.length<3 || q.length>120 ||
      Math.abs(lat)>90 || Math.abs(lng)>180) return [];
  const query=q.replace(/^(SFO|SJC|OAK)\b/i, s=>airports.get(s.toUpperCase()) ?? s);
  const category=categories.get(q.toLowerCase().replace(/ near me$/,""));
  const url=new URL("https://api.mapbox.com/search/searchbox/v1/"+(category?"category/"+category:"forward"));
  url.search=new URLSearchParams({access_token:token,country:"US",language:"en",limit:"8",
    proximity:lng+","+lat,bbox,...(category?{}:{q:query,types:"poi,address"})}).toString();
  try {
    const r=await fetch(url,{cache:"no-store",signal:AbortSignal.timeout(3500)});
    if(!r.ok) return [];
    const data=await r.json() as {features?:Feature[]};
    return (data.features ?? []).flatMap(f=>{
      const p=f.properties;
      if(!p?.name || !p.mapbox_id) return [];
      const poi=p.feature_type==="poi";
      if(!poi && (mode!=="booking" || p.feature_type!=="address")) return [];
      const c=p.context;
      const city=c?.place?.name || c?.locality?.name || "";
      const state=(c?.region?.region_code || "").replace(/^US-/,"");
      const zip=c?.postcode?.name || "";
      const street=(poi?p.address:p.name)?.split(",")[0]?.trim() || "";
      const match=street.match(/^(\d+[a-z]?(?:-\d+)?)\s+(.+)$/i);
      const streetNumber=match?.[1] || c?.address?.address_number || "";
      const streetName=match?.[2] || c?.address?.street_name || street || p.name;
      const point=p.coordinates?.routable_points?.[0];
      const lng=point?.longitude ?? f.geometry?.coordinates?.[0];
      const lat=point?.latitude ?? f.geometry?.coordinates?.[1];
      if(lat==null || lng==null || !Number.isFinite(lat)||!Number.isFinite(lng)|| Math.abs(lat)>90||Math.abs(lng)>180) return [];
      const detail=[street,p.place_formatted || [city,state,zip].join(" ")].filter(Boolean).join(", ");
      const preview=mode!=="booking" || !city || !state || !/^\d{5}$/.test(zip);
      return [{id:p.mapbox_id,label:poi?p.name+", "+detail:detail,venue:poi?p.name:"",detail,
        streetNumber,streetName,city,state,zip,lat:preview?null:lat,lng:preview?null:lng,preview}];
    }).slice(0,6);
  } catch { return []; } // Address entry remains available during outages.
}

// Shorten only the display line. Booking labels and routing data stay intact.
export function displaySuggestion(s: {detail?:string; label:string; state:string}) {
  let detail = (s.detail || s.label).trim().replace(/,\s*(United States(?: of America)?|USA|US)$/i, "");
  const state = s.state.toUpperCase();
  if (/^[A-Z]{2}$/.test(state)) {
    detail = detail.replace(/,\s*[a-z ]+(?=\s+\d{5}(?:-\d{4})?$)/i, ", " + state);
  }
  return {...s, detail: detail.replace(/, California(?= |$)/i, ", CA")};
}
