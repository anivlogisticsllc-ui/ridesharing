import { config } from "dotenv";
config({ path:[".env.development.local",".env.local",".env.development",".env"], quiet:true });
async function main() {
  const mode = process.argv[2] ?? "--preview";
  if (!["--preview","--watch"].includes(mode) || process.argv.length > 3)
    throw Error("Use --preview or --watch");
  const { timeoutCutoff } = await import("../lib/payments/rideTimeout");
  const cutoff = timeoutCutoff();
  if (!cutoff || cutoff.getTime() > Date.now())
    throw Error("Set a valid HDRIVEN_FINALIZE_TEST_FROM UTC cutoff and use a local Stripe test key.");
  const { runRideTimeouts } = await import("../lib/payments/runRideTimeouts");
  const { prisma } = await import("../lib/prisma");
  let stop = false;
  process.once("SIGINT", () => { stop = true; });
  console.log(mode, "Sandbox only. Completion cutoff", cutoff.toISOString());
  try {
    do {
      try {
        const count = await runRideTimeouts(mode === "--watch");
        if (mode === "--preview") console.log("Due candidates:", count);
      } catch {
        if (mode === "--preview") throw Error("Preview failed. Check the database and environment.");
        console.error("Sweep failed. Retrying in 15 seconds.");
      }
      if (mode !== "--watch" || stop) break;
      await new Promise(resolve => setTimeout(resolve, 15000));
    } while (!stop);
  } finally { await prisma.$disconnect(); }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
