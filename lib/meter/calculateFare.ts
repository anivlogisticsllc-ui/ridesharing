
export type MeterRates = {
  baseFareCents: number;
  perMinuteCents: number;
  perMileCents: number;
};

export type MeterCalculationInput = {
  startedAt: Date | string;
  asOf?: Date | string;
  distanceMiles: number;
  rates: MeterRates;
};

export type MeterCalculationResult = {
  elapsedSeconds: number;
  distanceMiles: number;
  fareCents: number;
};

export const DEFAULT_METER_RATES: MeterRates = {
  baseFareCents: 300,
  perMinuteCents: 20,
  perMileCents: 180,
};

export function calculateFare(
  input: MeterCalculationInput
): MeterCalculationResult {
  const start = new Date(input.startedAt).getTime();
  const now = input.asOf
    ? new Date(input.asOf).getTime()
    : Date.now();

  if (!Number.isFinite(start) || !Number.isFinite(now)) {
    throw new Error("Invalid meter timestamp.");
  }

  if (
    !Number.isFinite(input.distanceMiles) ||
    input.distanceMiles < 0
  ) {
    throw new Error("Invalid meter distance.");
  }

  const { baseFareCents, perMinuteCents, perMileCents } =
    input.rates;

  if (
    ![baseFareCents, perMinuteCents, perMileCents].every(
      (value) => Number.isSafeInteger(value) && value >= 0
    )
  ) {
    throw new Error("Invalid meter rates.");
  }

  const elapsedMilliseconds = Math.max(0, now - start);
  const elapsedSeconds = Math.floor(
    elapsedMilliseconds / 1000
  );

  // Charge for elapsed time, including stationary periods.
  const timeFareCents =
    (elapsedMilliseconds / 60000) * perMinuteCents;

  // Charge only for actual accumulated distance.
  const distanceFareCents =
    input.distanceMiles * perMileCents;

  const fareCents = Math.round(
    baseFareCents + timeFareCents + distanceFareCents
  );

  if (!Number.isSafeInteger(fareCents)) {
    throw new Error("Calculated fare exceeds supported range.");
  }

  return {
    elapsedSeconds,
    distanceMiles: input.distanceMiles,
    fareCents,
  };
}

// Quotes use standard rates even in sandbox mode. Only recorded movement bills the trip.
export function bookingEstimateCents(miles:number, seconds:number) {
  return calculateFare({distanceMiles:miles,startedAt:new Date(0),
    asOf:new Date(seconds*1000),rates:DEFAULT_METER_RATES}).fareCents;
}
