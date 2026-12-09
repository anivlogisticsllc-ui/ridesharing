
// FILE: pages/api/rider/capture-final.ts

import type {
  NextApiRequest,
  NextApiResponse,
} from "next";

import { getServerSession } from "next-auth";
import { authOptions } from "../auth/[...nextauth]";

import {
  captureFinalCardPayment,
  type CaptureFinalSuccess,
  type CaptureFinalFailure,
} from "@/lib/payments/captureFinalCardPayment";

type ApiResponse =
  | CaptureFinalSuccess
  | Omit<CaptureFinalFailure, "status">;

type RequestBody = {
  rideId?: string;
  paymentId?: string;
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse>
) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");

    return res.status(405).json({
      ok: false,
      error: "Method not allowed",
    });
  }

  const session = await getServerSession(
    req,
    res,
    authOptions
  );

  const user = session?.user as
    | { id?: unknown }
    | undefined;

  const riderId =
    typeof user?.id === "string"
      ? user.id.trim()
      : "";

  if (!riderId) {
    return res.status(401).json({
      ok: false,
      error: "Not authenticated",
    });
  }

    const { rideId, paymentId } =
    (req.body ?? {}) as RequestBody;

  if (typeof rideId !== "string" || !rideId.trim()) {
    return res.status(400).json({
      ok: false,
      error: "Invalid rideId",
    });
  }

  if (
    typeof paymentId !== "string" ||
    !paymentId.trim()
  ) {
    return res.status(400).json({
      ok: false,
      error: "Invalid paymentId",
    });
  }

  try {
    const result = await captureFinalCardPayment({
      riderId,
      rideId: rideId.trim(),
      paymentId: paymentId.trim(),
    });

    if (!result.ok) {
      const { status, ...failure } = result;

      return res.status(status).json(failure);
    }

    return res.status(200).json(result);
  } catch (error) {
    console.error("[capture-final] error:", error);

    return res.status(500).json({
      ok: false,
      error: "Failed to capture final amount",
    });
  }
}
