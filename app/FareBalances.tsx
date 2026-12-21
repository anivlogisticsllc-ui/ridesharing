"use client";
import { useCallback, useEffect, useRef, useState } from "react";

type Row = {
  rideId:string; fareCents:number; updatedAt:string; state:string;
  source:{stripePaymentIntentId?:string;ride:{
    originCity:string;destinationCity:string;tripCompletedAt:string|null;driver?:{name:string|null}|null
  }};
  rider?:{name?:string;email?:string}; riderId?:string;
  recovery?:{stripePaymentIntentId?:string;status:string};
  actor?:string; waivedBy?:string; reason?:string;
};
type Balances = {rows:Row[];card?:{id:string;last4:string}|null};
type Props = {admin?:boolean;blockedAction?:(blocked:boolean)=>void;settledAction?:()=>void};
const money = (n:number)=>"$"+(n/100).toFixed(2);
const active = (r:Row)=>r.state==="OPEN" || r.state==="PAYING";
const button = "inline-flex min-h-12 items-center justify-center gap-2 rounded-full px-6 py-3 font-semibold text-white shadow-md cursor-pointer transition hover:shadow-lg focus-visible:outline-2 focus-visible:outline-offset-4 disabled:cursor-wait disabled:opacity-70";

export default function FareBalances({admin=false,blockedAction,settledAction}:Props) {
  const [data,setData] = useState<Balances>({rows:[]});
  const [notice,setNotice] = useState({ok:false,text:""});
  const [load,setLoad] = useState("loading");
  const [busy,setBusy] = useState("");
  const [filter,setFilter] = useState("All");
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
    window.addEventListener("focus",refresh);
    return ()=>{sequence.current++;window.removeEventListener("focus",refresh);};
  },[reload]);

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
  const visible = data.rows.filter(r=>
    (filter==="All" || (filter==="Outstanding"?active(r):r.state===filter.toUpperCase())) &&
    JSON.stringify(r).toLowerCase().includes(search.trim().toLowerCase()));
  const disabled = !!busy || load!=="ready";
  return <section id="fare-balance" className="my-5 rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-bold">{admin?"Ride fare recovery":due.length?"Outstanding ride fare":"Ride payment"}</h2>
      {admin && <button disabled={disabled} onClick={()=>void reload()} className="rounded-full border px-4 py-2 cursor-pointer">Refresh</button>}
    </div>
    {admin && <>
      <p className="my-3 text-sm text-slate-600">{due.length} outstanding · <strong>{money(due.reduce((n,r)=>n+r.fareCents,0))} due</strong> · History includes the latest 100 resolved fares.</p>
      <div className="flex flex-wrap gap-2">
        {["All","Outstanding","Paid","Waived"].map(f=>
          <button key={f} aria-pressed={filter===f} onClick={()=>setFilter(f)}
            className={"cursor-pointer rounded-full border px-4 py-2 text-sm "+(filter===f?"bg-slate-900 text-white":"bg-white")}>{f}</button>)}
        <input aria-label="Search fares" placeholder="Rider, route, ride or payment ID" value={search}
          onChange={e=>setSearch(e.target.value)} className="min-w-0 grow rounded-xl border px-4 py-2"/>
      </div>
    </>}
    {!admin && due.length>0 && <p className="mt-2 text-sm">Pay the outstanding balance to request another ride. No tip will be charged.</p>}
    {notice.text && <p role="status" className={"mt-3 rounded-xl p-3 font-medium "+(notice.ok?"bg-emerald-50 text-emerald-900":"bg-amber-50 text-amber-900")}>{notice.text}</p>}
    {load==="error" && <p role="alert">Unable to verify balances. <button className="underline" onClick={()=>void reload()}>Refresh status</button></p>}
    {load==="loading" && !busy && <p role="status">Checking balances…</p>}
    {admin && load==="ready" && !visible.length && <p className="mt-5">No matching fares.</p>}
    {visible.map(row=>{
      const fare = money(row.fareCents);
      const ride = row.source.ride;
      const checking = row.state==="PAYING" && retry!==row.rideId;
      const working = busy===row.rideId;
      return <article key={row.rideId} className="mt-4 border-t border-slate-200 pt-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="max-w-xl">
            <div className="mb-2 flex items-center gap-3">
              <strong className="text-xl">{fare}</strong>
              <span className={"rounded-full px-3 py-1 text-xs font-semibold "+(active(row)?"bg-amber-100 text-amber-900":row.state==="PAID"?"bg-emerald-100 text-emerald-900":"bg-slate-100")}>
                {row.state==="OPEN"?"Unpaid":row.state==="PAYING"?"Payment unresolved":row.state==="PAID"?"Paid":"Waived"}
              </span>
            </div>
            <p className="font-medium">{ride.originCity} → {ride.destinationCity}</p>
            {ride.tripCompletedAt && <p className="text-slate-600">{new Date(ride.tripCompletedAt).toLocaleString()}</p>}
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
          <p className="my-2 break-all text-xs text-slate-600">Ride {row.rideId} · Updated {new Date(row.updatedAt).toLocaleString()}</p>
          <details className="break-all"><summary className="cursor-pointer text-indigo-700">Payment references</summary>
            <p>Original · {row.source.stripePaymentIntentId || "Unavailable"}</p>
            <p>Recovery · {row.recovery?.stripePaymentIntentId || "None"} {row.recovery?.status}</p>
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
