import type { Prisma } from "@prisma/client";
import { lockCancellationRider } from "./outstandingCancellationFees";

export class FareDue extends Error {}
export async function checkFare(tx: Prisma.TransactionClient, riderId: string, clientRequestId: string) {
  await lockCancellationRider(tx, riderId);
  if (await tx.ride.findFirst({where:{clientRequestId,riderId},select:{id:true}})) return;
  if (await tx.fareRecovery.findFirst({where:{riderId,state:{in:["OPEN","PAYING"]}},select:{rideId:true}}))
    throw new FareDue("An outstanding ride fare must be resolved in the Rider portal before booking.");
}
