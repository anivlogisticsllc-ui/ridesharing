import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
const headers = {
  "Access-Control-Allow-Origin": "http://localhost:8081",
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Cache-Control": "private, no-store",
};
export function OPTIONS() {
  return new NextResponse(null, { status:204, headers });
}
function error(status:number, message:string) {
  return NextResponse.json({ok:false,error:message},{status,headers});
}

// Never use the browser session here. Expo and the web portal may have
// different accounts signed in on the same device.
async function owner(req: NextRequest) {
  const auth=req.headers.get("authorization");
  const secret=process.env.MOBILE_JWT_SECRET;
  if (!secret || !auth?.startsWith("Bearer ")) return null;
  try {
    const {payload}=await jwtVerify(auth.slice(7).trim(),new TextEncoder().encode(secret));
    if (payload.role!=="DRIVER" && payload.role!=="RIDER") return null;
    return typeof payload.sub==="string" && payload.sub ? payload.sub : null;
  } catch { return null; }
}

async function inbox(userId:string) {
  const where={userId,readAt:null};
  const [notifications,unreadCount]=await prisma.$transaction([
    prisma.notification.findMany({
      where, take:8, orderBy:[{createdAt:"desc"},{id:"desc"}],
      select:{id:true,title:true,message:true,createdAt:true,rideId:true,bookingId:true,type:true},
    }),
    prisma.notification.count({where}),
  ]);
  return NextResponse.json({ok:true,notifications,unreadCount},{headers});
}

export async function GET(req:NextRequest) {
  const userId=await owner(req);
  if (!userId) return error(401,"Sign in to see notifications.");
  try {return await inbox(userId);}
  catch {return error(500,"Could not load notifications.");}
}

export async function POST(req:NextRequest) {
  const userId=await owner(req);
  if (!userId) return error(401,"Sign in to update notifications.");
  const body=await req.json().catch(()=>null);
  const all=body?.all===true && body.id===undefined;
  const one=body?.all===undefined && typeof body?.id==="string" && body.id.trim().length>0;
  if (!all && !one) return error(400,"Select a notification or mark all as read.");
  try {
    await prisma.notification.updateMany({
      where:{userId,readAt:null,...(all?{}:{id:body.id})},data:{readAt:new Date()},
    });
    return await inbox(userId);
  } catch {return error(500,"Could not refresh notifications. Try again.");}
}
