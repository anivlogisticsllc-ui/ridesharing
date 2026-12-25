import { prisma } from "@/lib/prisma";
import { routeQuote } from "./routeQuote";

// Reuse the original amount on retries. Leave identity and conflict checks to
// createOrReplayRiderRequest, which also controls payment authorization.
export async function bookingQuote(clientRequestId:string,riderId:string,
  originLat:number,originLng:number,destinationLat:number,destinationLng:number) {
  const old=await prisma.ride.findUnique({where:{clientRequestId},
    select:{riderId:true,quotedMiles:true,quotedSeconds:true,quotedBaseCents:true}});
  if(old && old.riderId===riderId && old.quotedMiles!=null && old.quotedSeconds!=null && old.quotedBaseCents!=null)
    return {miles:old.quotedMiles,seconds:old.quotedSeconds,baseCents:old.quotedBaseCents};
  if(old) return null;
  return routeQuote({lat:originLat,lng:originLng},{lat:destinationLat,lng:destinationLng});
}
