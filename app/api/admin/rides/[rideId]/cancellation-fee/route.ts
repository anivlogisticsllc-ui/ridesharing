import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { resolveAdminCancellationFee } from "@/lib/payments/collectCardCancellationFee";

export const dynamic = "force-dynamic";
export const revalidate = 0;
type Ctx = { params: { rideId: string } | Promise<{ rideId: string }> };
const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
export async function POST(req: Request, ctx: Ctx) {
  const session = await getServerSession(authOptions);
  const user = session?.user as { id?: string; role?: string } | undefined;
  if (!user?.id) return reply({ ok: false, error: "Not authenticated" }, 401);
  if (user.role !== "ADMIN") return reply({ ok: false, error: "Admin only" }, 403);
  // JSON + same-origin requests only, including for read-only verification.
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin) return reply({ ok: false, error: "Invalid origin" }, 403);
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return reply({ ok: false, error: "JSON required" }, 415);
  const body = await req.json().catch(() => null);
  const action = body?.action;
  if (action !== "VERIFY" && action !== "RECONCILE" && action !== "WAIVE") return reply({ ok: false, error: "Invalid action" }, 400);
  if (action !== "VERIFY" && (body.confirmed !== true || typeof body.reason !== "string" ||
      body.reason.trim().length < 5 || body.reason.length > 500 || typeof body.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(body.fingerprint))) {
    return reply({ ok: false, error: "Explicit confirmation, reason and current verification required." }, 400);
  }
  try {
    const rideId = decodeURIComponent((await Promise.resolve(ctx.params)).rideId || "");
    if (!rideId) return reply({ ok: false, error: "Missing ride ID" }, 400);
    const result = await resolveAdminCancellationFee({ rideId, adminId: user.id, action,
      confirmed: body.confirmed === true, reason: typeof body.reason === "string" ? body.reason : undefined,
      fingerprint: typeof body.fingerprint === "string" ? body.fingerprint : undefined });
    return reply({ ok: true, result });
  } catch (error) {
    console.error("[admin cancellation fee] operation requires review", { action, error });
    return reply({ ok: false, error: "Unable to confirm this operation safely. Verify again and review the recorded audit history. Sandbox credentials and current Admin permission are required." }, 409);
  }
}
