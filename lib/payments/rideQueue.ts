import { createHmac } from "node:crypto";
import { hostedSandbox, tipWindowMs, usesShortWindow } from "./rideTimeout";

export function signature(id: string, due: number) {
  const key = process.env.HDRIVEN_QUEUE_SECRET;
  if (!key || key.length < 32) throw Error("Missing queue key");
  return createHmac("sha256", key).update(JSON.stringify([id,due])).digest("hex");
}

export async function schedulePayment(id: string, completed: Date) {
  if (!hostedSandbox() || !usesShortWindow(completed)) return;
  const due = completed.getTime() + tipWindowMs;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { send } = await import("@vercel/queue");
      await send("ride-finalize", {id, due, tag:signature(id,due)}, {
        delaySeconds: Math.max(0, Math.ceil((due-Date.now())/1000)),
        idempotencyKey: "ride-finalize-" + id,
      });
      return;
    } catch {
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 250 * (attempt+1)));
    }
  }
  // The completed payment's original deadline remains in the database.
  console.error("RIDE_QUEUE_PUBLISH_UNCONFIRMED", id);
}
