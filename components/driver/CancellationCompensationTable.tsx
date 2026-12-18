import { cancellationEarningsCents, cancellationCompensationLabel, type CancellationCompensationRow } from "@/lib/payouts/cancellationCompensation";

const money = (c: number | null) => c == null ? "Not established" : `$${(c / 100).toFixed(2)}`;
export default function CancellationCompensationTable({ rows, scope }: { rows: CancellationCompensationRow[]; scope: string }) {
  const calculated = rows.filter(r => r.state === "CALCULATED");
  const sum = cancellationEarningsCents(rows);
  return <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
    <h2 className="text-sm font-semibold text-slate-900">Cancellation earnings</h2>
    <p className="text-xs text-slate-600">{scope}. $3 fee less actual card processing cost, no platform fee. Confirmed amounts are included in total earnings and paid through the normal weekly payout.</p>
    <div className="text-sm font-medium">Cancellation earnings: {money(sum)} ({calculated.length} cancellation(s))</div>
    {rows.length === 0 ? <p className="text-sm text-slate-500">No cancellation fee records in this view.</p> :
      <div className="overflow-auto"><table className="min-w-full text-sm"><thead className="bg-slate-50 text-slate-600"><tr>
        <th className="p-2 text-left">Cancelled</th><th className="p-2 text-left">Route</th><th className="p-2 text-left">Original method</th><th className="p-2 text-right">Fee</th><th className="p-2 text-right">Processing</th><th className="p-2 text-right">Earnings</th><th className="p-2 text-left">Status</th>
      </tr></thead><tbody>{rows.map(r => <tr key={r.rideId} className="border-t border-slate-100">
        <td className="p-2">{new Date(r.cancelledAt).toLocaleString()}</td><td className="p-2">{r.originCity} to {r.destinationCity}</td><td className="p-2">{r.originalPaymentType}</td><td className="p-2 text-right">{money(r.feeAmountCents)}</td><td className="p-2 text-right">{money(r.processorFeeCents)}</td><td className="p-2 text-right">{money(r.netAmountCents)}</td><td className="p-2">{cancellationCompensationLabel(r.state)}{r.payoutState && <div className="text-xs text-slate-500">{r.payoutState === "PAID" ? "Transfer recorded" : r.payoutState === "RESERVED" ? "Reserved for payout" : r.payoutState === "REVIEW_REQUIRED" ? "Payout review required" : "Not yet allocated"}{r.payoutWeekKey ? ` / ${r.payoutWeekKey}` : ""}</div>}</td>
      </tr>)}</tbody></table></div>}
  </section>;
}
