-- Next trip offers (2026-12-01). Additive only; the switch starts OFF.
-- services/ride/nextTrip.ts; rules in @rida/shared rides/nextTrip.ts.

-- The offer to one busy driver at a time (others can still take the request).
ALTER TABLE "Ride" ADD COLUMN "nextTripOfferDriverId" TEXT;
ALTER TABLE "Ride" ADD COLUMN "nextTripOfferUntil" TIMESTAMP(3);

-- Accepted: queued on that driver until their current trip ends.
ALTER TABLE "Ride" ADD COLUMN "nextTripDriverId" TEXT;
ALTER TABLE "Ride" ADD COLUMN "nextTripQueuedAt" TIMESTAMP(3);
ALTER TABLE "Ride" ADD COLUMN "nextTripEtaMin" INTEGER;

CREATE INDEX "Ride_nextTripDriverId_idx" ON "Ride"("nextTripDriverId");

ALTER TABLE "Ride" ADD CONSTRAINT "Ride_nextTripDriverId_fkey" FOREIGN KEY ("nextTripDriverId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Admin switch (Settings → Dispatch): off until the apps that show it are out.
ALTER TABLE "DispatchSetting" ADD COLUMN "nextTripEnabled" BOOLEAN NOT NULL DEFAULT false;
