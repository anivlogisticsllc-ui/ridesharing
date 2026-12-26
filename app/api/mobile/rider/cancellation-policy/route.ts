import { NextResponse } from "next/server";
import { getBookingCancellationPolicy } from "@/lib/payments/rideCancellationBookingDisclosure";

// Public disclosure only. The request-ride endpoint still verifies consent.
export const dynamic = "force-dynamic";
export function GET() {
  return NextResponse.json({ ok: true, policy: getBookingCancellationPolicy() }, {
    headers: {
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "http://localhost:8081",
      "Access-Control-Allow-Credentials": "true",
    },
  });
}
