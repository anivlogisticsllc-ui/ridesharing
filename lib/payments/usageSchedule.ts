import { parseBands, overrideReason } from "./usageBands";

type Version = {
  id: string; previousKey: string; effectiveAt: Date; bands: unknown;
  removal: { reason: string } | null;
};

export class ScheduleError extends Error {}
export function revision(rows: Version[]) {
  return JSON.stringify(rows.map(v => v.id + (v.removal ? ":removed" : "")).sort());
}

export function planChange(rows: Version[], body: Record<string,unknown>, now: Date) {
  if (body.revision !== revision(rows)) throw new ScheduleError("Pricing changed. Reload before publishing.");
  const live = rows.filter(v => !v.removal);
  const future = live.filter(v => v.effectiveAt > now);
  const target = future.find(v => v.id === body.target);
  const action = body.action;
  if (action !== "APPLY" && action !== "EDIT" && action !== "REMOVE" && action !== "SCHEDULE")
    throw new ScheduleError("Unknown pricing action.");
  if ((action === "REMOVE" || action === "EDIT") && !target)
    throw new ScheduleError("That schedule has started or was removed. Reload the page.");
  if (action === "REMOVE") return { reason: action, remove: [target!.id], create: null };
  const effectiveAt = action === "APPLY" ? now : new Date(String(body.effectiveAt));
  if (!Number.isFinite(effectiveAt.getTime()) || (action !== "APPLY" && effectiveAt <= now))
    throw new ScheduleError("Choose a future start or use Apply now.");
  if (live.some(v => v.effectiveAt.getTime() === effectiveAt.getTime() &&
      !(action === "EDIT" && v.id === target?.id)))
    throw new ScheduleError("A schedule already starts at that time. Edit it instead.");
  const remove = action === "EDIT" ? [target!.id] : [];
  const used = new Set(rows.map(v => v.previousKey));
  const previousKey = rows.find(v => !used.has(v.id))?.id ?? "legacy";
  try {
    const bands = parseBands(body.bands);
    const overrideNote = overrideReason(bands, body.acknowledged, body.note);
    const prior = live.filter(v => !remove.includes(v.id) && v.effectiveAt < effectiveAt)
      .sort((a,b) => b.effectiveAt.getTime() - a.effectiveAt.getTime())[0];
    if (prior && !remove.length && JSON.stringify(parseBands(prior.bands)) === JSON.stringify(bands))
      throw Error("Those fees already apply at that time.");
    return { reason: action, remove, create: { previousKey, effectiveAt, bands, overrideNote } };
  } catch (e) { throw new ScheduleError(e instanceof Error ? e.message : "Invalid ranges."); }
}
