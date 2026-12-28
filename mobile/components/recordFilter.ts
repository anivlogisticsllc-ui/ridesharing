export const dates=["All time","Today","Yesterday","This week","Last week","This month","Last month","Last 7 days","Last 30 days","This year","Custom range"];
export const sorts=["Default","Newest","Oldest","Highest amount","Lowest amount"];
export const initial={date:"All time",from:"",to:"",method:"All",status:"All",kind:"All",sort:"Default",search:"",min:"",max:"",miles:""};
export type Filters=typeof initial;
export type Fields={at?:number;method?:string|null;state?:string;kind?:string;value?:number|null;search?:string;miles?:number|null};
const pt=new Intl.DateTimeFormat("en-US",{timeZone:"America/Los_Angeles",year:"numeric",month:"2-digit",day:"2-digit"});
export function dayKey(time:number){
  if(!Number.isFinite(time))return "";
  const parts=pt.formatToParts(time);
  return ["year","month","day"].map(k=>parts.find(p=>p.type===k)?.value).join("-");
}
function shift(day:string,n:number){
  const d=new Date(day+"T00:00:00Z");
  d.setUTCDate(d.getUTCDate()+n);
  return d.toISOString().slice(0,10);
}
export function range(f:Filters,today:string){
  const month=today.slice(0,7)+"-01";
  const monday=shift(today,-((new Date(today+"T00:00:00Z").getUTCDay()+6)%7));
  switch(f.date){
    case "Today":return [today,today];
    case "Yesterday":return [shift(today,-1),shift(today,-1)];
    case "This week":return [monday,shift(monday,6)];
    case "Last week":return [shift(monday,-7),shift(monday,-1)];
    case "This month":return [month,shift(shift(month,32).slice(0,7)+"-01",-1)];
    case "Last month":return [shift(month,-1).slice(0,7)+"-01",shift(month,-1)];
    case "This year":return [today.slice(0,4)+"-01-01",today.slice(0,4)+"-12-31"];
    case "Last 7 days":return [shift(today,-6),today];
    case "Last 30 days":return [shift(today,-29),today];
    case "Custom range":return [f.from,f.to];
    default:return ["",""];
  }
}
export function filterRows<T>(rows:T[],f:Filters,describe:(row:T)=>Fields,today=dayKey(Date.now())){
  const [start,end]=range(f,today);
  const q=f.search.trim().toLowerCase();
  const hits=rows.map(row=>({row,d:describe(row)})).filter(({d})=>{
    if(start||end){
      const day=dayKey(d.at??NaN);
      if(!day||day<start||day>end)return false;
    }
    return (f.method==="All"||f.method===d.method) && (f.kind==="All"||f.kind===d.kind)
      && (f.status==="All"||f.status===d.state) && (!q||(d.search??"").toLowerCase().includes(q))
      && (!f.min||(d.value!=null&&d.value>=Math.round(Number(f.min)*100)))
      && (!f.max||(d.value!=null&&d.value<=Math.round(Number(f.max)*100)))
      && (!f.miles||(d.miles!=null&&d.miles<=Number(f.miles)));
  });
  if(f.sort!=="Default")hits.sort((a,b)=>{
    const k=f.sort.endsWith("amount")?"value":"at";
    const x=a.d[k],y=b.d[k];
    if(x==null||!Number.isFinite(x))return y==null||!Number.isFinite(y)?0:1;
    if(y==null||!Number.isFinite(y))return -1;
    return f.sort==="Oldest"||f.sort==="Lowest amount"?x-y:y-x;
  });
  return hits.map(h=>h.row);
}
export function sums<T>(rows:T[],currency:(r:T)=>string,fields:Record<string,(r:T)=>number|null|undefined>){
  const totals=new Map<string,number>();
  for(const row of rows)for(const [label,read] of Object.entries(fields)){
    const n=read(row);
    if(n==null||!Number.isFinite(n))continue;
    const key=label+" "+currency(row).toUpperCase();
    totals.set(key,(totals.get(key)??0)+n);
  }
  return Array.from(totals,([key,n])=>key.replace(/ USD$/," $")+(key.endsWith(" USD")?"":" ")+(n/100).toFixed(2)).join("  ·  ");
}

// Refuse partial results from an older API or an interrupted page sequence.
export async function pages<T extends {more?:boolean},R>(load:(page:number)=>Promise<T>,extract:(data:T)=>R[],id:(row:R)=>string|undefined,active:()=>boolean){
  const rows:R[]=[];
  const seen=new Set<string>();
  for(let i=0;active();i++){
    const response=await load(i);
    if(typeof response.more!=="boolean")throw new Error("Filter update unavailable. Check the server deployment and refresh.");
    const before=rows.length;
    for(const row of extract(response)){
      const key=id(row);
      if(key&&seen.has(key))continue;
      if(key)seen.add(key);
      rows.push(row);
    }
    if(!response.more)return rows;
    if(before===rows.length)throw new Error("Records changed. Refresh to retry.");
  }
  throw new Error("Screen closed.");
}
