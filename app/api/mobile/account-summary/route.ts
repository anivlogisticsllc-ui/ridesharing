import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rideAccount, rideHeaders as headers } from "@/lib/mobile/rideAccount";

export const dynamic="force-dynamic";
export function OPTIONS(){return new NextResponse(null,{status:204,headers});}

const amount=(n:number|null,c="USD")=>n==null?"Pending":c.toUpperCase()+" "+(n/100).toFixed(2);
const date=(d:Date)=>d.toLocaleDateString("en-US",{timeZone:"America/Los_Angeles"});
const route={select:{originCity:true,destinationCity:true}} as const;
const recent={take:50,orderBy:{createdAt:"desc"}} as const;
type Row={title:string;lines:string[];at?:number};
function ok(title:string,rows:Row[]){
  return NextResponse.json({ok:true,title,rows},{headers});
}

export async function GET(req:NextRequest){
  try{
    const user=await rideAccount(req);
    if(!user)return NextResponse.json({ok:false,error:"Please sign in again."},{status:401,headers});
    const view=req.nextUrl.searchParams.get("view");
    const driver=user.role==="DRIVER";
    const userId=user.id;
    if(view==="account" || view==="profile"){
      const u=await prisma.user.findUniqueOrThrow({where:{id:userId},select:{
        name:true,email:true,phone:true,city:true,state:true,memberSince:true,
        bio:true,publicId:true,accountStatus:true,isVerifiedDriver:true
      }});
      return ok(view==="account"?"Account overview":"Profile",[
        {title:u.name||user.role,lines:[u.email,user.role+" · "+u.accountStatus,
          "Member since "+date(u.memberSince),u.publicId||"",
          driver?(u.isVerifiedDriver?"Verified driver":"Driver verification pending"):""].filter(Boolean)},
        ...(view==="profile"?[{title:"Contact and bio",lines:[u.phone||"No phone on file",
          [u.city,u.state].filter(Boolean).join(", "),u.bio||""].filter(Boolean)}]:[])
      ]);
    }
    if(view==="membership"){
      const [plans,bills]=await Promise.all([
        prisma.membership.findMany({where:{userId},orderBy:{startDate:"desc"},take:10,
          select:{type:true,plan:true,status:true,startDate:true,expiryDate:true}}),
        prisma.membershipCharge.findMany({where:{userId},...recent,
          select:{amountCents:true,currency:true,status:true,createdAt:true}})
      ]);
      return ok("Membership billing",[
        ...plans.map(p=>({title:p.type+" · "+p.plan,lines:[p.status,date(p.startDate)+" to "+date(p.expiryDate)]})),
        ...bills.map(b=>({title:amount(b.amountCents,b.currency),lines:[date(b.createdAt)+" · "+b.status]}))
      ]);
    }
    if(view==="billing" || view==="payments"){
      const rows:Row[]=[];
      if(view==="billing"){
        const cards=await prisma.paymentMethod.findMany({where:{userId},select:{brand:true,last4:true,isDefault:true}});
        for(const card of cards)rows.push({title:(card.brand||"Card")+" •••• "+(card.last4||""),
          lines:[card.isDefault?"Default payment method":"Saved payment method"]});
      }
      if(driver){
        const entries=await prisma.transaction.findMany({where:{driverId:userId},...recent,
          select:{grossAmountCents:true,netAmountCents:true,createdAt:true,status:true,ride:route}});
        for(const t of entries)rows.push({at:t.createdAt.getTime(),title:t.ride.originCity+" → "+t.ride.destinationCity,
          lines:[date(t.createdAt)+" · "+t.status,"Gross "+amount(t.grossAmountCents)+" · Net "+amount(t.netAmountCents)]});
      }else{
        const entries=await prisma.ridePayment.findMany({where:{riderId:userId},...recent,
          select:{status:true,createdAt:true,currency:true,amountCents:true,finalAmountCents:true,
            tipAmountCents:true,paymentType:true,ride:route}});
        for(const t of entries)rows.push({at:t.createdAt.getTime(),title:t.ride.originCity+" → "+t.ride.destinationCity,
          lines:[date(t.createdAt)+" · "+(t.paymentType||"Ride")+" · "+t.status,
            "Recorded amount "+amount(t.amountCents,t.currency),"Tip "+amount(t.tipAmountCents??0,t.currency)]});
      }
      const fees=await prisma.rideCancellationFee.findMany({
        where:driver?{driverId:userId}:{riderId:userId},orderBy:{cancelledAt:"desc"},take:50,
        select:{cancelledAt:true,status:true,currency:true,feeAmountCents:true,driverNetCents:true,refundedAmountCents:true}});
      for(const f of fees)rows.push({at:f.cancelledAt.getTime(),title:"Cancellation · "+f.status,
        lines:[date(f.cancelledAt),(driver?"Driver net ":"Fee ")+amount(driver?f.driverNetCents:f.feeAmountCents,f.currency),
          f.refundedAmountCents?"Refund "+amount(f.refundedAmountCents,f.currency):""].filter(Boolean)});
      rows.sort((a,b)=>(b.at??Infinity)-(a.at??Infinity));
      return ok(view==="billing"?"Account billing":driver?"Driver payments":"Rider payments",rows);
    }
    return NextResponse.json({ok:false,error:"Unknown account section."},{status:400,headers});
  }catch{
    return NextResponse.json({ok:false,error:"Could not load your account. Please retry."},{status:500,headers});
  }
}
