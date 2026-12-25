"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { parseBands, proposedBands, warnings, type Band } from "@/lib/payments/usageBands";

type Version = { removal: { reason: string; removedAt: string; removedBy: string } | null; id: string; effectiveAt: string; bands: Band[]; createdBy: string; overrideNote: string | null };
type State = { live: boolean; readable: boolean; revision: string; blockers?: string[]; enabled: boolean; now: string; versions: Version[] };
const url = "/api/admin/usage-fees";
const usd = (n: number) => "$" + (n / 100).toFixed(2);
function cents(value: string) {
  return /^\d+(\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : NaN;
}
const draft = (bands: Band[]) => bands.map(b => ({ from: usd(b.from).slice(1), fee: usd(b.fee).slice(1) }));
const input = "w-full rounded-lg border border-slate-300 bg-white p-2 text-sm";
function describe(bands: Band[]) {
  return bands.map(b => usd(b.from) + "+ → " + usd(b.fee)).join(" · ");
}
async function read(): Promise<State> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw Error("Cannot load pricing. Check Admin access and migration status.");
  return res.json();
}

export default function UsageFees() {
  const [data, setData] = useState<State | null>(null);
  const [rows, setRows] = useState(draft(proposedBands));
  const [date, setDate] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Version | null>(null);
  const [later, setLater] = useState(false);
  const [now, setNow] = useState(0);
  const [note, setNote] = useState("");
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  function load(state: State) {
    setData(state);
    setNow(Date.parse(state.now));
    setLater(false);
    setEditing(null);
    const current = state.versions.find(v => !v.removal && Date.parse(v.effectiveAt) <= Date.parse(state.now));
    setRows(draft(current?.bands ?? state.versions.find(v => !v.removal)?.bands ?? proposedBands));
    setAck(false);
    setNote("");
    setDate("");
  }
  useEffect(() => {
    let live = true;
    read().then(state => { if (live) load(state); }).catch(e => { if (live) setMessage(e.message); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!data) return;
    const offset = Date.parse(data.now) - Date.now();
    const update = () => setNow(Date.now() + offset);
    const timer = window.setInterval(update, 1000);
    window.addEventListener("focus", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, [data]);
  const live = data?.versions.filter(v => !v.removal) ?? [];
  const active = live.find(v => Date.parse(v.effectiveAt) <= now);
  const upcoming = live.filter(v => Date.parse(v.effectiveAt) > now).reverse();
  const next = upcoming[0];
  let bands: Band[] = [];
  let error = "";
  try {
    bands = parseBands(rows.map(r => ({ from: cents(r.from), fee: cents(r.fee) })));
  } catch (e) { error = e instanceof Error ? e.message : "Check the ranges."; }
  const flagged = warnings(bands);
  function change(next: typeof rows) { setRows(next); setAck(false); setMessage(""); }

  const scheduling = later;
  const dateError = !later ? "" : !date ? "Select a start time."
    : !Number.isFinite(Date.parse(date)) || Date.parse(date) <= now ? "Choose a future time."
    : upcoming.some(v => v.id !== editing?.id && Date.parse(v.effectiveAt) === Date.parse(date))
      ? "Another schedule starts then. Edit that schedule or choose another time." : "";
  const reference = later ? editing : active;
  const unchanged = reference && !error && (!later || Date.parse(date) === Date.parse(reference.effectiveAt)) &&
    reference.bands.length === bands.length &&
    reference.bands.every((b,i) => b.from === bands[i].from && b.fee === bands[i].fee);

  function edit(v: Version | null) {
    const at = v ? new Date(v.effectiveAt) : null;
    setDate(at ? new Date(at.getTime() - at.getTimezoneOffset()*60000).toISOString().slice(0,16) : "");
    setConfirmId(null);
    setEditing(v);
    setLater(!!v);
    setNote(""); setAck(false); setMessage("");
    setRows(draft(v?.bands ?? active?.bands ?? proposedBands));
    document.getElementById("editor")?.scrollIntoView({block:"start"});
  }

  async function publish(remove?: Version) {
    if (!data?.enabled || busy || (!remove && (error || dateError || unchanged))) return;
    const action = remove ? "REMOVE" : !later ? "APPLY" : editing ? "EDIT" : "SCHEDULE";
    if (data.live) {
      const when = remove ? new Date(remove.effectiveAt).toLocaleString() : later ? new Date(date).toLocaleString() : "immediately";
      if (!window.confirm("LIVE pricing · " + action + " · " + when + "\n" + describe(remove?.bands ?? bands))) return;
    }
    setConfirmId(null);
    setBusy(true);
    setMessage("Saving…");
    try {
      const res = await fetch(url, {
        method: "POST", signal: AbortSignal.timeout(20000), headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ live: data.live, action, target: remove?.id ?? editing?.id, revision: data.revision,
          bands, effectiveAt: !remove && later ? new Date(date).toISOString() : null,
          acknowledged: ack, note }),
      });
      const result = await res.json().catch(() => null);
      if (!res.ok || !result?.ok) {
        setMessage(result?.error || "No confirmation. Reload history before retrying.");
        return;
      }
      const fresh = await read();
      if (remove && editing?.id !== remove.id) {
        setData(fresh); setNow(Date.parse(fresh.now));
      } else load(fresh);
      setMessage(remove ? "Schedule removed. Other versions were preserved." :
        later ? "Saved for " + new Date(result.saved.effectiveAt).toLocaleString() :
        "Applied now. Future schedules are unchanged.");
    } catch {
      setMessage("Could not verify the result. Reload history before retrying.");
    } finally { setBusy(false); }
  }
  return (
    <main className="mx-auto max-w-4xl space-y-5 px-4 py-10 text-slate-900">
      <nav className="flex flex-wrap gap-4 text-sm underline">
        <Link href="/admin#fees">Admin fees &amp; payments</Link>
        <Link href="/admin/payouts">Back to payouts</Link>
      </nav>
      <h1 className="text-3xl font-semibold">Platform usage fees</h1>
      <section className="space-y-2 rounded-xl bg-slate-900 p-5 text-white">
        <h2 className="font-medium">Current pricing{data && (data.live ? " · LIVE" : data.readable ? " · Sandbox" : " · Default")}</h2>
        <p>{!data ? "Loading…" : !data.readable ? "Default pricing · 10% of fare" : active ? describe(active.bands) : "10% of fare applies until a flat-fee version takes effect."}</p>
        {data?.readable && next && <p className="text-sm text-emerald-200">Next change · {new Date(next.effectiveAt).toLocaleString()} · {next.bands.length} ranges</p>}
        <p className="text-sm text-slate-300">CARD and CASH use the fare after discounts at meter stop. Tips and cancellations are excluded.</p>
      </section>
      {data && !data.enabled && (
        <div role="status" className="space-y-2 rounded-xl border border-amber-400 bg-amber-50 p-4 text-sm">
          <strong>Admin access confirmed. You can edit a preview, but publishing is disabled.</strong>
          {data.blockers?.map(reason => <p key={reason}>{reason}</p>)}
          <p>Preview changes are unsaved. Reloading clears them.</p>
        </div>
      )}
      {message && <p role="status" className="sticky top-2 z-10 rounded-xl border border-blue-300 bg-blue-50 p-3 text-blue-950">{message}</p>}
      <section className="space-y-3">
        <h2 className="font-semibold">Upcoming schedules ({upcoming.length})</h2>
        {upcoming.map(v => <article key={v.id} className="rounded-xl border bg-white p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <strong>{new Date(v.effectiveAt).toLocaleString()}</strong>
            <div className="flex gap-4">
              <button type="button" disabled={busy || !data?.enabled} className="font-medium text-blue-800 underline" onClick={() => edit(v)}>Edit</button>
              {confirmId === v.id ? (
                <span className="inline-flex flex-wrap items-center gap-3" role="group" aria-label="Confirm schedule removal">
                  Remove this schedule?
                  <button type="button" disabled={busy || !data?.enabled} className="font-semibold text-rose-700 underline" onClick={() => publish(v)}>Yes, remove</button>
                  <button type="button" disabled={busy} className="underline" onClick={() => setConfirmId(null)}>Cancel</button>
                </span>
              ) : (
                <button type="button" disabled={busy || !data?.enabled} className="font-medium text-rose-700 underline" onClick={() => setConfirmId(v.id)}>Remove schedule</button>
              )}
            </div>
          </div>
          <p className="mt-2">{describe(v.bands)}</p>
        </article>)}
      </section>
      <fieldset id="editor" disabled={!data || busy} className="scroll-mt-24 space-y-4 rounded-xl border bg-white p-5">
        <h2 className="text-lg font-semibold">{editing ? "Editing " + new Date(editing.effectiveAt).toLocaleString() : data?.live ? "New live version" : "New pricing version"}</h2>
        {editing && <button type="button" className="underline" onClick={() => edit(null)}>Cancel editing</button>}
        <p className="text-sm">Enter minimum fares in USD. Each range ends one cent before the next. The last range has no upper limit.</p>
        <div className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-2 text-sm">
          <b>From</b><b>Through</b><b>Flat fee</b><span />
          {rows.map((r,i) => (
            <div key={i} className="contents">
              <input aria-label={`Minimum ${i+1}`} className={input} readOnly={!i} value={r.from} inputMode="decimal"
                onChange={e => change(rows.map((v,j) => i===j ? {...v,from:e.target.value} : v))} />
              <span>{!rows[i+1] ? "No limit" : bands.length ? usd(bands[i+1].from-1) : "—"}</span>
              <input aria-label={`Fee ${i+1}`} className={input} value={r.fee} inputMode="decimal"
                onChange={e => change(rows.map((v,j) => i===j ? {...v,fee:e.target.value} : v))} />
              <button disabled={!i} className="text-rose-700 disabled:opacity-30" onClick={() => change(rows.filter((_,j) => j!==i))}>Remove</button>
            </div>
          ))}
        </div>
        <button className="text-sm underline" disabled={rows.length>=100} onClick={() => change([...rows,{from:"",fee:""}])}>+ Add range</button>
        {error && <p role="alert" className="text-rose-700">{error}</p>}
        {!!flagged.length && <div className="space-y-3 rounded-xl border border-amber-500 bg-amber-50 p-4">
          <p role="alert" className="font-semibold">Fee exceeds 10% at {flagged.map(b => usd(b.from)).join(", ")}</p>
          <label><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)} /> I authorize this exception.</label>
          <textarea aria-label="Exception reason" className={input} placeholder="Document the reason" maxLength={1000} value={note} onChange={e=>setNote(e.target.value)} />
        </div>}
        <div className="space-y-3 border-t pt-4">
          <h3 className="font-medium">{editing ? "Scheduled start" : "Start time for a new version"}</h3>
          {!later && next && <p className="text-sm text-slate-600">
            These fees will apply until {new Date(next.effectiveAt).toLocaleString()}. Future schedules stay in place.
          </p>}
          {!editing && <div className="flex flex-wrap gap-5 text-sm">
            <label>
              <input type="radio" name="start" checked={!scheduling}
                onChange={() => { setLater(false); setMessage(""); }} /> Apply now
            </label>
            <label>
              <input type="radio" name="start" checked={scheduling}
                onChange={() => { setLater(true); setMessage(""); }} /> Schedule
            </label>
          </div>}
          {scheduling && <label className="block text-sm">Effective date and time (local)
            <input type="datetime-local" className={input} value={date} onChange={e => {
              setLater(true); setDate(e.target.value); setMessage("");
            }} />
          </label>}
          {!unchanged && !error && dateError && <p role="alert" className="text-sm text-amber-900">{dateError}</p>}
          {unchanged && !message && <p className="text-sm text-slate-600">These fees are already saved. Edit a range to publish a new version.</p>}
          <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-xs text-slate-600">Publishing creates a permanent version.</span>
            <button type="button" className="w-full rounded-lg bg-slate-900 px-5 py-3 text-white disabled:opacity-50 sm:w-auto"
              disabled={!data?.enabled || !!unchanged || !!dateError || !!error || (!!flagged.length && (!ack || !note.trim()))} onClick={() => publish()}>
              {busy ? "Publishing…" : unchanged ? "Already saved" : scheduling ? (editing ? "Save schedule" : "Schedule pricing") : "Apply now"}
            </button>
          </div>
        </div>
      </fieldset>
      <button type="button" className="text-sm underline" onClick={() => window.location.reload()}>Reload saved pricing and discard edits</button>
      {data?.versions.length === 0 && <p>No versions saved as of the last refresh. The ranges above are a draft.</p>}
      <h2 className="font-semibold">Version history</h2>
      {data?.versions.map(v => <article key={v.id} className="space-y-2 rounded-xl border p-4 text-sm">
        <b>{v.removal ? (v.removal.reason === "REMOVE" ? "Removed" : "Replaced") : v.id===active?.id ? (data?.enabled ? "Effective" : "Inactive") : Date.parse(v.effectiveAt)>now ? "Scheduled" : "Previous"} · {new Date(v.effectiveAt).toLocaleString()}</b>
        <p>{describe(v.bands)}</p>
        <p className="break-all text-xs">Version {v.id} · Admin {v.createdBy}</p>
        {v.removal && <p>Changed {new Date(v.removal.removedAt).toLocaleString()} by {v.removal.removedBy}</p>}
        {v.overrideNote && <p>Exception reason: {v.overrideNote}</p>}
      </article>)}
    </main>
  );
}
