import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { rideAccount,rideHeaders as headers } from "@/lib/mobile/rideAccount";
import { prisma } from "@/lib/prisma";
import { filingWindow } from "@/lib/disputeWindow";

export const dynamic="force-dynamic";
export function OPTIONS(){return new NextResponse(null,{status:204,headers});}
export async function GET(req:NextRequest){
  try{
    const user=req.headers.has("authorization")?await rideAccount(req):
      (await getServerSession(authOptions))?.user as {id?:string;role?:string}|undefined;
    if(!user?.id || (user.role!=="RIDER" && user.role!=="DRIVER"))
      return NextResponse.json({ok:false},{status:401,headers});
    const rider=user.role==="RIDER";
    const now=Date.now();
    const ride={select:{originCity:true,destinationCity:true}} as const;
    const [active,charges]=await Promise.all([
      prisma.dispute.findMany({
        where:{...(rider?{riderId:user.id}:{driverId:user.id}),status:{in:["OPEN","UNDER_REVIEW"]},resolvedAt:null},
        orderBy:{createdAt:"desc"},select:{bookingId:true,status:true,ride}
      }),
      rider?prisma.booking.findMany({
        where:{riderId:user.id,status:"COMPLETED",paymentType:"CARD",cashNotPaidAt:{not:null},
          fallbackCardChargedAt:{gt:new Date(now-filingWindow),lte:new Date(now)},disputes:{none:{}}},
        orderBy:{fallbackCardChargedAt:"desc"},select:{id:true,ride,fallbackCardChargedAt:true}
      }):Promise.resolve([])
    ]);
    const reminders=[
      ...charges.map(c=>({bookingId:c.id,title:"Review backup card charge",route:c.ride.originCity+" → "+c.ride.destinationCity,
        deadline:c.fallbackCardChargedAt!.getTime()+filingWindow})),
      ...active.map(d=>({bookingId:d.bookingId,title:d.status==="OPEN"?"Dispute open":"Dispute under review",
        route:d.ride.originCity+" → "+d.ride.destinationCity,deadline:null}))
    ];
    return NextResponse.json({ok:true,reminders},{headers});
  }catch{return NextResponse.json({ok:false},{status:500,headers});}
}
