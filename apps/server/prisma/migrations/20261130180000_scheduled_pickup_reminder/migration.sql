-- Scheduled rides for tomorrow (2026-11-29): the rider's heads-up push 30
-- minutes before the estimated pickup is sent once. This column records it
-- (claimed with a conditional UPDATE, so restarts, deploys and two servers
-- at once never send it twice). Additive and nullable: no row changes.
ALTER TABLE "ScheduledBooking" ADD COLUMN "pickupRemindedAt" TIMESTAMP(3);
