import { filingWindow } from "@/lib/disputeWindow";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rideAccount, rideHeaders as headers } from "@/lib/mobile/rideAccount";

export const dynamic="force-dynamic";
export function OPTIONS(){return new NextResponse(null,{status:204,headers});}

export async function GET(req:NextRequest){
  try {
    const user=await rideAccount(req);
    if(!user) return NextResponse.json({ok:false,error:"Sign in again."},{status:401,headers});
    const view=req.nextUrl.searchParams.get("view");
    if(view==="payouts" && user.role==="DRIVER"){
    const rawPage=req.nextUrl.searchParams.get("filterPage");
    const page=Number(rawPage??0);
    if(!Number.isSafeInteger(page)||page<0||page>1000000)
      return NextResponse.json({ok:false,error:"Invalid page."},{status:400});
    const skip=page*50;
      const payouts=await prisma.payout.findMany({
        where:{driverId:user.id}, orderBy:[{createdAt:"desc"},{id:"desc"}], skip, take:50,
        select:{id:true,status:true,amountCents:true,currency:true,createdAt:true,executedAt:true,payoutWeekKey:true},
      });
      return NextResponse.json({ok:true,payouts,more:payouts.length===50},{headers});
    }
    if(view!=="disputes") return NextResponse.json({ok:false,error:"Unavailable."},{status:403,headers});
    const bookingId=req.nextUrl.searchParams.get("bookingId");
    const disputes=await prisma.dispute.findMany({
      where:{...(user.role==="RIDER"?{riderId:user.id}:{driverId:user.id}),...(bookingId?{bookingId}:{})},
      orderBy:{createdAt:"desc"},
      select:{id:true,bookingId:true,status:true,createdAt:true,reason:true,
        riderStatement:user.role==="RIDER",resolvedAt:true,adminDecision:true,refundIssued:true,refundAmountCents:true,
        booking:{select:{currency:true,finalAmountCents:true}},
        ride:{select:{originCity:true,destinationCity:true}}},
    });
    const charges=user.role==="RIDER" ? await prisma.booking.findMany({
      where:{riderId:user.id,disputes:{none:{}},status:"COMPLETED",paymentType:"CARD",cashNotPaidAt:{not:null},
        fallbackCardChargedAt:{not:null},...(bookingId?{id:bookingId}:{})},
      orderBy:{fallbackCardChargedAt:"desc"},
      select:{id:true,cashNotPaidNote:true,cashNotPaidReason:true,finalAmountCents:true,currency:true,fallbackCardChargedAt:true,
        ride:{select:{originCity:true,destinationCity:true}}},
    }):[];
    return NextResponse.json({ok:true,disputes,charges:charges.map(c=>({...c,deadline:c.fallbackCardChargedAt!.getTime()+filingWindow}))},{headers});
  } catch {
    return NextResponse.json({ok:false,error:"Could not load records. Try again."},{status:500,headers});
  }
}
