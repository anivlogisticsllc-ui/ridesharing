"use client";
import { visiblePoll } from "@/components/visiblePoll";
import { useSession } from "next-auth/react";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

type Notice = {kind?:string; rate:number; standard:number; ms:number};
const price = (n:number) => "$"+(n/100).toFixed(2)+"/min";

function describe(info:Notice) {
  if (!info.kind) return "";
  const rate = price(info.rate);
  const time = Math.ceil(info.ms/60000)+" min left to start a test meter.";
  switch(info.kind) {
    case "test": return "Test ride in progress · "+rate+" until this meter stops.";
    case "standard": return "Standard ride in progress · "+rate+" until this meter stops.";
    case "regularPair": return "Standard pricing applies · "+rate+" · Both accounts must be designated for Test Mode.";
    case "eligible": return "Test ride eligible · "+rate+" if Test Mode is active at meter start · "+time;
    case "multiple": return "Accepted rides have different rates · "+rate+" for designated pairs, "+price(info.standard)+" otherwise · "+time;
    case "available": return "Test Mode · "+rate+" when both rider and driver are designated test accounts · "+time;
    default: return "";
  }
}

export default function MeterNotice() {
  const {data} = useSession();
  const path = usePathname();
  const [notice,setNotice] = useState<Notice|null>(null);
  useEffect(()=>{
    setNotice(null);
    if (!data?.user) return;
    const controller = new AbortController();
    let delay = 10000;
    let clock: number | undefined;
    async function refresh() {
      try {
        const res = await fetch("/api/meter-notice",{cache:"no-store",signal:controller.signal});
        if (!res.ok) throw Error();
        const info:Notice = await res.json();
        if (controller.signal.aborted) return;
        window.clearInterval(clock);
        delay = info.kind ? 10000 : 60000;
        setNotice(info);
        if (info.ms > 0) {
          const end = Date.now() + info.ms;
          clock = window.setInterval(() => {
            const ms = end - Date.now();
            if (ms <= 0) window.clearInterval(clock);
            if (!controller.signal.aborted) setNotice(ms > 0 ? { ...info, ms } : null);
          }, 1000);
        }
      } catch {
        window.clearInterval(clock);
        if (!controller.signal.aborted) setNotice(null);
      }
    }
    const stop = visiblePoll(refresh, () => delay);
    return () => { controller.abort(); stop(); window.clearInterval(clock); };
  },[data?.user,path]);
  if (!notice?.kind) return null;
  const standard = notice.kind==="standard" || notice.kind==="regularPair";
  const tone = standard ? "bg-emerald-100 text-emerald-950" : "bg-orange-100 text-orange-950";
  return <aside role="status" className={tone+" p-3 text-center font-semibold"}>{describe(notice)}</aside>;
}
