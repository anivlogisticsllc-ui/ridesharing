BEGIN;
ALTER TABLE "Ride"
  ADD COLUMN "usagePolicy" TEXT,
  ADD COLUMN "usageFareCents" INTEGER,
  ADD COLUMN "usageFeeCents" INTEGER,
  ADD CONSTRAINT "Ride_usage_snapshot" CHECK (
    num_nonnulls("usagePolicy","usageFareCents","usageFeeCents") = 0 OR
    (num_nonnulls("usagePolicy","usageFareCents","usageFeeCents") = 3 AND
     "usageFareCents" >= 0 AND "usageFeeCents" BETWEEN 0 AND "usageFareCents")
  );
ALTER TABLE "RidePayment"
  ADD COLUMN "cardFeeState" TEXT,
  ADD COLUMN "cardFeeCents" INTEGER,
  ADD COLUMN "cardBalanceTxnId" TEXT,
  ADD COLUMN "cardFeeVerifiedAt" TIMESTAMP(3),
  ADD CONSTRAINT "RidePayment_card_fee_evidence" CHECK (
    (COALESCE("cardFeeState",'PENDING') IN ('PENDING','REVIEW') AND
      num_nonnulls("cardFeeCents","cardBalanceTxnId","cardFeeVerifiedAt") = 0)
    OR ("cardFeeState" IS NOT NULL AND "cardFeeState" = 'VERIFIED' AND
      num_nonnulls("cardFeeCents","cardBalanceTxnId","cardFeeVerifiedAt") = 3 AND
      "cardFeeCents" >= 0 AND "stripeChargeId" IS NOT NULL)
  );
CREATE UNIQUE INDEX "RidePayment_cardBalanceTxnId_key" ON "RidePayment"("cardBalanceTxnId");
CREATE FUNCTION hdriven_protect_usage_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."usagePolicy" IS NOT NULL AND
    ROW(OLD."usagePolicy", OLD."usageFareCents", OLD."usageFeeCents") IS DISTINCT FROM
    ROW(NEW."usagePolicy", NEW."usageFareCents", NEW."usageFeeCents") THEN
    RAISE EXCEPTION 'Ride usage pricing has already been recorded';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_usage_snapshot BEFORE UPDATE OF "usagePolicy","usageFareCents","usageFeeCents"
ON "Ride" FOR EACH ROW EXECUTE FUNCTION hdriven_protect_usage_snapshot();
COMMIT;
