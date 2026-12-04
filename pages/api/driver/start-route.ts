// pages/api/driver/start-route.ts
import type { NextApiRequest, NextApiResponse } from "next";
import { UserRole } from "@prisma/client";
import { startRideMeter } from "@/lib/meter/startRideMeter";
import { getDriverRouteUser, prepareDriverRoute } from "@/lib/mobile/driverRouteAuth";

type ApiResponse = { ok: true; rideId: string } | { ok: false; error: string };

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResponse>) {
  if (prepareDriverRoute(req, res)) return;
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST, OPTIONS");
      return res.status(405).json({ ok: false, error: "Method not allowed" });
    }
    const user = await getDriverRouteUser(req, res);
    if (!user) return res.status(401).json({ ok: false, error: "Not authenticated" });
    if (user.role !== UserRole.DRIVER) {
      return res.status(403).json({ ok: false, error: "Only drivers can start a ride." });
    }
    const { rideId } = (req.body ?? {}) as { rideId?: unknown };
    if (typeof rideId !== "string" || !rideId.trim()) {
      return res.status(400).json({ ok: false, error: "rideId is required" });
    }
    const result = await startRideMeter({ driverId: user.id, rideId: rideId.trim() });
    if (!result.ok) return res.status(result.status).json({ ok: false, error: result.error });
    return res.status(200).json({ ok: true, rideId: result.rideId });
  } catch (error) {
    console.error("[driver/start-route] error:", error);
    return res.status(500).json({ ok: false, error: "Failed to start route." });
  }
}
