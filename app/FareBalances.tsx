"use client";
import { reviewDay, reviewWindow } from "@/lib/payments/fareReviewDates";
import { useCallback, useEffect, useRef, useState } from "react";

type Row = {
  rideId:string; fareCents:number; updatedAt:string; state:string;
  source:{stripePaymentIntentId?:string;ride:{
    originCity:string;destinationCity:string;tripCompletedAt:string|null;driver?:{name:string|null}|null
  }};
  rider?:{name?:string;email?:string}; riderId?:string;
  recovery?:{stripePaymentIntentId?:string;status:string};
  review?:{issue:string;hold:number|null;fare:number;tip:number;paymentId:string;
    replacement?:string;capturedAt:string|null;status:string};
  actor?:string; waivedBy?:string; reason?:string;
};
type Balances = {rows:Row[];card?:{id:string;last4:string}|null};
type Props = {admin?:boolean;blockedAction?:(blocked:boolean)=>void;settledAction?:()=>void};
const money = (n:number)=>"$"+(n/100).toFixed(2);
const active = (r:Row)=>r.state==="OPEN" || r.state==="PAYING";
const button = "inline-flex min-h-12 items-center justify-center gap-2 rounded-full px-6 py-3 font-semibold text-white shadow-md cursor-pointer transition hover:shadow-lg focus-visible:outline-2 focus-visible:outline-offset-4 disabled:cursor-wait disabled:opacity-70";

function VerifyFare({paymentId,updatedAt}:{paymentId:string;updatedAt:string}) {
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<{message:string;lines:string[];time:string}|null>(null);
  async function verify(){
    setBusy(true);
    setResult(null);
    try {
      const res=await fetch("/api/admin/fare-review",{
        method:"POST",cache:"no-store",headers:{"Content-Type":"application/json","X-HDRIVEN-Review":"1"},
        body:JSON.stringify({paymentId,updatedAt})
      });
      const data=await res.json();
      if (!data.message || !Array.isArray(data.lines)) throw Error();
      setResult({...data,time:new Date().toLocaleTimeString()});
    } catch {
      setResult({message:"Unable to verify. Refresh and review the references.",lines:[],time:""});
    } finally {setBusy(false);}
  }
  return <div className="mt-3">
    <button type="button" disabled={busy} onClick={()=>void verify()}
      className="cursor-pointer rounded-full bg-indigo-700 px-4 py-2 font-semibold text-white disabled:opacity-60">
      {busy?"Checking…":"Verify with Stripe"}
    </button>
    <span className="ml-2 text-xs text-slate-600">Sandbox · Read only</span>
    <div role="status" aria-live="polite">{busy && <p className="mt-2 text-indigo-800">Checking Stripe now. No payment will be taken.</p>}{result && <div className="mt-2 rounded-lg border bg-white p-3">
      {result.lines.length>0 && <p className="text-xs text-slate-500">Stripe sandbox · Checked at {result.time}</p>}
      {result.lines.map(line=><p key={line}>{line}</p>)}
      <p className="mt-1 font-medium">{result.message}</p>
    </div>}</div>
  </div>;
}

