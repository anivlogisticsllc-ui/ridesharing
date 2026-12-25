import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { active, settings, testMinute, windowMs } from "@/lib/meter/testMode";
import { DEFAULT_METER_RATES } from "@/lib/meter/calculateFare";

const reply = (data: unknown, status=200) =>
  Response.json(data,{status,headers:{"Cache-Control":"private, no-store"}});

async function adminId() {
  const session = await getServerSession(authOptions);
  const id = (session?.user as {id?:string}|undefined)?.id;
  return id && await prisma.user.findFirst({where:{id,role:"ADMIN"},select:{id:true}}) ? id : null;
}

export async function GET() {
  if (!await adminId()) return reply({error:"Admin access required."},403);
  const {scope,allowed,ids} = settings();
  const history = await prisma.meterModeEvent.findMany({
    where:{scope}, orderBy:{id:"desc"}, take:20,
    include:{meters:{select:{rideId:true,stoppedAt:true}}}
  });
  return reply({history,allowed,scope,count:ids.size,now:Date.now(),testMinute,rates:DEFAULT_METER_RATES});
}

export async function POST(req:Request) {
  const actorId = await adminId();
  if (!actorId || req.headers.get("origin") !== new URL(req.url).origin ||
      req.headers.get("X-HDRIVEN-Mode") !== "1") return reply({error:"Access denied."},403);
  const {scope,allowed} = settings();
  const body = await req.json().catch(()=>null);
  if (!scope || (body?.test && !allowed)) return reply({error:"Sandbox unavailable."},403);
  if (typeof body?.test !== "boolean" || !Number.isSafeInteger(body.version) ||
      Object.keys(body).length !== 2) return reply({error:"Invalid mode request."},400);
  const latest = await prisma.meterModeEvent.findFirst({where:{scope},orderBy:{id:"desc"}});
  const now = new Date();
  if (body.version !== (latest?.id ?? 0) || body.test === active(latest,now))
    return reply({error:"Mode changed. Check the current setting."},409);
  try {
    // Unique predecessor per scope prevents two admins overwriting each other.
    await prisma.meterModeEvent.create({data:{scope,actorId,previousId:body.version,
      createdAt:now,expiresAt:body.test ? new Date(now.getTime()+windowMs) : null}});
    return reply({ok:true});
  } catch (e) {
    if ((e as {code?:string}).code === "P2002") return reply({error:"Another admin changed the mode."},409);
    throw e;
  }
}
