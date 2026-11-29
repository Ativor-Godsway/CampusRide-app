-- Why a rider cancelled a scheduled ride (2026-11-30): the reason chosen in
-- the app (@rida/shared SCHEDULED_CANCEL_REASONS, stored as text so live
-- rides' RiderCancelReason enum is untouched) and an optional note with
-- "Other". Additive and nullable: older bookings and older app builds have none.
ALTER TABLE "ScheduledBooking" ADD COLUMN "cancelReason" VARCHAR(30);
ALTER TABLE "ScheduledBooking" ADD COLUMN "cancelNote" VARCHAR(200);
