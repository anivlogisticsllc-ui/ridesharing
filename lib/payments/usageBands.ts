// Lower bounds in cents. Each upper bound is the next lower bound, exclusive.
export type Band = { from: number; fee: number };
export const proposedBands: Band[] = [
  { from: 0, fee: 0 }, { from: 500, fee: 50 }, { from: 1000, fee: 100 },
  { from: 2000, fee: 200 }, { from: 3500, fee: 300 },
];

export function parseBands(raw: unknown): Band[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 100) throw Error("Use 1 to 100 ranges.");
  let last = -1;
  return raw.map((row, i) => {
    const { from, fee } = row ?? {};
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(fee) ||
        from > 2147483647 || fee < 0 || fee > from)
      throw Error("Use whole cents. A fee cannot exceed its minimum fare.");
    if ((!i && from !== 0) || from <= last) throw Error("Start at zero and use strictly increasing minimum fares.");
    last = from;
    return { from, fee };
  });
}

export function feeFor(bands: Band[], cents: number) {
  if (!Number.isSafeInteger(cents) || cents < 0 || !bands.length) throw Error("Invalid fare or schedule.");
  let fee = bands[0].fee;
  for (const band of bands) {
    if (cents < band.from) break;
    fee = band.fee;
  }
  return fee;
}

export function warnings(bands: Band[]) {
  return bands.filter(b => b.fee * 10 > b.from);
}

export function overrideReason(bands: Band[], acknowledged: unknown, note: unknown) {
  if (!warnings(bands).length) return null;
  if (acknowledged !== true || typeof note !== "string" || !note.trim() || note.length > 1000)
    throw Error("Acknowledge the 10% warning and document the exception.");
  return note.trim();
}
