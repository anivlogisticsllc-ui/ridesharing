//app/api/mobile/driver/chat/[conversationId]/route.ts

import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { getServerSession } from "next-auth";
import { prisma } from "@/lib/prisma";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { driverMayReadChat, driverMaySendChat, normalizeDriverMessage } from "@/lib/mobile/driverChatRules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ conversationId: string }> };
const headers = {
  "Access-Control-Allow-Origin": "http://localhost:8081",
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Cache-Control": "no-store, max-age=0",
};
function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers });
}
async function driverId(req: NextRequest): Promise<string | null> {
  const auth = req.headers.get("authorization");
  if (auth !== null) {
    if (!auth.startsWith("Bearer ")) return null;
    const secret = process.env.MOBILE_JWT_SECRET;
    const token = auth.slice(7).trim();
    if (!secret || !token) return null;
    try {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(secret));
      return typeof payload.sub === "string" && payload.sub && payload.role === "DRIVER" ? payload.sub : null;
    } catch { return null; }
  }
  const session = await getServerSession(authOptions);
  const user = session?.user as { id?: unknown; role?: unknown } | undefined;
  return typeof user?.id === "string" && user.id && user.role === "DRIVER" ? user.id : null;
}
const messageSelect = {
  id: true, body: true, createdAt: true,
  sender: { select: { id: true, name: true, publicId: true } },
} as const;
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers });
}
export async function GET(req: NextRequest, context: Context) {
  try {
    const uid = await driverId(req);
    if (!uid) return reply({ ok: false, error: "Not authenticated as a driver." }, 401);
    const { conversationId } = await context.params;
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { id: true, driverId: true, ride: { select: { status: true, driverId: true } } },
    });
    if (!conversation || !driverMayReadChat(uid, conversation.driverId, "DRIVER")
      || conversation.ride.driverId !== uid) {
      return reply({ ok: false, error: "Conversation not found for this driver." }, 404);
    }
    const readThrough = new Date();
    const messages = await prisma.message.findMany({
      where: { conversationId, createdAt: { lte: readThrough } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100, select: messageSelect,
    });
    await prisma.conversation.updateMany({
      where: { id: conversationId, driverId: uid,
        OR: [{ driverLastReadAt: null }, { driverLastReadAt: { lt: readThrough } }] },
      data: { driverLastReadAt: readThrough },
    });
    return reply({ ok: true, messages: messages.reverse(), readOnly: conversation.ride.status !== "ACCEPTED" });
  } catch (error) {
    console.error("[mobile/driver/chat] GET error:", error);
    return reply({ ok: false, error: "Unable to load chat." }, 500);
  }
}
export async function POST(req: NextRequest, context: Context) {
  try {
    const uid = await driverId(req);
    if (!uid) return reply({ ok: false, error: "Not authenticated as a driver." }, 401);
    const { conversationId } = await context.params;
    let requestBody: unknown;
    try { requestBody = await req.json(); }
    catch { return reply({ ok: false, error: "Invalid JSON request body." }, 400); }
    const text = normalizeDriverMessage(
      typeof requestBody === "object" && requestBody !== null && "body" in requestBody ? requestBody.body : undefined
    );
    if (!text) return reply({ ok: false, error: "Enter a message between 1 and 2000 characters." }, 400);
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId }, select: { id: true, rideId: true, driverId: true },
    });
    if (!conversation || !driverMayReadChat(uid, conversation.driverId, "DRIVER")) {
      return reply({ ok: false, error: "Conversation not found for this driver." }, 404);
    }
    const result = await prisma.$transaction(async (tx) => {
      // Serialize sending with start/completion transitions on the same ride.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Ride" WHERE "id" = ${conversation.rideId} AND "driverId" = ${uid} FOR UPDATE
      `;
      if (!locked.length) return { ok: false as const };
      const ride = await tx.ride.findUnique({ where: { id: conversation.rideId }, select: { status: true, driverId: true } });
      if (!ride || !driverMaySendChat(uid, ride.driverId, "DRIVER", ride.status)) return { ok: false as const };
      const message = await tx.message.create({
        data: { conversationId, senderId: uid, body: text }, select: messageSelect,
      });
      return { ok: true as const, message };
    });
    if (!result.ok) return reply({ ok: false, error: "Chat is read-only once the trip meter starts or the ride ends." }, 409);
    return reply({ ok: true, message: result.message }, 201);
  } catch (error) {
    console.error("[mobile/driver/chat] POST error:", error);
    return reply({ ok: false, error: "Unable to send message." }, 500);
  }
}
