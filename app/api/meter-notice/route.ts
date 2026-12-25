import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { settings, active, testMinute } from "@/lib/meter/testMode";
import { DEFAULT_METER_RATES } from "@/lib/meter/calculateFare";

export async function GET() {
  const session = await getServerSession(authOptions);
  const id = (session?.user as {id?:string}|undefined)?.id;
  const {scope,allowed,ids} = settings();
  const reply = (data:unknown) => Response.json(data,{headers:{"Cache-Control":"private, no-store"}});
  if (!id || !scope || !ids.has(id)) return reply({});
  const rides = await prisma.ride.findMany({
    where:{status:{in:["ACCEPTED","IN_ROUTE"]},OR:[{driverId:id},{riderId:id}]},
    select:{driverId:true,riderId:true,status:true,
      meter:{select:{testEventId:true,perMinuteCents:true,stoppedAt:true}}}
  });
  const running = rides.find(r=>r.status==="IN_ROUTE" && r.meter && !r.meter.stoppedAt)?.meter;
  if (running?.testEventId != null)
    return reply({kind:"test",rate:running.perMinuteCents});
  if (!allowed) return reply({});
  const event = await prisma.meterModeEvent.findFirst({where:{scope},orderBy:{id:"desc"}});
  const now = new Date();
  if (!event?.expiresAt || !active(event,now)) return reply({});
  if (running) return reply({kind:"standard",rate:running.perMinuteCents});
  const accepted = rides.filter(r=>r.status==="ACCEPTED");
  const pairs = accepted.filter(r=>r.driverId && r.riderId && r.driverId!==r.riderId &&
    ids.has(r.driverId) && ids.has(r.riderId)).length;
  const standard = DEFAULT_METER_RATES.perMinuteCents;
  if (accepted.length && !pairs) return reply({kind:"regularPair",rate:standard});
  return reply({kind:!pairs ? "available" : pairs===accepted.length ? "eligible" : "multiple",
    rate:testMinute,standard,ms:event.expiresAt.getTime()-now.getTime()});
}
