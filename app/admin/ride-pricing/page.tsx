"use client";
import { useEffect, useState } from "react";
import Link from "next/link";

type Entry = {id:number; actorId:string; createdAt:string; expiresAt:string|null;
  meters:{rideId:string; stoppedAt:string|null}[]};
type Data = {history:Entry[]; allowed:boolean; scope:string; count:number; now:number;
  rates:{baseFareCents:number; perMileCents:number; perMinuteCents:number}; testMinute:number};
const url = "/api/admin/ride-pricing";
const money = (n:number) => "$"+(n/100).toFixed(2);
const date = (s:string) => new Date(s).toLocaleString();

export default function RidePricing() {
  const [data,setData] = useState<Data|null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  useEffect(()=>{
    let cancelled = false;
    async function load() {
      try {
        const response = await fetch(url,{cache:"no-store"});
        if (!response.ok) throw Error(response.status===403 ? "Admin access required." : "Could not load pricing.");
        const info = await response.json();
        if (!cancelled) setData(info);
      } catch(e) {
        if (!cancelled) {setData(null);setError(String(e))}
      }
    }
    if (busy) return;
    void load();
    const timer = setInterval(load,15000);
    return ()=>{cancelled=true;clearInterval(timer)};
  },[busy]);

  if (!data) return <p role="status">{error || "Loading ride pricing…"}</p>;
  const last = data.history[0];
  const remaining = last?.expiresAt ? Date.parse(last.expiresAt)-data.now : 0;
  const test = data.allowed && remaining>0;
  const {baseFareCents,perMileCents,perMinuteCents} = data.rates;
  async function change() {
    if (!window.confirm(test ? "Return new meters to Live Mode? Running meters keep their rates." :
      "Use $5/min for new rides between designated sandbox accounts for 60 minutes? Running meters keep their rates.")) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(url,{method:"POST",headers:{"Content-Type":"application/json","X-HDRIVEN-Mode":"1"},
        body:JSON.stringify({test:!test,version:last?.id ?? 0})});
      if (!res.ok) throw Error((await res.json()).error);
    } catch(e) {setError(String(e))}
    finally {setData(null);setBusy(false)}
  }
  return <div className="mx-auto max-w-3xl space-y-5">
    <Link href="/admin#fees" className="text-indigo-700">← Fees &amp; payments</Link>
    <h1 className="text-3xl font-bold">Ride pricing</h1>
    <section className="space-y-5 rounded-2xl border bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <strong>{test ? "Test Mode · "+Math.ceil(remaining/60000)+" min left" : "Live Mode"}</strong>
        <button type="button" role="switch" aria-label="Test Mode" aria-checked={test}
          disabled={busy || !data.allowed} onClick={change}
          className="flex rounded-full bg-slate-100 p-1 text-sm font-semibold disabled:opacity-60">
          <span className={"rounded-full px-3 py-2 "+(!test?"bg-indigo-700 text-white":"")}>Live Mode</span>
          <span className={"rounded-full px-3 py-2 "+(test?"bg-orange-700 text-white":"")}>Test Mode</span>
        </button>
      </div>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <table className="w-full text-right text-sm">
        <thead><tr><th className="text-left">Rate</th><th>Live</th><th>Test</th></tr></thead>
        <tbody>{[["Booking fee",baseFareCents,baseFareCents],["Per mile",perMileCents,perMileCents],
          ["Per minute",perMinuteCents,data.testMinute]].map(([label,live,trial])=>
          <tr key={label} className="border-t"><th className="py-3 text-left font-medium">{label}</th>
            <td>{money(Number(live))}</td><td>{money(Number(trial))}</td></tr>)}</tbody>
      </table>
      <p className="text-sm">Test Mode lasts 60 minutes and requires both accounts on the test list.
        Running meters keep their starting rates. This switch never changes Stripe mode.</p>
      <p className="rounded-lg bg-orange-50 p-3 text-sm text-orange-950">{data.allowed ?
        data.scope+" · "+data.count+" designated accounts" : "Test Mode locked. Check sandbox settings and test account IDs."}</p>
    </section>
    <h2 className="text-xl font-semibold">Recent changes</h2>
    {!data.history.length && <p>No changes recorded in this environment.</p>}
    {data.history.map(entry=><article className="break-all rounded-xl border bg-white p-4 text-sm" key={entry.id}>
      <strong>{entry.expiresAt?"Test Mode":"Live Mode"} · {date(entry.createdAt)}</strong>
      <p>Admin ID {entry.actorId}</p>
      {entry.expiresAt && <p>Scheduled expiry {date(entry.expiresAt)}</p>}
      {entry.meters.map(m=><p key={m.rideId}>Test ride {m.rideId} · {m.stoppedAt?"Stopped":"Running"}</p>)}
    </article>)}
  </div>;
}
