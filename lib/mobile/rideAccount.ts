import { jwtVerify } from "jose";
import { prisma } from "@/lib/prisma";

export const rideHeaders = {
  "Access-Control-Allow-Origin":"http://localhost:8081",
  "Access-Control-Allow-Credentials":"true",
  "Access-Control-Allow-Headers":"Authorization, Content-Type",
  "Access-Control-Allow-Methods":"GET, POST, OPTIONS",
  "Cache-Control":"private, no-store",
};

export async function rideAccount(req:Request) {
  const auth=req.headers.get("authorization");
  const secret=process.env.MOBILE_JWT_SECRET;
  if (!secret || !auth?.startsWith("Bearer ")) return null;
  const result=await jwtVerify(auth.slice(7).trim(),new TextEncoder().encode(secret)).catch(()=>null);
  const sub=result?.payload.sub;
  const role=result?.payload.role;
  if (!sub || (role!=="RIDER" && role!=="DRIVER")) return null;
  return prisma.user.findFirst({
    where:{id:sub,role,accountStatus:"ACTIVE"}, select:{id:true,role:true}
  });
}
