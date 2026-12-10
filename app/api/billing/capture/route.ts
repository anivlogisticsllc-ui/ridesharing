// app/api/billing/capture/route.ts

import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Retired legacy payment capture endpoint.
 *
 * Normal card payments must use the shared
 * captureFinalCardPayment service through
 * the supported rider payment workflows.
 *
 * Cash-not-paid recovery remains a separate
 * authorized workflow.
 */

export async function POST() {
  return NextResponse.json(
    {
      ok: false,
      code: "LEGACY_CAPTURE_RETIRED",
      error:
        "This legacy payment capture endpoint has been retired.",
    },
    {
      status: 410,
    }
  );
}