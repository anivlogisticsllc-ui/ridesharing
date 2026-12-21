import { handleCallback } from "@vercel/queue";
import { hostedSandbox, timeoutCutoff } from "@/lib/payments/rideTimeout";
import { signature } from "@/lib/payments/rideQueue";
import { processOne } from "@/lib/payments/runRideTimeouts";

export const runtime = "nodejs";
export const POST = handleCallback(async (message: unknown, metadata) => {
  const cutoff = timeoutCutoff();
  if (!hostedSandbox() || !cutoff) throw Error("Hosted sandbox disabled");
  if (!message || typeof message !== "object") return;
  const {id,due,tag} = message as Record<string,unknown>;
  if (typeof id !== "string" || typeof due !== "number" || !Number.isSafeInteger(due) ||
      tag !== signature(id,due)) return;
  if (Date.now() < due) throw Error("Before payment deadline");
  const result = await processOne(id, cutoff, true);
  console.info("RIDE_QUEUE_RESULT", id, result);
  if (result === "PROCESSING" || result === "REVIEW_REQUIRED") {
    if (metadata.deliveryCount < 6) throw Error("Payment confirmation pending");
    console.error("RIDE_QUEUE_REVIEW", id);
  }
});
