"use client";

import { canFile, filingWindow } from "@/lib/disputeWindow";
import Link from "next/link";
import { useEffect, useState } from "react";

type DisputeListItem = {
  bookingId: string;
  rideId: string | null;
  routeLabel: string;
  amountCents: number | null;
  currency: string | null;
  driverName: string | null;
  driverReportedReason: string | null;
  fallbackCardChargedAt: string | null;
  riderDisputedAt: string | null;
  disputeStatus: string | null;
};

type DisputesListResponse =
  | {
      ok: true;
      disputes: DisputeListItem[];
    }
  | {
      ok: false;
      error: string;
    };

function money(cents: number | null | undefined, currency?: string | null) {
  const amount = (typeof cents === "number" ? cents : 0) / 100;
  const c = (currency || "USD").toUpperCase();

  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: c,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${c}`;
  }
}

function reasonLabel(v: string | null | undefined) {
  if (v === "RIDER_REFUSED_CASH") return "Driver reported rider refused cash";
  if (v === "RIDER_NO_CASH") return "Driver reported rider had no cash";
  if (v === "OTHER") return "Other";
  return "Not specified";
}

function statusLabel(v: string | null | undefined) {
  if(v==="AVAILABLE")return "Ready to dispute";
  if(v==="EXPIRED")return "Filing expired · No dispute filed";
  if(v==="RESOLVED_RIDER")return "Resolved in rider’s favor";
  if(v==="RESOLVED_DRIVER")return "Resolved in driver’s favor";
  if(v==="CLOSED")return "Closed";
  if (!v) return "Charge recorded";
  if (v === "OPEN") return "Open";
  if (v === "UNDER_REVIEW") return "Under review";
  if (v === "RESOLVED_APPROVED") return "Resolved in rider's favor";
  if (v === "RESOLVED_DENIED") return "Resolved in driver's favor";
  return v;
}

export default function RiderDisputesListPageClient() {
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<DisputeListItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        setLoading(true);
        setError(null);

        const res = await fetch("/api/rider/disputes", {
          cache: "no-store",
        });

        const json = (await res.json().catch(() => null)) as DisputesListResponse | null;

        if (!res.ok || !json) {
          throw new Error("Failed to load disputes.");
        }

        if (json.ok === false) {
          throw new Error(json.error || "Failed to load disputes.");
        }

        if (!cancelled) {
          setItems(json.disputes);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load disputes.");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void load();
    function refreshVisible(){ if(document.visibilityState==="visible")void load(); }
    window.addEventListener("focus",refreshVisible);
    return () => {
      window.removeEventListener("focus",refreshVisible);
      cancelled = true;
    };
  }, []);

  const [filter,setFilter]=useState("All");
  const [search,setSearch]=useState("");
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),10000);return ()=>clearInterval(t);},[]);
  const rows=items.map(i=>({...i,disputeStatus:i.disputeStatus||(canFile(i.fallbackCardChargedAt,now)?"AVAILABLE":"EXPIRED")}));
  function group(status:string|null){
    if(status==="AVAILABLE")return "Ready to dispute";
    if(status==="EXPIRED")return "Expired";
    if(status==="OPEN")return "Open";
    if(status==="UNDER_REVIEW")return "Under review";
    if(status==="CLOSED")return "Closed";
    return "Resolved";
  }
  const visible=rows.filter(i=>(filter==="All"||group(i.disputeStatus)===filter)
    && i.routeLabel.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b)=>Number(b.disputeStatus==="AVAILABLE")-Number(a.disputeStatus==="AVAILABLE")||
      Number(a.disputeStatus==="EXPIRED")-Number(b.disputeStatus==="EXPIRED"));
  return (
    <main className="min-h-[calc(100vh-4rem)] bg-slate-50">
      <div className="mx-auto max-w-4xl space-y-6 px-4 py-10">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900">Your disputes</h1>
            <p className="mt-1 text-sm text-slate-600">
              Review fallback card charge cases and open any case for details.
            </p>
          </div>

          <Link
            href="/rider/portal"
            className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Back
          </Link>
        </div>

        <div className="flex flex-wrap gap-2">
          <input className="w-full rounded-xl border bg-white px-3 py-2" aria-label="Search route" placeholder="Search pickup or destination" value={search} onChange={e=>setSearch(e.target.value)}/>
          {["All","Ready to dispute","Expired","Open","Under review","Resolved","Closed"].map(f=>
            <button key={f} aria-pressed={filter===f} onClick={()=>setFilter(f)}
              className={"rounded-full border px-3 py-2 text-sm "+(filter===f?"bg-indigo-700 text-white":"bg-white")}>{f}</button>)}
        </div>
        {loading ? (
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="text-sm text-slate-500">Loading dispute cases…</p>
          </section>
        ) : error ? (
          <section className="rounded-2xl border border-rose-200 bg-rose-50 p-5 shadow-sm">
            <p className="text-sm font-medium text-rose-700">Could not load disputes</p>
            <p className="mt-1 text-sm text-rose-700">{error}</p>
          </section>
        ) : items.length>0 && !visible.length ? <p>No matching cases.</p> : items.length === 0 ? (
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="text-sm font-semibold text-slate-900">No disputes yet</h2>
            <p className="mt-2 text-sm text-slate-600">
              When a fallback cash charge happens, you will be able to review that case here.
            </p>
          </section>
        ) : (
          <div className="space-y-4">
            {visible.map((item) => (
              <Link
                key={item.bookingId}
                href={`/rider/disputes/${encodeURIComponent(item.bookingId)}`}
                className={"block rounded-2xl border p-5 shadow-sm transition hover:shadow " +
                  (["AVAILABLE","OPEN","UNDER_REVIEW"].includes(item.disputeStatus ?? "")
                    ? "border-yellow-400 bg-amber-50 hover:border-amber-500"
                    : "border-slate-200 bg-white hover:border-slate-300")}
              >
                <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900">
                      {item.routeLabel}
                    </div>

                    <div className="mt-2 space-y-1 text-sm text-slate-600">
                      <p>
                        <span className="font-medium text-slate-700">Driver:</span>{" "}
                        {item.driverName || "Unknown"}
                      </p>
                      <p>
                        <span className="font-medium text-slate-700">Reported reason:</span>{" "}
                        {reasonLabel(item.driverReportedReason)}
                      </p>
                      <p>
                        <span className="font-medium text-slate-700">Fallback charged:</span>{" "}
                        {item.fallbackCardChargedAt
                          ? new Date(item.fallbackCardChargedAt).toLocaleString()
                          : "Unknown"}
                      </p>
                      <p>
                        <span className="font-medium text-slate-700">Status:</span>{" "}
                        {statusLabel(item.disputeStatus)}
                      </p>
                    </div>
                  </div>

                  <div className="shrink-0 text-left md:text-right">
                    <div className="text-sm font-semibold text-slate-900">
                      {money(item.amountCents, item.currency)}
                    </div>
                    <div className="mt-2 text-xs text-slate-500">
                      {item.disputeStatus==="AVAILABLE" ? "File by "+new Date(Date.parse(item.fallbackCardChargedAt!)+filingWindow).toLocaleString() : "View details"}
                    </div>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
