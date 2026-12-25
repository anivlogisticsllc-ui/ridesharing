import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { notFound } from "next/navigation";
import { RideCancellationFeeStatus, type Prisma } from "@prisma/client";
import { isCancellationFeeResolved } from "@/lib/payments/outstandingCancellationFees";
import { reviewDay } from "@/lib/payments/fareReviewDates";

export const dynamic="force-dynamic";
type Params=Record<string,string|string[]|undefined>;
const text=(v:Params[string])=>typeof v==="string"?v.trim().slice(0,120):"";
const when=(d:Date)=>d.toLocaleString("en-US",{timeZone:"America/Los_Angeles",timeZoneName:"short"});
const primary="inline-flex cursor-pointer rounded-full bg-indigo-700 px-5 py-3 text-sm font-semibold text-white shadow hover:bg-indigo-800 focus-visible:outline-2";
const input="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2";
function since(days:number) {
  const date=Date.parse(reviewDay(new Date())+"T00:00:00Z")-(days-1)*86400000;
  const early=new Date(date+7*3600000);
  return reviewDay(early)===new Date(date).toISOString().slice(0,10)?early:new Date(date+8*3600000);
}

export default async function CancellationFees({searchParams}:{searchParams:Promise<Params>}) {
  const session=await getServerSession(authOptions);
  const id=(session?.user as {id?:string}|undefined)?.id;
  if (!id || !await prisma.user.findFirst({where:{id,role:"ADMIN"},select:{id:true}})) notFound();
  const args=await searchParams;
  const n=Number(text(args.page));
  const page=Number.isInteger(n) && n>0 && n<1000000 ? n : 1;
  const q=text(args.q), method=text(args.method), history=text(args.history);
  const days=Number(text(args.days));
  const status=Object.values(RideCancellationFeeStatus).find(s=>s===text(args.status));
  const where:Prisma.RideCancellationFeeWhereInput={};
  if (status) where.status=status;
  if (method==="CASH" || method==="CARD") where.originalPaymentType=method;
  if ([7,30,90].includes(days)) where.cancelledAt={gte:since(days)};
  if (history==="recovered") where.recoveryAttempts={some:{status:"SUCCEEDED"}};
  if (history==="attempts") where.recoveryAttempts={some:{}};
  if (history==="direct") where.recoveryAttempts={none:{}};
  if (q) {
    const find={contains:q,mode:"insensitive" as const};
    where.OR=[{rideId:find},{stripePaymentIntentId:find},{ride:{originCity:find}},
      {ride:{destinationCity:find}},{recoveryAttempts:{some:{stripePaymentIntentId:find}}}];
  }
  const [total,recovered,fees]=await Promise.all([
    prisma.rideCancellationFee.count({where}),
    prisma.rideCancellationFee.count({where:{AND:[where,{recoveryAttempts:{some:{status:"SUCCEEDED"}}}]}}),
    prisma.rideCancellationFee.findMany({
      where,orderBy:[{cancelledAt:"desc"},{id:"desc"}],skip:(page-1)*50,take:50,
      select:{rideId:true,cancelledAt:true,status:true,feeAmountCents:true,currency:true,
        capturedAmountCents:true,refundedAmountCents:true,originalPaymentType:true,
        capturedAt:true,reconciledAt:true,stripeChargeId:true,processorFeeCents:true,
        ride:{select:{originCity:true,destinationCity:true}},
        recoveryAttempts:{orderBy:{createdAt:"desc"},select:{id:true,status:true,amountCents:true,
          currency:true,createdAt:true,updatedAt:true,stripePaymentIntentId:true}}
      }
    })
  ]);
  const link=(num:number)=>"?"+new URLSearchParams({q,method,history,status:status||"",days:String(days),page:String(num)});
  return <main className="mx-auto max-w-5xl space-y-4 px-4 py-10 text-slate-900">
    <a href="/admin#fees" className={primary}>← Back to Admin</a>
    <h1 className="text-3xl font-semibold">Cancellation fees</h1>
    <p className="text-sm">Review charges and recovery attempts. A successful initial charge does not count as a recovery.</p>
    <form key={link(1)} method="get" className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
      <label>Cancellation date (Pacific)<select className={input} name="days" defaultValue={String(days)}>
        <option value="0">All time</option>{[7,30,90].map(d=><option key={d} value={d}>Last {d} days</option>)}
      </select></label>
      <label>Status<select className={input} name="status" defaultValue={status||""}>
        <option value="">All statuses</option>{Object.values(RideCancellationFeeStatus).map(s=><option key={s} value={s}>{s.replaceAll("_"," ")}</option>)}
      </select></label>
      <label>Original method<select className={input} name="method" defaultValue={method}>
        <option value="">All methods</option><option>CARD</option><option>CASH</option>
      </select></label>
      <label>Recovery history<select className={input} name="history" defaultValue={history}>
        <option value="">All fees</option><option value="recovered">Recovered</option>
        <option value="attempts">Any recovery attempt</option><option value="direct">No recovery attempts</option>
      </select></label>
      <input aria-label="Search fees" name="q" defaultValue={q} placeholder="Route, ride ID or PaymentIntent" className={input+" sm:col-span-2"}/>
      <div className="flex items-center gap-4 sm:col-span-2"><button className={primary}>Apply filters</button>
        <a className="underline" href="/admin/cancellation-fees">Reset filters</a></div>
    </form>
    <p className="font-semibold">{total} matching fees · {recovered} with successful recovery</p>
    {!fees.length && <p>No fees match this page. Try resetting the filters.</p>}
    {fees.map(f=>{
      const money=(n:number,currency=f.currency)=>(n/100).toLocaleString("en-US",{style:"currency",currency});
      const closed=isCancellationFeeResolved(f);
      return <article key={f.rideId} className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 text-sm shadow-sm">
        <div className="flex flex-wrap items-center gap-3"><strong className="text-lg">{money(f.feeAmountCents)}</strong>
          <span className="rounded-full bg-slate-100 px-3 py-1">{f.status.replaceAll("_"," ")}</span>
          <span>{f.originalPaymentType}</span><span>{when(f.cancelledAt)}</span>
        </div>
        <p className="font-medium">{f.ride.originCity} → {f.ride.destinationCity}</p>
        <p>Captured {f.capturedAmountCents===null?"unconfirmed":money(f.capturedAmountCents)} · Refunded {money(f.refundedAmountCents)} · Processing {f.processorFeeCents===null?"unconfirmed":money(f.processorFeeCents)}</p>
        <p className={closed?"text-emerald-800":"text-amber-900"}>{closed?
          f.status==="WAIVED"?"Waived. No collection needed.":"Rider balance resolved. Do not collect again. Check driver allocation separately.":
          "Review the fee and Stripe evidence on the ride before taking action."}</p>
        <h2 className="font-semibold">Recovery history</h2>
        {!f.recoveryAttempts.length && <p>No recovery attempts recorded for this fee.</p>}
        {f.recoveryAttempts.map(a=><div className="break-all rounded-lg bg-slate-50 p-3" key={a.id}>
          <strong>{a.status} · {money(a.amountCents,a.currency)}</strong> · Started {when(a.createdAt)} · Updated {when(a.updatedAt)}
          <p>{a.stripePaymentIntentId || "No Stripe reference recorded"}</p>
        </div>)}
        <p className="break-all text-xs text-slate-600">Ride {f.rideId}</p>
        <a className={primary} href={"/admin/rides/"+f.rideId}>Review fee on ride →</a>
      </article>;
    })}
    <nav className="flex gap-4">{page>1 && <a className="underline" href={link(page-1)}>Previous</a>}
      <span>Page {page}</span>{page*50<total && <a className="underline" href={link(page+1)}>Next</a>}</nav>
  </main>;
}
