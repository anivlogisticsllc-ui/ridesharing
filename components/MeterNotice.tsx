"use client";
import { useSession } from "next-auth/react";
import { useEffect, useState } from "react";

export default function MeterNotice() {
  const {data} = useSession();
  const [message,setMessage] = useState("");
  useEffect(()=>{
    setMessage("");
    if (!data?.user) return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const res = await fetch("/api/meter-notice",{cache:"no-store",signal:controller.signal});
        if (!res.ok) return;
        const info = await res.json();
        if (!controller.signal.aborted) setMessage(info.running ?
          "Test ride in progress · $" + (info.running/100).toFixed(2) + "/min until this meter stops." :
          info.ms > 0 ? "Test Mode · $5/min for two designated test accounts only · " +
            Math.ceil(info.ms/60000) + " min left to start a test meter." : "");
      } catch { /* Retain the warning during temporary connection loss. */ }
    }
    void refresh();
    const timer = setInterval(refresh,15000);
    return ()=>{controller.abort();clearInterval(timer)};
  },[data?.user]);
  return message ? <aside role="status" className="bg-orange-100 p-3 text-center font-semibold text-orange-950">{message}</aside> : null;
}
