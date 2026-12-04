
// app/api/mobile/driver/start-meter/route.ts

import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { getServerSession } from "next-auth";

import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { startRideMeter } from "@/lib/meter/startRideMeter";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const corsHeaders = {
  "Access-Control-Allow-Origin": "http://localhost:8081",
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Cache-Control": "no-store, max-age=0",
};

type AuthenticatedDriver = {
  userId: string;
};

type ApiResponse =
  | {
      ok: true;
      rideId: string;
      startedAt: string;
      alreadyStarted: boolean;
    }
  | {
      ok: false;
      error: string;
    };

function respond(body: ApiResponse, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: corsHeaders,
  });
}

/**
 * Authenticate the driver using either:
 * - Mobile JWT bearer token
 * - NextAuth browser session
 *
 * Only DRIVER accounts are permitted.
 */
async function authenticateDriver(
  req: NextRequest
): Promise<AuthenticatedDriver | null> {
  const authorization =
    req.headers.get("authorization") ?? "";

  if (authorization.startsWith("Bearer ")) {
    const token = authorization.slice(7).trim();
    const secret = process.env.MOBILE_JWT_SECRET;

    if (!token || !secret) {
      return null;
    }

    try {
      const verified = await jwtVerify(
        token,
        new TextEncoder().encode(secret)
      );

      const userId = verified.payload.sub;
      const role = verified.payload.role;

      if (
        typeof userId !== "string" ||
        !userId ||
        role !== "DRIVER"
      ) {
        return null;
      }

      return { userId };
    } catch {
      return null;
    }
  }

  const session = await getServerSession(authOptions);

  const user = session?.user as
    | { id?: unknown; role?: unknown }
    | undefined;

  if (
    typeof user?.id !== "string" ||
    !user.id ||
    user.role !== "DRIVER"
  ) {
    return null;
  }

  return { userId: user.id };
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders,
  });
}

/**
 * POST /api/mobile/driver/start-meter
 *
 * Request:
 * {
 *   "rideId": "..."
 * }
 *
 * Starts the existing authoritative backend RideMeter.
 */
export async function POST(req: NextRequest) {
  try {
    const driver = await authenticateDriver(req);

    if (!driver) {
      return respond(
        {
          ok: false,
          error: "Not authenticated as a driver.",
        },
        401
      );
    }

    let body: { rideId?: unknown };

    try {
      body = (await req.json()) as {
        rideId?: unknown;
      };
    } catch {
      return respond(
        {
          ok: false,
          error: "Invalid JSON request body.",
        },
        400
      );
    }

    if (
      typeof body.rideId !== "string" ||
      !body.rideId.trim()
    ) {
      return respond(
        {
          ok: false,
          error: "rideId is required.",
        },
        400
      );
    }

    const rideId = body.rideId.trim();

    /*
     * All ride-start business logic is handled by
     * the shared backend service.
     *
     * No separate mobile meter is created.
     */
    const result = await startRideMeter({
      driverId: driver.userId,
      rideId,
    });

    if (!result.ok) {
      return respond(
        {
          ok: false,
          error: result.error,
        },
        result.status
      );
    }

    return respond({
      ok: true,
      rideId: result.rideId,
      startedAt: result.startedAt.toISOString(),
      alreadyStarted: result.alreadyStarted,
    });
  } catch (error) {
    console.error(
      "[mobile/driver/start-meter] POST error:",
      error
    );

    return respond(
      {
        ok: false,
        error: "Failed to start meter.",
      },
      500
    );
  }
}
