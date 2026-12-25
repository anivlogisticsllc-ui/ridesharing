import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { livePricing, useSandboxPricing, pricingEnabled, pricingBlockers } from "@/lib/payments/activeUsage";
import { planChange, revision, ScheduleError } from "@/lib/payments/usageSchedule";

export const dynamic = "force-dynamic";
async function admin() {
  const session = await getServerSession(authOptions);
  const id = (session?.user as { id?: string } | undefined)?.id;
  if (!id) return null;
  const user = await prisma.user.findUnique({ where: { id }, select: { role: true } });
  return user?.role === "ADMIN" ? id : null;
}
function fail(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}
export async function GET() {
  if (!(await admin())) return fail("Admin access required.", 403);
  const now = new Date();
  const live = livePricing();
  const readable = live || useSandboxPricing(now);
  const query = { include: { removal: true }, orderBy: { effectiveAt: "desc" } } as const;
  const versions = live ? await prisma.liveUsageFeeVersion.findMany(query)
    : readable ? await prisma.usageFeeVersion.findMany(query) : [];
  const blockers = pricingBlockers(now);
  return NextResponse.json({ versions, revision: revision(versions), enabled: !blockers.length, blockers, now, live, readable },
    { headers: { "Cache-Control": "no-store" } });
}
export async function POST(req: NextRequest) {
  const createdBy = await admin();
  if (!createdBy) return fail("Admin session expired. Sign in again.", 403);
  if (req.headers.get("origin") !== req.nextUrl.origin)
    return fail("Site address mismatch. Reload on the original site.", 403);
  if (!req.headers.get("content-type")?.startsWith("application/json")) return fail("Expected JSON.", 415);
  if (!pricingEnabled()) return fail("Publishing is disabled for this deployment.", 403);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return fail("Invalid request.");
  const live = livePricing();
  if (body.live !== live) return fail("Pricing environment changed. Reload before publishing.", 409);
  try {
    const result = await prisma.$transaction(async tx => {
      // Serialize schedule changes across admin sessions. Reads remain available.
      if (live) await tx.$executeRaw`LOCK TABLE "LiveUsageFeeVersion" IN SHARE ROW EXCLUSIVE MODE`;
      else await tx.$executeRaw`LOCK TABLE "UsageFeeVersion" IN SHARE ROW EXCLUSIVE MODE`;
      const versions = live ? await tx.liveUsageFeeVersion.findMany({ include: { removal: true } }) : await tx.usageFeeVersion.findMany({ include: { removal: true } });
      const plan = planChange(versions, body, new Date());
      const data = plan.create && { ...plan.create, createdBy };
      const saved = !data ? null : live ? await tx.liveUsageFeeVersion.create({ data })
        : await tx.usageFeeVersion.create({ data });
      if (plan.remove.length) {
        const removals = plan.remove.map(versionId => ({
          versionId, removedBy: createdBy, reason: plan.reason, replacementId: saved?.id ?? null,
        }));
        if (live) await tx.liveUsageFeeRemoval.createMany({ data: removals });
        else await tx.usageFeeRemoval.createMany({ data: removals });
      }
      return { ok: true, saved, removed: plan.remove.length };
    });
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof ScheduleError) return fail(e.message, 409);
    console.error("[usage-fees] Change failed", (e as { code?: string }).code);
    return fail("Change failed. Reload history to check whether the scheduled time has passed.", 409);
  }
}
