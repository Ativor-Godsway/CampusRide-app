import { Prisma } from "@prisma/client";
import { MOVING_OFFER_SECONDS } from "@rida/shared";

/**
 * Fill moving cars first is a HEAD START, never a hold (2026-12-02).
 *
 * The best moving car is offered a new Shared request first, with its usual
 * 20 s pop-up (MOVING_OFFER_SECONDS; Ride.movingHoldUntil is the end of that
 * pop-up, which the driver's app counts down to). Only the first
 * MOVING_HEAD_START_SECONDS of it are exclusive. Then the request is
 * broadcast to everyone else who can take it, while the moving car's pop-up
 * stays open: first to accept wins.
 *
 * The exclusive part is worked out from movingHoldUntil itself (it is always
 * set to the offer time + MOVING_OFFER_SECONDS), so no new column is needed:
 * exclusive while movingHoldUntil > now + (MOVING_OFFER_SECONDS −
 * MOVING_HEAD_START_SECONDS).
 */
export const MOVING_HEAD_START_SECONDS = 5;

/** Seconds of the moving car's pop-up left once its head start is over. */
const TAIL_SECONDS = Math.max(0, MOVING_OFFER_SECONDS - MOVING_HEAD_START_SECONDS);

/** A hold ending after this is still in its head start (exclusive to the moving car). */
export function headStartCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() + TAIL_SECONDS * 1000);
}

/** Whether this request is still in a moving car's head start (nobody else may see or take it). */
export function inHeadStart(ride: { movingHoldUntil: Date | null }, now: Date = new Date()): boolean {
  return ride.movingHoldUntil !== null && ride.movingHoldUntil > headStartCutoff(now);
}

/** SQL: true when the request is NOT in a head start (column of the "Ride" row aliased `alias`). */
export function notInHeadStartSql(alias?: string): Prisma.Sql {
  const col = Prisma.raw(alias ? `${alias}."movingHoldUntil"` : `"movingHoldUntil"`);
  return Prisma.sql`(${col} IS NULL OR ${col} <= now() + make_interval(secs => ${TAIL_SECONDS}))`;
}

/** Prisma: not in a moving car's head start. */
export function notInHeadStartWhere(now: Date = new Date()): Prisma.RideWhereInput {
  return { OR: [{ movingHoldUntil: null }, { movingHoldUntil: { lte: headStartCutoff(now) } }] };
}
