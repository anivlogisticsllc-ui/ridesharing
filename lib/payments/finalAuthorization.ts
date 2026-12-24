import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import { timeoutCutoff } from "./rideTimeout";

export function replacementEnabled(at: Date | null) {
  const from = timeoutCutoff();
  return !!at && !!from && at >= from && at.getTime() <= Date.now() &&
    process.env.HDRIVEN_REPLACEMENT_SANDBOX === "true" &&
    process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_") === true;
}

function ensure(ok: unknown): asserts ok {
  if (!ok) throw Error("Authorization requires review");
}

type Request = {
  id: string; original: string; rideId: string; riderId: string;
  fare: number; tip: number; held: number;
};

// A draft has no hold. Persist exactly one winner before confirming any draft.
// Replays always retrieve that winner, even after Stripe forgets its request key.
export async function replaceFinalAuthorization(q: Request, mode: "normal" | "inspectLocal" | "repairLocal" = "normal"): Promise<string> {
  const { id, rideId, riderId, original, fare, tip, held } = q;
  const total = fare + tip;
  ensure(Number.isSafeInteger(total) && fare > 0 && tip >= 0 && held > 0 && total > held);
  const p = await prisma.ridePayment.findUnique({
    where: { id }, include: {
      rider: {select:{stripeCustomerId:true}},
      ride: {include:{meter:true, bookings:{where:{riderId,status:"COMPLETED"}}}},
      disputes:true, refunds:true, cancellationFee:true, recoverySource:true,
    },
  });
  const local = mode !== "normal";
  // A manual sandbox replay can use four agreeing fare records only when
  // every pricing field is absent. Never reinterpret partial or conflicting data.
  const legacy = {usagePolicy:null,usageFareCents:null,usageFeeCents:null,
    deductCardFee:false,totalPriceCents:fare};
  if (local) {
    ensure(!process.env.VERCEL && process.env.NODE_ENV !== "production" &&
      p && p.ride.usagePolicy === null && p.ride.usageFareCents === null &&
      p.ride.usageFeeCents === null && p.ride.deductCardFee === false &&
      p.ride.totalPriceCents === fare && tip > 0);
  }
  ensure(p && p.rideId === rideId && p.riderId === riderId &&
    replacementEnabled(p.ride.tripCompletedAt) && p.ride.status === "COMPLETED" &&
    p.ride.driverId && p.ride.meter?.stoppedAt && p.ride.meter.fareCents === fare &&
    (local || p.ride.usageFareCents === fare) && p.ride.bookings.length === 1 &&
    p.status === "AUTHORIZED" && p.provider === "STRIPE" && p.paymentType === "CARD" &&
    p.amountCents === held && p.currency.toLowerCase() === "usd" &&
    p.stripePaymentIntentId === original && p.finalAmountCents === fare &&
    (p.tipAmountCents ?? 0) === tip && !p.capturedAt && !p.tipChargedAt && !p.stripeTipChargeId &&
    !p.failedAt && !p.canceledAt && !p.cancellationFee && !p.recoverySource &&
    !p.refunds.length && !p.disputes.length);
  const booking = p.ride.bookings[0];
  ensure(booking && booking.paymentType === "CARD" && booking.originalPaymentType !== "CASH" &&
    !booking.cashNotPaidAt && !booking.fallbackCardChargedAt && booking.finalAmountCents === fare &&
    (!booking.stripePaymentIntentId || booking.stripePaymentIntentId === original));
  ensure(tip ? p.tipStatus === "PENDING" && p.tipSelectedAt && p.tipPercent &&
    [10,15,20].includes(p.tipPercent) && Math.round(fare*p.tipPercent/100) === tip :
    p.tipStatus === "SKIPPED" && !p.tipPercent && !p.tipSelectedAt);
  const customer = p.rider.stripeCustomerId;
  ensure(customer && (!p.stripeCustomerId || p.stripeCustomerId === customer));
  const where = {
    id, rideId, riderId, updatedAt:p.updatedAt, status:p.status, stripePaymentIntentId:original,
    capturedAt:null, canceledAt:null, failedAt:null, refunds:{none:{}}, disputes:{none:{}},
    cancellationFee:null, recoverySource:null, finalAmountCents:fare, tipStatus:p.tipStatus,
    tipAmountCents:p.tipAmountCents, ride:{is:{status:"COMPLETED" as const,
      ...(local ? legacy : {usageFareCents:fare}), driverId:p.ride.driverId, meter:{is:{fareCents:fare,stoppedAt:{not:null}}}}},
  };
  async function unchanged() {
    ensure(await prisma.ridePayment.count({where}) === 1 &&
      await prisma.ridePayment.count({where:{rideId}}) === 1 &&
      !await prisma.fareRecovery.findUnique({where:{rideId}}) &&
      !await prisma.rideCancellationFee.count({where:{rideId}}));
  }
  await unchanged();
  const opts = {timeout:8000, maxNetworkRetries:0};
  const key = (step:string) => ({...opts,idempotencyKey:"final_swap_"+id+"_"+step});
  const read = (intent:string) => stripe.paymentIntents.retrieve(intent,{expand:["latest_charge"]},opts);
  const old = await read(original);
  const method = old.payment_method;
  const ch = old.latest_charge;
  ensure(!old.livemode && old.id === original && old.customer === customer &&
    typeof method === "string" && old.currency === "usd" && old.capture_method === "manual" &&
    old.amount === held && old.amount_received === 0 && !old.transfer_data && !old.on_behalf_of &&
    !old.application_fee_amount && old.metadata.kind === "ride_authorization" &&
    old.metadata.bookingId === booking.id && old.metadata.rideId === rideId &&
    old.metadata.riderId === riderId && (!old.metadata.driverId || old.metadata.driverId === p.ride.driverId) &&
    ch && typeof ch !== "string" && !ch.livemode && ch.payment_intent === original &&
    !ch.disputed && !ch.captured && ch.amount_captured === 0 &&
    (!p.stripeChargeId || p.stripeChargeId === ch.id));
  let swap = await prisma.finalAuthorization.findUnique({where:{paymentId:id}});
  const active = old.status === "requires_capture" && old.amount_capturable === held &&
    !ch.refunded && !ch.amount_refunded;
  ensure(active || (old.status === "canceled" && old.amount_capturable === 0 &&
    old.cancellation_reason === "abandoned" && swap?.releaseStartedAt));
  if (!swap) {
    const pm = await stripe.paymentMethods.retrieve(method,{},opts);
    ensure(!pm.livemode && pm.customer === customer && (pm.type === "card" || pm.type === "link"));
    if (mode === "inspectLocal") return "READY";
    const draft = await stripe.paymentIntents.create({
      amount:total, currency:"usd", customer, payment_method:method, payment_method_types:[pm.type],
      capture_method:"manual", confirm:false, metadata:{
        kind:"ride_authorization",rideId,riderId,bookingId:booking.id,driverId:p.ride.driverId,
        replaces:original, paymentId:id, fareCents:String(fare), tipCents:String(tip),
        authorizedCents:String(total),
      },
    },key("draft"));
    ensure(!draft.livemode && draft.status === "requires_confirmation");
    swap = await prisma.finalAuthorization.upsert({where:{paymentId:id},update:{},
      create:{paymentId:id,rideId,originalId:original,replacementId:draft.id,
        originalCents:held,fareCents:fare,tipCents:tip}});
  }
  ensure(swap.originalId === original && swap.rideId === rideId && swap.fareCents === fare &&
    swap.tipCents === tip && swap.originalCents === held && !swap.linkedAt);
  if (mode === "inspectLocal") return "EXISTING_ATTEMPT";
  const next = swap.replacementId;
  async function verify() {
    const r = await read(next);
    ensure(!r.livemode && r.id === next && r.customer === customer && r.payment_method === method &&
      r.capture_method === "manual" && r.amount === total && r.amount_received === 0 &&
      r.currency === "usd" && !r.transfer_data && !r.on_behalf_of && !r.application_fee_amount &&
      r.metadata.replaces === original && r.metadata.paymentId === id && r.metadata.rideId === rideId &&
      r.metadata.bookingId === booking.id && r.metadata.riderId === riderId);
    return r;
  }
  const draft = await verify();
  if (draft.status === "requires_confirmation") {
    ensure(active && !swap.releaseStartedAt);
    await unchanged();
    await stripe.paymentIntents.confirm(next,{off_session:true},key("confirm"));
  }
  async function authorized() {
    const r = await verify();
    const charge = r.latest_charge;
    ensure(r.status === "requires_capture" && r.amount_capturable === total &&
      charge && typeof charge !== "string" && !charge.livemode && charge.payment_intent === next &&
      !charge.captured && !charge.amount_captured && !charge.disputed && !charge.amount_refunded);
    return r;
  }
  await authorized();
  await unchanged();
  if (active) {
    await prisma.finalAuthorization.updateMany({where:{paymentId:id,releaseStartedAt:null},
      data:{releaseStartedAt:new Date()}});
    await stripe.paymentIntents.cancel(original,{cancellation_reason:"abandoned"},key("release"));
  }
  const released = await read(original);
  ensure(released.status === "canceled" && released.cancellation_reason === "abandoned" &&
    !released.amount_received && !released.amount_capturable);
  const ready = await authorized();
  await prisma.$transaction(async tx => {
    const changed = await tx.ridePayment.updateMany({where,data:{stripePaymentIntentId:next,
      amountCents:total, stripeChargeId:null, authorizedAt:new Date(ready.created*1000)}});
    ensure(changed.count === 1);
    const linked = await tx.booking.updateMany({where:{id:booking.id,rideId,riderId,status:"COMPLETED",
      paymentType:"CARD",finalAmountCents:fare,stripePaymentIntentId:booking.stripePaymentIntentId},
      data:{stripePaymentIntentId:next,stripePaymentIntentStatus:"requires_capture"}});
    ensure(linked.count === 1);
    await tx.finalAuthorization.update({where:{paymentId:id},data:{linkedAt:new Date()}});
  });
  return next;
}
