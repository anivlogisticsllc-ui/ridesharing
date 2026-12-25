import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { settings, active } from "@/lib/meter/testMode";

export async function GET() {
  const session = await getServerSession(authOptions);
  const id = (session?.user as {id?:string}|undefined)?.id;
  const {scope,allowed,ids} = settings();
  const reply = (data:unknown) => Response.json(data,{headers:{"Cache-Control":"private, no-store"}});
  if (!id || !scope || !ids.has(id)) return reply({});
  const running = await prisma.rideMeter.findFirst({
    where:{testEventId:{not:null},stoppedAt:null,ride:{OR:[{driverId:id},{riderId:id}]}},
    select:{perMinuteCents:true}
  });
  if (running) return reply({running:running.perMinuteCents});
  if (!allowed) return reply({});
  const event = await prisma.meterModeEvent.findFirst({where:{scope},orderBy:{id:"desc"}});
  return reply(active(event,new Date()) ? {ms:event!.expiresAt!.getTime()-Date.now()} : {});
}
