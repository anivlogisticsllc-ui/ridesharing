// Read-only sandbox check. Amounts are in cents. No database connection.
const cases = [["cmxixrr070001ju08lmf2hdqh", "pi_3Um0m2HYRf6Xw2Dx10ITYnHB", 6024], ["cmx83tv81000p8hawc1nzra0x", "pi_3UlKrBHYRf6Xw2Dx1Hs4fsV8", 1381], ["cmxdoa1aq00018h2wfjykd06x", "pi_3Uk7jyHYRf6Xw2Dx1znjzU8j", 6551]];
async function main() {
  require("@next/env").loadEnvConfig(process.cwd(), true);
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key?.startsWith("sk_test_")) {
    console.error("Stopped. A Stripe sandbox secret key is required.");
    process.exitCode = 1;
    return;
  }
  const stripe = require("stripe")(key, {timeout: 10000, maxNetworkRetries: 1});
  for (const [rideId, id, expected] of cases) {
    try {
      const pi = await stripe.paymentIntents.retrieve(id, {expand:["latest_charge"]});
      if (pi.id !== id || pi.livemode !== false) throw Error();
      const charge = typeof pi.latest_charge === "object" ? pi.latest_charge : null;
      console.log(JSON.stringify({rideId, id, status:pi.status, currency:pi.currency,
        amountMatches:pi.amount === expected && pi.currency === "usd",
        amount:pi.amount, received:pi.amount_received, capturable:pi.amount_capturable,
        canceledAt:pi.canceled_at ? new Date(pi.canceled_at*1000).toISOString() : null,
        cancellationReason:pi.cancellation_reason, captured:charge?.captured ?? null,
        capturedCents:charge?.amount_captured ?? null, refundedCents:charge?.amount_refunded ?? null}));
    } catch (err) {
      console.error(JSON.stringify({rideId,id,error:err?.code || "Lookup failed"}));
      process.exitCode = 1;
    }
  }
}
main().catch(()=>{ console.error("Check local Stripe and Next.js dependencies."); process.exitCode=1; });
