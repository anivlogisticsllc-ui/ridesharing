// pages/api/payments/authorize.ts

import type {
  NextApiRequest,
  NextApiResponse,
} from "next";

/**
 * Retired legacy ride authorization endpoint.
 *
 * Ride authorization must be performed through
 * the supported booking and driver acceptance
 * workflows.
 */

type ApiResponse = {
  ok: false;
  code: string;
  error: string;
};

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse>
) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");

    return res.status(405).json({
      ok: false,
      code: "METHOD_NOT_ALLOWED",
      error: "Method not allowed",
    });
  }

  return res.status(410).json({
    ok: false,
    code: "LEGACY_AUTHORIZATION_RETIRED",
    error:
      "This legacy payment authorization endpoint has been retired.",
  });
}