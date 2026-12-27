type Decision = {
  status: string;
  refundIssued: boolean;
  refundAmountCents: number | null;
};
type Charge = { finalAmountCents: number | null; currency: string | null };

export function paymentSummary(d: Decision, booking: Charge) {
  const currency = (booking.currency || "USD").toUpperCase();
  function format(cents: number) {
    return new Intl.NumberFormat("en-US", {
      style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(cents / 100);
  }
  const charge = booking.finalAmountCents;
  const cents = d.refundAmountCents;
  const refund = d.refundIssued && cents !== null && Number.isSafeInteger(cents) && cents > 0
    ? format(cents) : null;
  const label = charge === null ? "Refund" : cents === charge ? "Full refund" : "Partial refund";
  const lines = [
    ...(charge === null ? [] : [`Original backup card charge: ${format(charge)}`]),
    refund ? `${label} issued to rider: ${refund}` : d.refundIssued
      ? "Refund amount unavailable" : "No refund recorded for this dispute.",
  ];
  return {
    refund, lines,
    invalid: d.refundIssued && (!refund || (charge !== null && cents !== null && cents > charge)),
    snapshot: JSON.stringify([d.status, d.refundIssued, cents, charge, currency]),
  };
}

export function disputeDraft(kind: "RIDER" | "DRIVER" | "CUSTOM", name: string | null | undefined,
  route: string, decision: Decision, booking: Charge) {
  const { refund } = paymentSummary(decision, booking);
  const rider = kind === "RIDER";
  const outcome: Record<string, string> = {
    OPEN: "The dispute over the backup card charge is open.",
    UNDER_REVIEW: "We’re reviewing the dispute over the backup card charge.",
    RESOLVED_RIDER: "We resolved the dispute in the rider’s favor.",
    RESOLVED_DRIVER: "We resolved the dispute in the driver’s favor.",
    CLOSED: "We closed the dispute over the backup card charge.",
  };
  return {
    subject: refund
      ? rider ? `HDRIVEN | Your ${refund} refund` : `HDRIVEN | ${refund} refunded to the rider`
      : "HDRIVEN | Update on your ride dispute",
    body: [
      `Hello ${name?.trim() || "there"},`,
      outcome[decision.status] || `Dispute status: ${decision.status}`,
      ...(refund ? [rider
        ? "We issued the refund to your original payment method. Your bank may take a few days to show the credit."
        : "We issued the refund to the rider’s original payment method."] : []),
      `Trip: ${route}`,
      ...(kind === "CUSTOM" ? [] : ["You can view the case in Disputes in your HDRIVEN account."]),
      "HDRIVEN Support",
    ].join("\n\n"),
  };
}
