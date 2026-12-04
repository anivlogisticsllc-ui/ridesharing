import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { jwtVerify } from "jose";
import { authOptions } from "@/pages/api/auth/[...nextauth]";

// Shared transport authentication. Ride ownership and eligibility stay in
// the existing start/completion logic.
export async function getDriverRouteUser(req: NextApiRequest, res: NextApiResponse): Promise<
  { id: string; role: unknown } | null
> {
  const authorization = req.headers.authorization;
  if (authorization !== undefined) {
    if (!authorization.startsWith("Bearer ")) return null;
    const token = authorization.slice(7).trim();
    const secret = process.env.MOBILE_JWT_SECRET;
    if (!token || !secret) return null;
    try {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(secret));
      if (typeof payload.sub !== "string" || !payload.sub) return null;
      return { id: payload.sub, role: payload.role };
    } catch {
      return null;
    }
  }
  const session = await getServerSession(req, res, authOptions);
  const user = session?.user as { id?: unknown; role?: unknown } | undefined;
  return typeof user?.id === "string" && user.id
    ? { id: user.id, role: user.role }
    : null;
}

export function prepareDriverRoute(req: NextApiRequest, res: NextApiResponse): boolean {
  res.setHeader("Access-Control-Allow-Origin", "http://localhost:8081");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Origin");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return true;
  }
  return false;
}
