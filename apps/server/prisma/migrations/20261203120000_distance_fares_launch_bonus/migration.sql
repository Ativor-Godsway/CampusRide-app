-- Distance-based Shared fares + the December launch bonus (2026-12-03).
-- Additive. services/ride/farePricing.ts, services/bonus; rules in
-- @rida/shared pricing/distanceBands.ts and driver/launchBonus.ts.

-- Distance pricing settings (admin: Pricing). Off by default for a new database.
ALTER TABLE "FarePricingSetting" ADD COLUMN "distanceEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "FarePricingSetting" ADD COLUMN "bandCutoffsMeters" INTEGER[] DEFAULT ARRAY[1400, 2000, 2700, 3200]::INTEGER[];
ALTER TABLE "FarePricingSetting" ADD COLUMN "bandPesewas" INTEGER[] DEFAULT ARRAY[800, 900, 1000, 1200, 1300]::INTEGER[];
ALTER TABLE "FarePricingSetting" ADD COLUMN "seat2DiscountPesewas" INTEGER NOT NULL DEFAULT 100;
ALTER TABLE "FarePricingSetting" ADD COLUMN "seat3DiscountPesewas" INTEGER NOT NULL DEFAULT 300;
-- The switch: where prices are already set (production, staging), distance
-- pricing is on from the server deploy. Rides already booked keep their price.
UPDATE "FarePricingSetting" SET "distanceEnabled" = true;

-- Each booking's road distance, measured when it is booked.
ALTER TABLE "RidePassenger" ADD COLUMN "tripMeters" INTEGER;

-- Money CampusRide pays a driver (bonus bigger than commission).
ALTER TYPE "DriverCreditKind" ADD VALUE 'PAYOUT';
-- Finance: money out for the launch bonus.
ALTER TYPE "FinanceCategory" ADD VALUE 'DRIVER_BONUS';

-- The launch bonus settings: one row, OFF until an admin turns it on.
CREATE TABLE "DriverBonusSetting" (
    "id" TEXT NOT NULL DEFAULT 'launch',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "tiers" JSONB NOT NULL,
    "startsOn" DATE,
    "endsOn" DATE NOT NULL,
    "minTripMeters" INTEGER NOT NULL DEFAULT 700,
    "maxPerRiderPerDay" INTEGER NOT NULL DEFAULT 2,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,
    CONSTRAINT "DriverBonusSetting_pkey" PRIMARY KEY ("id")
);
INSERT INTO "DriverBonusSetting" ("id", "enabled", "tiers", "startsOn", "endsOn", "minTripMeters", "maxPerRiderPerDay", "updatedAt")
VALUES ('launch', false, '[{"riders":10,"pesewas":10000},{"riders":15,"pesewas":15000},{"riders":20,"pesewas":20000},{"riders":30,"pesewas":25000}]', NULL, '2026-12-09', 700, 2, CURRENT_TIMESTAMP);

-- A driver's bonus for one Accra day.
CREATE TABLE "DriverDailyBonus" (
    "id" TEXT NOT NULL,
    "driverUserId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "riders" INTEGER NOT NULL,
    "countedRiders" INTEGER NOT NULL,
    "amountPesewas" INTEGER NOT NULL,
    "faresPesewas" INTEGER NOT NULL,
    "finalizedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DriverDailyBonus_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DriverDailyBonus_driverUserId_day_key" ON "DriverDailyBonus"("driverUserId", "day");
CREATE INDEX "DriverDailyBonus_day_idx" ON "DriverDailyBonus"("day");
ALTER TABLE "DriverDailyBonus" ADD CONSTRAINT "DriverDailyBonus_driverUserId_fkey" FOREIGN KEY ("driverUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
