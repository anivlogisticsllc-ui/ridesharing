import { cancellationCompensationLabel, type CancellationCompensationRow } from "@/lib/payouts/cancellationCompensation";
import { cancellationPayoutLabel } from "@/lib/payouts/driverEarningsHistory";

const money = (c: number | null) => c == null ? "Not established" : `$${(c / 100).toFixed(2)}`;
export default function CancellationEarningsRow({ fee, layout }: { fee: CancellationCompensationRow; layout: "billing" | "payments" }) {
  const confirmed = fee.state === "CALCULATED";
  const payoutLabel = cancellationPayoutLabel(fee);
  return <tr className="border-t border-rose-100 bg-rose-50/40">
    <td className="px-4 py-2 text-slate-700">{new Date(fee.cancelledAt).toLocaleString()}<div className="text-xs text-slate-500">Cancellation date</div></td>
    <td className="px-4 py-2 text-slate-700">{fee.originCity} to {fee.destinationCity}<div className="text-xs text-slate-500">Original ride: {fee.originalPaymentType}</div></td>
    <td className="px-4 py-2"><span className="rounded-full bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700 ring-1 ring-rose-200">CANCELLED</span></td>
    {layout === "billing" && <td className="px-4 py-2">CARD</td>}
    <td className="px-4 py-2 text-slate-700">Cancellation earnings{layout === "billing" && <div className="text-xs text-slate-500">{payoutLabel}</div>}</td>
    {layout === "payments" && <><td className="px-4 py-2 text-xs text-slate-700">{payoutLabel}</td><td className="px-4 py-2 text-xs text-slate-600">{cancellationCompensationLabel(fee.state)}</td></>}
    {layout === "payments" && <td className="px-4 py-2 text-right text-slate-500">—</td>}
    <td className="px-4 py-2 text-right">{confirmed ? money(fee.feeAmountCents) : "-"}{!confirmed && <div className="text-xs text-slate-500">Fee: {money(fee.feeAmountCents)}</div>}</td>
    {layout === "payments" && <td className="px-4 py-2 text-right">{confirmed ? money(0) : "—"}</td>}
    <td className="px-4 py-2 text-right">{confirmed ? money(fee.processorFeeCents) : "-"}{confirmed && layout === "billing" && <div className="text-xs text-slate-500">Processing only</div>}</td>
    <td className="px-4 py-2 text-right font-medium">{confirmed || fee.state === "WAIVED" ? money(fee.netAmountCents) : "Pending"}</td>
    {layout === "billing" && <td className="px-4 py-2 text-right text-xs text-slate-600">{cancellationCompensationLabel(fee.state)}</td>}
  </tr>;
}
