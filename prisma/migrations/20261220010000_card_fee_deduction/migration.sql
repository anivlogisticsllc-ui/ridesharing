BEGIN;
ALTER TABLE "Ride" ADD COLUMN "deductCardFee" BOOLEAN NOT NULL DEFAULT false;
CREATE FUNCTION hdriven_protect_card_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."deductCardFee" IS DISTINCT FROM OLD."deductCardFee" AND
    (OLD."status" = 'COMPLETED' OR OLD."tripCompletedAt" IS NOT NULL OR OLD."usagePolicy" IS NOT NULL
     OR OLD."deductCardFee" OR NEW."status" <> 'COMPLETED' OR NEW."tripCompletedAt" IS NULL
     OR NEW."usagePolicy" IS NULL) THEN
    RAISE EXCEPTION 'Card processing policy can only be set at ride completion';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_card_policy BEFORE UPDATE OF "deductCardFee"
ON "Ride" FOR EACH ROW EXECUTE FUNCTION hdriven_protect_card_policy();
COMMIT;
