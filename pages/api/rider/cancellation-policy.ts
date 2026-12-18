import type { NextApiRequest, NextApiResponse } from "next";
import { getBookingCancellationPolicy } from "@/lib/payments/rideCancellationBookingDisclosure";

// Public, non-personal policy only. No Stripe credentials or account data.
export default function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  return res.status(200).json({ ok: true, policy: getBookingCancellationPolicy() });
}