export default function FareBalances({admin=false,blockedAction,settledAction}:Props) {
  const [data,setData] = useState<Balances>({rows:[]});
  const [notice,setNotice] = useState({ok:false,text:""});
  const [load,setLoad] = useState("loading");
  const [busy,setBusy] = useState("");
  const [filter,setFilter] = useState("All");
  const [range,setRange] = useState("30");
  const [start,setStart] = useState("");
  const [end,setEnd] = useState("");
  const [search,setSearch] = useState("");
  const [editing,setEditing] = useState("");
  const [reason,setReason] = useState("");
  const [retry,setRetry] = useState("");
  const lock = useRef(false);
  const sequence = useRef(0);
  const reload = useCallback(async()=>{
    const n = ++sequence.current;
    setLoad("loading");
    try {
      const res = await fetch("/api/fare-recovery"+(admin?"?admin=1":""),{cache:"no-store"});
      if (!res.ok) throw Error();
      const next:Balances = await res.json();
      if (n!==sequence.current) return;
      setData(next);
      blockedAction?.(next.rows.some(active));
      setLoad("ready");
    } catch { if (n===sequence.current) setLoad("error"); }
  },[admin,blockedAction]);
  useEffect(()=>{
    const refresh = ()=>{if (!lock.current) void reload();};
    refresh();
    if (!admin) window.addEventListener("focus",refresh);
    return ()=>{sequence.current++;window.removeEventListener("focus",refresh);};
  },[reload,admin]);

  async function submit(row:Row,action:"waive"|"pay"|"check") {
    if (lock.current || load!=="ready") return;
    lock.current=true;
    setBusy(row.rideId);
    setNotice({ok:false,text:""});
    setRetry("");
    const {rideId,fareCents,updatedAt} = row;
    try {
      const res = await fetch("/api/fare-recovery",{
        method:"POST",headers:{"Content-Type":"application/json","X-HDRIVEN-Fare":"1"},
        body:JSON.stringify({rideId,fareCents,updatedAt,action,reason,cardId:data.card?.id})
      });
      const result = await res.json();
      if (result.canRetry) setRetry(rideId);
      setNotice({ok:res.ok,text:res.ok
        ? money(fareCents)+(admin?" waived. No payment collected.":" paid. No tip charged.")
        : result.message || "Unable to confirm. Check status."});
      if (res.ok) {setEditing("");setReason("");settledAction?.();}
    } catch {setNotice({ok:false,text:"Result unknown. Verify payment status before trying again."});}
    finally {await reload();lock.current=false;setBusy("");}
  }

  const due = data.rows.filter(active);
  if (!admin && !due.length && !notice.text && load!=="error") return null;
  const windowDates=reviewWindow(range,start,end);
  const stamp=(r:Row)=>r.source.ride.tripCompletedAt || r.updatedAt;
  const inRange=(r:Row)=>windowDates.includes(reviewDay(stamp(r)));
  const outside=admin ? data.rows.filter(r=>(active(r) || r.state==="NEEDS ATTENTION") && !inRange(r)) : [];
  const needle=search.trim().toLowerCase();
  const scoped=admin ? data.rows.filter(r=>inRange(r) && (!needle || JSON.stringify(r).toLowerCase().includes(needle)))
    .sort((a,b)=>Date.parse(stamp(b))-Date.parse(stamp(a))) : data.rows;
  const matches=(r:Row,f:string)=>f==="All" || (f==="Outstanding"?active(r):r.state===f.toUpperCase());
  const visible=scoped.filter(r=>matches(r,filter));
  const groups=["Needs attention","Outstanding","Recovered","Paid","Waived"];
  const choose=(f:string)=>{setFilter(f);setEditing("");setReason("");};
  const reset=()=>{choose("All");setRange("30");setSearch("");setStart("");setEnd("");};
  const disabled = !!busy || load!=="ready";
  return <section id="fare-balance" className="my-5 rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-bold">{admin?"Ride fare recovery":due.length?"Outstanding ride fare":"Ride payment"}</h2>
      {admin && <button disabled={disabled} onClick={()=>void reload()} className="rounded-full border px-4 py-2 cursor-pointer">Refresh</button>}
    </div>
    {admin && <>
      <p className="mt-3 text-sm text-slate-700">Needs attention · Check Stripe and compare the ride details. A flag alone does not mean the rider owes money. Only eligible outstanding balances can be waived.</p>
      <details className="mt-3 rounded-xl border bg-slate-50 p-3 text-sm">
        <summary className="cursor-pointer font-semibold">How to review a payment</summary>
        <p className="mt-2">Needs attention means local records are incomplete or inconsistent. Verify with Stripe, then compare the ride details, payment references and driver transaction. No rider debt is created by a flag.</p>
        <p className="mt-2">Outstanding fares are separate. Riders can pay through their account. Waive only when the balance should be forgiven. A waiver does not collect payment.</p>
        <p className="mt-2">Recovered means HDRIVEN shows a successful replacement capture and matching driver gross. No collection is needed. This does not confirm a bank transfer. Paid and Waived show resolved fare balances.</p>
      </details>
      <div className="my-4 flex flex-wrap items-end gap-3 text-sm">
        <label>Trip completion (Pacific)
          <select className="mt-1 block rounded-lg border bg-white p-2" value={range}
            onChange={e=>{setRange(e.target.value);setEditing("");setReason("");}}>
            {["7","30","90"].map(n=><option key={n} value={n}>Last {n} days</option>)}
            <option value="all">All time</option><option value="custom">Custom dates</option>
          </select>
        </label>
        {range==="custom" && <>
          <label>From<input type="date" className="mt-1 block rounded-lg border p-2" value={start} onChange={e=>setStart(e.target.value)}/></label>
          <label>Through<input type="date" className="mt-1 block rounded-lg border p-2" value={end} onChange={e=>setEnd(e.target.value)}/></label>
        </>}
        <button className="cursor-pointer rounded-lg border px-3 py-2" onClick={reset}>Reset filters</button>
      </div>
      {windowDates.invalid && <p role="alert" className="mb-3 text-sm text-amber-900">Choose both dates with the end on or after the start.</p>}
      {load==="ready" && !windowDates.invalid && <>
        <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {groups.map(f=>{
            const items=scoped.filter(r=>matches(r,f));
            return <button key={f} aria-pressed={filter===f} onClick={()=>choose(f)}
              className={"cursor-pointer rounded-xl border p-3 text-left "+(filter===f?"border-indigo-500 bg-indigo-50":"border-slate-200 hover:bg-slate-50")}>
              <span className="block text-sm font-medium">{f}</span>
              <strong className="block text-2xl">{items.length}</strong>
              <span className="text-xs text-slate-600">{f==="Outstanding"?money(items.reduce((n,r)=>n+r.fareCents,0))+" due":
                f==="Needs attention"?"Review only":f==="Recovered"?"Replacements":f==="Paid"?"Fares paid":"Fares waived"}</span>
            </button>;
          })}
        </div>
        {outside.length>0 && <div className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          {outside.length} unresolved outside this date range · {outside.filter(active).length} outstanding · {outside.filter(r=>!active(r)).length} need attention.{" "}
          <button className="cursor-pointer font-semibold underline" onClick={()=>{reset();setRange("all");}}>Show all dates and clear filters</button>
        </div>}
      </>}
      <p className="mb-3 text-xs text-slate-600">Select a card to filter by status. Counts follow dates and search. Flagged totals are for review only. Dates use the last update if completion is missing. History includes the latest 100 resolved fares and 100 settled replacements.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-pressed={filter==="All"} onClick={()=>choose("All")}
          className={"cursor-pointer rounded-full border px-4 py-2 text-sm "+(filter==="All"?"bg-slate-900 text-white":"bg-white")}>All statuses</button>
        <input aria-label="Search fares" placeholder="Rider, route, ride or payment ID" value={search}
          onChange={e=>setSearch(e.target.value)} className="min-w-0 grow rounded-xl border px-4 py-2"/>
      </div>
      {load==="ready" && !windowDates.invalid && <p aria-live="polite" className="mt-3 text-sm text-slate-600">{filter} · {visible.length} shown</p>}
    </>}
    {!admin && due.length>0 && <p className="mt-2 text-sm">Pay the outstanding balance to request another ride. No tip will be charged.</p>}
    {notice.text && <p role="status" className={"mt-3 rounded-xl p-3 font-medium "+(notice.ok?"bg-emerald-50 text-emerald-900":"bg-amber-50 text-amber-900")}>{notice.text}</p>}
    {load==="error" && <p role="alert">Unable to verify balances. <button className="underline" onClick={()=>void reload()}>Refresh status</button></p>}
    {load==="loading" && !busy && <p role="status">Checking balances…</p>}
    {admin && load==="ready" && !windowDates.invalid && !visible.length && <p className="mt-5">No matching fares.</p>}
    {visible.map(row=>{
      const fare = money(row.fareCents);
      const ride = row.source.ride;
      const checking = row.state==="PAYING" && retry!==row.rideId;
      const working = busy===row.rideId;
      return <article key={row.rideId} className="mt-4 border-t border-slate-200 pt-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="max-w-xl">
            <div className="mb-2 flex items-center gap-3">
              <strong className="text-xl">{row.review?.issue?"Recorded total · ":""}{fare}</strong>
              <span className={"rounded-full px-3 py-1 text-xs font-semibold "+(active(row) || row.review?.issue?"bg-amber-100 text-amber-900":row.state==="PAID" || row.state==="RECOVERED"?"bg-emerald-100 text-emerald-900":"bg-slate-100")}>
                {row.review?(row.review.issue?"Needs attention":"Recovered"):row.state==="OPEN"?"Unpaid":row.state==="PAYING"?"Payment unresolved":row.state==="PAID"?"Paid":"Waived"}
              </span>
            </div>
            <p className="font-medium">{ride.originCity} → {ride.destinationCity}</p>
            {ride.tripCompletedAt && <p className="text-slate-600">{admin ? new Date(ride.tripCompletedAt).toLocaleString("en-US",{timeZone:"America/Los_Angeles",timeZoneName:"short"}) : new Date(ride.tripCompletedAt).toLocaleString()}</p>}
            {admin ? <p>Rider · {row.rider?.name || row.riderId} {row.rider?.email} · Driver · {ride.driver?.name || "Unknown"}</p> :
              <a href={"/rider/trips/"+row.rideId} className="text-indigo-700 underline">View trip</a>}
          </div>
          {!admin && <div className="flex flex-col items-center gap-2">
            {(checking || data.card?.last4) && <button type="button" disabled={disabled} aria-busy={working}
              className={button+" bg-indigo-600 hover:bg-indigo-700"} onClick={()=>void submit(row,checking?"check":"pay")}>
              {working && <span aria-hidden="true" className="size-5 animate-spin rounded-full border-2 border-white border-t-transparent"/>}
              <span role="status">{working?(checking?"Checking payment…":"Processing "+fare+"…"):checking?"Check payment":"Pay "+fare+" now"}</span>
            </button>}
            <a className="text-slate-600 underline" href="/account/billing">{data.card?.last4?"Card ending "+data.card.last4+" · Manage":"Choose a saved card"}</a>
          </div>}
          {admin && active(row) && <button disabled={disabled} className="cursor-pointer rounded-full border border-red-300 px-4 py-2 font-semibold text-red-700 hover:bg-red-50"
            onClick={()=>{setEditing(row.rideId);setReason("");}}>Waive fare</button>}
        </div>
        {admin && <>
          {row.review && <div className="my-3 rounded-xl bg-slate-50 p-3">
            <p className="font-medium">{row.review.issue || "No collection needed. HDRIVEN shows a successful replacement charge and matching driver gross."}</p>
            <div className="my-2 flex flex-wrap gap-x-5 gap-y-1">
              <span>Fare {money(row.review.fare)}</span><span>Selected tip {money(row.review.tip)}</span>
              {row.review.hold!==null && <span>Original hold {money(row.review.hold)}</span>}
              {row.review.issue && !row.review.capturedAt && row.review.hold!==null && row.fareCents>row.review.hold &&
                <span>Above original hold {money(row.fareCents-row.review.hold)}</span>}
              <span>Recorded status · {row.review.status}</span>
              {row.review.capturedAt && <span>Captured {new Date(row.review.capturedAt).toLocaleString()}</span>}
            </div>
            {row.review.issue && <p className="mb-2 text-amber-900">Verify first. If Stripe already received money, check the ledger before any further action. This review cannot retry or waive a charge.</p>}
            <a href={"/admin/rides/"+row.rideId} className="text-indigo-700 underline">View ride details</a>
            <VerifyFare key={row.review.paymentId+row.updatedAt} paymentId={row.review.paymentId} updatedAt={row.updatedAt}/>
          </div>}
          <p className="my-2 break-all text-xs text-slate-600">Ride {row.rideId} · Updated {new Date(row.updatedAt).toLocaleString()}</p>
          <details className="break-all"><summary className="cursor-pointer text-indigo-700">Payment references</summary>
            <p>Original · {row.source.stripePaymentIntentId || "Unavailable"}</p>
            {row.review ? <>
              <p>Payment · {row.review.paymentId}</p>
              <p>Replacement · {row.review.replacement || "None"}</p>
            </> : <p>Recovery · {row.recovery?.stripePaymentIntentId || "None"} {row.recovery?.status}</p>}
          </details>
          {row.waivedBy && <p className="mt-2 break-words">Waived by {row.actor || row.waivedBy} · {row.reason}</p>}
          {editing===row.rideId && active(row) && <div className="mt-3 rounded-xl bg-red-50 p-4">
            <label>Waive {fare} permanently without collecting payment? Record a reason (5–500 characters).
              <textarea disabled={!!busy} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} className="my-3 block w-full rounded-lg border bg-white p-3"/>
            </label>
            <button disabled={disabled || reason.trim().length<5} onClick={()=>void submit(row,"waive")} className={button+" bg-red-700 disabled:opacity-50"}>{working?"Saving…":"Confirm waiver"}</button>
            <button disabled={!!busy} className="ml-4 cursor-pointer underline" onClick={()=>setEditing("")}>Cancel</button>
          </div>}
        </>}
      </article>;
    })}
  </section>;
}
