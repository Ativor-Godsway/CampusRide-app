-- CampusRide Wrapped (2026-12-16). Additive only: one new settings table.
-- No row = Wrapped is off.
CREATE TABLE "WrappedSetting" (
    "id" TEXT NOT NULL DEFAULT 'wrapped',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "periodEnd" TIMESTAMP(3),
    "title" VARCHAR(40) NOT NULL DEFAULT 'Semester 1',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "WrappedSetting_pkey" PRIMARY KEY ("id")
);
