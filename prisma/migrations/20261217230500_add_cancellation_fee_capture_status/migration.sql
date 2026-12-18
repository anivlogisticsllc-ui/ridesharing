-- A partial cancellation capture is not a completed ride fare.
ALTER TYPE "RidePaymentStatus" ADD VALUE 'CANCELLATION_FEE_CAPTURED';
