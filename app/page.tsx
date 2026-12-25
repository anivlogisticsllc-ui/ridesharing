// app/page.tsx
import { calculateFare, DEFAULT_METER_RATES } from "@/lib/meter/calculateFare";
import Link from "next/link";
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

const usd = (n: number) => (n < 0 ? "−" : "") + "$" + (Math.abs(n) / 100).toFixed(2);

// Illustrative usage bands in cents. Actual fees follow the active schedule.
function exampleFee(cents: number) {
  if (cents >= 10000) return 500;
  if (cents >= 7000) return 400;
  if (cents >= 3500) return 300;
  if (cents >= 2000) return 200;
  if (cents >= 1000) return 100;
  return cents >= 500 ? 50 : 0;
}

function DriverExample({ fare, discount }: { fare: number; discount: number }) {
  const cash = fare - discount;
  const processing = Math.round(fare * 29 / 1000) + 30;
  const cardFee = exampleFee(fare);
  const cashFee = exampleFee(cash);
  const rows: [string, number, number][] = [
    ["Metered fare", fare, fare],
    ["Cash discount (10%)", 0, -discount],
    ["Rider pays", fare, cash],
    ["HDRIVEN usage fee", -cardFee, -cashFee],
    ["Est. Stripe fee", -processing, 0],
  ];
  return (
    <>
      <table className="mt-4 w-full text-right text-xs tabular-nums sm:text-sm">
        <caption className="sr-only">Example driver earnings by payment method</caption>
        <thead className="text-slate-300">
          <tr><th scope="col" className="text-left">Trip breakdown</th><th scope="col">Card</th><th scope="col">Cash</th></tr>
        </thead>
        <tbody>
          {rows.map(([label, card, inCash]) => (
            <tr key={label} className={label === "Rider pays" ? "border-t border-slate-700 font-bold" : ""}>
              <th scope="row" className="py-1 pr-1 text-left font-medium">{label}</th>
              <td>{usd(card)}</td>
              <td className={inCash === -discount ? "text-emerald-300" : ""}>{usd(inCash)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t border-slate-600 font-bold text-emerald-300">
          <tr>
            <th scope="row" className="pt-3 text-left">Driver earns</th>
            <td className="pt-3 text-sm sm:text-xl">{usd(fare - cardFee - processing)}</td>
            <td className="pt-3 text-sm sm:text-xl">{usd(cash - cashFee)}</td>
          </tr>
        </tfoot>
      </table>
      <p className="mt-3 text-xs leading-5 text-slate-300">
        Riders save {usd(discount)} on the fare with eligible cash payments.
      </p>
    </>
  );
}

function AdminHome() {
  return (
    <main className="mx-auto max-w-6xl px-4 py-10">
      <section className="rounded-3xl bg-slate-950 p-6 text-white sm:p-9">
        <p className="text-xs font-bold uppercase tracking-widest text-emerald-300">HDRIVEN</p>
        <h1 className="mt-2 text-3xl font-bold">Admin home</h1>
        <p className="mt-2 text-slate-300">Open the dashboard for today’s activity or choose a shortcut below.</p>
        <Link className="mt-5 inline-flex rounded-full bg-indigo-600 px-5 py-3 text-sm font-semibold hover:bg-indigo-700" href="/admin">Open Admin dashboard →</Link>
      </section>
      <nav aria-label="Admin shortcuts" className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[
          ["/admin/rides", "Rides", "Find a trip and review its payment history."],
          ["/admin/users", "Users", "Review accounts and membership status."],
          ["/admin#fees", "Fees and Payments", "Review ride pricing, fees, payouts and disputes."],
          ["/admin/cancellation-fees", "Cancellation fees", "Review charges and recovery attempts."],
          ["/admin/payouts", "Driver payouts", "Check weekly eligibility and payout records."],
          ["/admin/disputes", "Disputes", "Review claims and decisions."],
        ].map(([href, title, description]) => (
          <Link key={href} href={href} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm hover:border-indigo-400">
            <span className="font-semibold text-indigo-700">{title} →</span>
            <p className="mt-2 text-sm text-slate-600">{description}</p>
          </Link>
        ))}
      </nav>
    </main>
  );
}

function MeterRates() {
  const { baseFareCents, perMileCents, perMinuteCents } = DEFAULT_METER_RATES;
  const rates = [
    { label: "Booking fee", cents: baseFareCents },
    { label: "Per mile", cents: perMileCents },
    { label: "Per minute", cents: perMinuteCents },
  ];
  return (
    <div className="my-4">
      <h3 className="text-xs font-semibold uppercase tracking-wide">Meter rates</h3>
      <dl className="mt-2 grid grid-cols-3 gap-1 text-center sm:gap-2">
        {rates.map(({ label, cents }) => (
          <div key={label} className="rounded-xl bg-white px-1 py-2 text-slate-900 shadow-sm">
            <dt className="text-xs text-slate-600">{label}</dt>
            <dd className="mt-1 font-bold tabular-nums text-indigo-700">${(cents / 100).toFixed(2)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function TripExample({ driver, guest }: { driver: boolean; guest: boolean }) {
  const miles = driver ? 51 : 2.5;
  const minutes = driver ? 45 : 13;
  const { fareCents: fare } = calculateFare({
    startedAt: new Date(0),
    asOf: new Date(minutes * 60000),
    distanceMiles: miles,
    rates: DEFAULT_METER_RATES,
  });
  const discount = Math.round(fare * 0.10);
  const rows = [["Estimated fare", usd(fare)], ["Eligible cash discount (10%)", usd(-discount)]];
  return (
    <article className={`flex min-w-0 flex-col rounded-3xl border p-5 shadow-sm sm:p-7 ${driver ? "border-slate-900 bg-slate-950 text-white" : "border-indigo-100 bg-white text-slate-900"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`text-xs font-bold uppercase tracking-widest ${driver ? "text-emerald-300" : "text-indigo-700"}`}>
          {driver ? "For drivers" : "For riders"}
        </span>
        {guest && <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-900">First month free</span>}
      </div>
      <h2 className="mt-4 text-2xl font-bold tracking-tight">
        {driver ? "Drive on your terms. Keep more." : "Predictable rates. No surge pricing."}
      </h2>
      <p className={`mt-2 text-sm leading-6 ${driver ? "text-slate-300" : "text-slate-600"}`}>
        {driver ? "Choose your rides and review every fee on your weekly payout statement." : "Track your vehicle, follow the live meter and pay by cash or card."}
      </p>
      <div className={`my-5 flex flex-1 flex-col rounded-2xl p-4 sm:p-5 ${driver ? "bg-slate-900" : "bg-indigo-50"}`}>
        <p className="text-xs font-semibold uppercase tracking-wider">{driver ? "Example trip · Card and cash" : "Example cash trip · San Francisco"}</p>
        <p className="mt-2 text-sm font-semibold">{driver ? "San Francisco → San Jose" : "Union Square → Fisherman’s Wharf"}</p>
        <p className="mt-1 text-xs">Example · {miles} miles · {minutes} min{driver ? " · No traffic assumed" : ""}</p>
        {driver ? <DriverExample fare={fare} discount={discount} /> : (
          <>
            <MeterRates />
            <dl className="my-4 space-y-2 text-sm tabular-nums">
              {rows.map(([label, value]) => (
                <div key={label} className="flex justify-between gap-2"><dt>{label}</dt><dd>{value}</dd></div>
              ))}
            </dl>
            <div className="mt-auto border-t border-indigo-200 pt-4">
              <p className="text-4xl font-bold tracking-tight text-indigo-700">{usd(fare - discount)}</p>
              <p className="mt-1 text-sm font-semibold">Estimated cash fare</p>
            </div>
          </>
        )}
      </div>
      <p className={`text-xs leading-5 ${driver ? "text-slate-300" : "text-slate-600"}`}>
        {driver ? "Illustrative fees. Earnings exclude membership, vehicle costs and taxes." : "The booking fee is included once. The meter adds GPS distance and elapsed time, including stops in traffic."}
      </p>
      {guest && <p className="mt-4 text-sm">After 30 days <strong className="ml-1 text-lg">{driver ? "$9.99" : "$2.99"}/month</strong></p>}
    </article>
  );
}

function HomeIntro({ guest, driver }: { guest: boolean; driver: boolean }) {
  // Enable only after verifying cancellation and renewal behavior.
  const cancellationVerified = false;
  if (!guest) {
    return (
      <section className="grid items-center gap-6 md:grid-cols-2">
        <div>
          <p className="text-xs font-bold tracking-widest text-indigo-700">HDRIVEN</p>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">
            {driver ? "Your schedule. Your earnings." : "Where are you headed?"}
          </h1>
          <p className="mt-3 max-w-md leading-7 text-slate-600">
            {driver ? "Accept a request, find the pickup on the map and start the meter when the rider is ready." : "Enter your pickup and destination to see an estimate. Chat with your driver before pickup."}
          </p>
          {driver && <MeterRates />}
          <a href="#ride-actions" className="mt-5 inline-flex rounded-full bg-indigo-600 px-5 py-3 text-sm font-semibold text-white hover:bg-indigo-700">
            {driver ? "See available rides" : "Request a ride"} ↓
          </a>
        </div>
        <TripExample driver={driver} guest={false} />
      </section>
    );
  }
  return (
    <>
      <section className="text-center">
        <h1 className="text-4xl font-bold tracking-tight text-slate-950 sm:text-5xl">
          Your ride. Your earnings. <span className="text-indigo-600">Your choice.</span>
        </h1>
        <p className="mt-4 text-lg text-slate-600">Predictable rates for riders. Transparent earnings for drivers.</p>
        <a href="#plans" className="mt-5 inline-flex rounded-full bg-indigo-600 px-6 py-3 text-sm font-semibold text-white hover:bg-indigo-700">
          Try HDRIVEN free for 30 days
        </a>
      </section>
      <section aria-label="Compare memberships" className="grid gap-5 md:grid-cols-2">
        <TripExample driver={false} guest />
        <TripExample driver guest />
      </section>
      <section id="plans" className="scroll-mt-20 rounded-3xl border border-slate-200 bg-white p-5 sm:p-7">
        {cancellationVerified && <p className="mb-4 text-center font-semibold text-indigo-700">Don’t love it? Cancel anytime. No questions asked.</p>}
        <MembershipSelector />
      </section>
    </>
  );
}

export default async function Home() {
  const session = await getServerSession(authOptions);
  const role = (session?.user as any)?.role as "RIDER" | "DRIVER" | "ADMIN" | undefined;

  if (role === "ADMIN") return <AdminHome />;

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
        {(!session || role === "DRIVER" || role === "RIDER") && (
          <HomeIntro guest={!session} driver={role === "DRIVER"} />
        )}

        {session && role === "RIDER" && (
          <div id="ride-actions" className="scroll-mt-20">
            <p className="mb-4 text-sm text-slate-600">
              The estimate uses driving distance and current traffic at standard rates. Your final fare depends on actual distance and time.
            </p>
            <RiderRequestFormHome />
          </div>
        )}

        {showAvailableRidesSection && (
          <section id="ride-actions" className="scroll-mt-20 space-y-3">
            <h2 className="text-xl font-semibold text-slate-900">Available rides</h2>

            {rides.length === 0 ? (
              <p className="text-sm text-slate-600">
                No open ride requests right now.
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
                          {departure.toLocaleString("en-US", { timeZone: "America/Los_Angeles", timeZoneName: "short" })} • {ride.distanceMiles != null ? ride.distanceMiles.toFixed(2) : "Unknown"} miles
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
                            ${price.toFixed(2)} estimate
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