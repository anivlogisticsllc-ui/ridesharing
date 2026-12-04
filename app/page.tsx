// app/page.tsx
import DriverRideAutoRefresh from "@/components/driver/DriverRideAutoRefresh";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { RiderRequestFormHome } from "@/components/RiderRequestFormHome";
import { MembershipSelector } from "@/components/MembershipSelector";
import { BookRideButton } from "@/components/BookRideButton";

export const dynamic = "force-dynamic";

function computeDisplayedTotalCents(args: {
  rideTotalCents: number | null | undefined;
  paymentType?: string | null;
  cashDiscountBps?: number | null;
}) {
  const rideTotal = typeof args.rideTotalCents === "number" ? args.rideTotalCents : 0;
  const paymentType = (args.paymentType || "").toUpperCase();
  const bps = typeof args.cashDiscountBps === "number" ? args.cashDiscountBps : 0;

  if (paymentType === "CASH" && bps > 0) {
    const discounted = Math.round(rideTotal * (1 - bps / 10000));
    return Math.max(0, discounted);
  }

  return rideTotal;
}

export default async function Home() {
  const session = await getServerSession(authOptions);
  const role = (session?.user as any)?.role as "RIDER" | "DRIVER" | undefined;

  const rides = await prisma.ride.findMany({
    where: {
      status: "OPEN",
      driverId: null,
      bookings: { none: { status: "ACCEPTED" } },
    },
    orderBy: { departureTime: "asc" },
    take: 10,
    include: {
      driver: {
        select: {
          name: true,
          ratingAverage: true,
          ratingCount: true,
          isVerifiedDriver: true,
        },
      },
      bookings: {
        where: { status: "PENDING" },
        orderBy: { createdAt: "asc" },
        take: 1,
        select: {
          paymentType: true,
          cashDiscountBps: true,
        },
      },
    },
  });

  const showAvailableRidesSection = !session || role === "DRIVER";

  return (
    <main className="min-h-[calc(100vh-4rem)] bg-slate-50">
      <DriverRideAutoRefresh enabled={role === "DRIVER"} intervalMs={5000} />
      <div className="mx-auto max-w-6xl space-y-10 px-4 py-10">
        <section className="grid items-center gap-8 md:grid-cols-2">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-indigo-600">
              Community Ride Sharing
            </p>

            <h1 className="mt-2 text-3xl font-semibold text-slate-900 md:text-4xl">
              Share rides, save money,
              <br />
              travel together.
            </h1>

            <p className="mt-4 text-sm text-slate-600 md:text-base">
              Riders pay a simple, transparent price. Drivers earn extra cash on
              trips they&apos;re already taking. Membership keeps the platform
              safe and sustainable for everyone.
            </p>

            <div className="mt-4 rounded-2xl border border-emerald-100 bg-emerald-50/70 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
                Membership – first month free
              </p>

              <p className="mt-2 text-sm text-slate-800">
                Both <span className="font-semibold">driver</span> and{" "}
                <span className="font-semibold">rider</span> plans start with a{" "}
                <span className="font-semibold text-emerald-700">
                  30-day free membership
                </span>
                . No payment is required during setup.
              </p>

              <ul className="mt-2 list-inside list-disc space-y-1 text-xs text-slate-700">
                <li>Drivers can post routes and receive booking requests.</li>
                <li>Riders can browse routes and request seats.</li>
                <li>Decide after the trial whether to continue on a paid plan.</li>
              </ul>
            </div>

            {!session && <MembershipSelector />}

            <div className="mt-6 rounded-2xl border border-slate-100 bg-white/90 p-4 shadow-sm">
              <h2 className="mb-1 text-sm font-semibold text-slate-800">
                Pricing model
              </h2>

              <p className="text-sm text-slate-600">
                Riders pay a{" "}
                <span className="font-semibold text-slate-900">$3.00 booking fee</span>{" "}
                plus{" "}
                <span className="font-semibold text-slate-900">$2.00 per mile</span>{" "}
                for each trip.
              </p>

              <p className="mt-2 text-xs text-slate-500">
                Example: a 10 mile trip costs $3.00 + (10 × $2.00) = $23.00 total for the ride.
              </p>
            </div>
          </div>

          <div className="md:justify-self-end">
            <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-600 via-sky-500 to-emerald-400 p-[1px] shadow-lg">
              <div className="h-full rounded-[22px] bg-slate-950/95 p-5">
                <p className="mb-3 text-xs font-medium text-slate-300">Live example</p>

                <div className="space-y-3 text-xs text-slate-200">
                  <div className="flex items-center justify-between">
                    <span>San Francisco → San Jose</span>
                    <span className="font-semibold text-emerald-300">$105.00</span>
                  </div>

                  <p className="text-slate-400">
                    51 miles · Total ride price: $3.00 booking + $102.00 distance = $105.00.
                  </p>

                  <div className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
                    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-2">
                      <p className="text-slate-400">Booking</p>
                      <p className="font-semibold text-slate-50">$3.00</p>
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-2">
                      <p className="text-slate-400">Distance</p>
                      <p className="font-semibold text-slate-50">$102.00</p>
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-2">
                      <p className="text-slate-400">Total</p>
                      <p className="font-semibold text-emerald-300">$105.00</p>
                    </div>
                  </div>
                </div>

                <div className="mt-4 text-[11px] text-slate-500">
                  Drivers see their earnings after platform fees in their dashboard.
                </div>
              </div>
            </div>
          </div>
        </section>

        {session && role === "RIDER" && <RiderRequestFormHome />}

        {showAvailableRidesSection && (
          <section className="space-y-3">
            <h2 className="text-xl font-semibold text-slate-900">Available rides</h2>

            {rides.length === 0 ? (
              <p className="text-sm text-slate-600">
                No rides are available yet. Drivers will see their upcoming trips here once they start posting rides.
              </p>
            ) : (
              <ul className="space-y-3">
                {rides.map((ride) => {
                  const departure = new Date(ride.departureTime);
                  const pending = (ride as any).bookings?.[0] as
                    | { paymentType?: string | null; cashDiscountBps?: number | null }
                    | undefined;

                  const displayTotalCents = computeDisplayedTotalCents({
                    rideTotalCents: ride.totalPriceCents,
                    paymentType: pending?.paymentType ?? null,
                    cashDiscountBps: pending?.cashDiscountBps ?? null,
                  });

                  const price = displayTotalCents / 100;
                  const passengerCount = (ride as any).passengerCount ?? 1;
                  const payLabel = (pending?.paymentType || "CARD").toUpperCase();

                  return (
                    <li
                      key={ride.id}
                      className="flex flex-col gap-1 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm md:flex-row md:items-center md:justify-between"
                    >
                      <div>
                        <p className="text-sm font-semibold text-slate-900">
                          {ride.originCity} → {ride.destinationCity}
                        </p>

                        <p className="text-xs text-slate-500">
                          {departure.toLocaleString()} • {ride.distanceMiles != null ? ride.distanceMiles.toFixed(2) : "Unknown"} miles
                        </p>

                        <p className="mt-1 text-xs text-slate-500">
                          Driver:{" "}
                          <span className="font-medium text-slate-800">
                            {ride.driver?.name ?? "Awaiting driver"}
                          </span>
                          {ride.driver?.isVerifiedDriver && (
                            <span className="ml-1 inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                              Verified
                            </span>
                          )}
                        </p>

                        <div className="mt-2 flex items-center gap-2">
                          <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                            Pay: {payLabel}
                          </span>

                          {payLabel === "CASH" && (pending?.cashDiscountBps ?? 0) > 0 && (
                            <span className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                              CASH {(pending!.cashDiscountBps! / 100).toFixed(0)}% off
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="mt-2 flex items-center gap-3 md:mt-0">
                        <div className="text-right">
                          <p className="text-sm font-semibold text-slate-900">
                            ${price.toFixed(2)} total
                          </p>
                          <p className="text-xs text-slate-500">
                            Room for {passengerCount}{" "}
                            {passengerCount === 1 ? "passenger" : "passengers"}
                          </p>
                        </div>

                        <BookRideButton rideId={ride.id} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}
      </div>
    </main>
  );
}