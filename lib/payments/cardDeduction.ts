// Always start from gross less usage, never from an already adjusted transaction.
export function cardDeduction(enabled: boolean, verified: boolean, fee: number | null, before: number) {
  if (!enabled) return { cents: 0, net: before, hold: false };
  if (!verified || fee == null || !Number.isSafeInteger(fee) || fee < 0 || fee > before)
    return { cents: 0, net: before, hold: true };
  return { cents: fee, net: before - fee, hold: false };
}
