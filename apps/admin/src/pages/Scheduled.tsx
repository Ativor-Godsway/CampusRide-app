import { useCallback, useMemo } from "react";
import { scheduleClock } from "@rida/shared";
import {
  SCHEDULED_BOOKING_STATUSES,
  getScheduledCar,
  getScheduledDay,
  type ScheduledBookingDetail,
  type ScheduledBookingStatus,
  type ScheduledCarDetail,
  type ScheduledCarRow,
  type ScheduledDayBody,
} from "../api";
import { useToken } from "../auth";
import { Chip, type ChipTone } from "../components/Chip";
import { DataTable } from "../components/DataTable";
import { DetailDrawer } from "../components/DetailDrawer";
import { StatTile, TileRow } from "../components/StatTile";
import { Loaded } from "../components/States";
import { cedis, count } from "../lib/money";
import { useRouter, withParams } from "../lib/router";
import { useSiteRole } from "../lib/role";
import { usePolled } from "../lib/usePolled";
import { Collapsible } from "../components/Collapsible";
import { LAUNCH_FROM } from "../lib/period";
import { clock, dayAndTime, humanDay, isoDay } from "../lib/time";
import { Freshness, Page, Section } from "../shell/Page";

export const CAR_STATUS_WORDS: Record<ScheduledCarRow["status"], string> = {
  OPEN: "Waiting for a driver",
  ACCEPTED: "Driver confirmed",
  STARTED: "Became a trip",
  LIVE: "Converted to live",
  CANCELLED: "Cancelled",
};

export const LIVE_REASON_WORDS: Record<string, string> = {
  ONE_SEAT: "Only 1 seat booked",
  NO_DRIVER: "No driver in time",
  DRIVER_BUSY: "Driver still on a trip",
  LATE: "Past its time",
};

/** The status filter's words, in the order a booking goes through them. */
export const BOOKING_STATUS_WORDS: Record<ScheduledBookingStatus, string> = {
  WAITING: "Waiting for a driver",
  ACCEPTED: "Driver accepted",
  ON_THE_WAY: "Driver on the way",
  PICKED_UP: "Picked up",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  NO_SHOW: "No-show",
  LIVE: "Sent to live requests",
  NO_DRIVER: "No driver found",
};

const STATUS_TONE: Record<ScheduledBookingStatus, ChipTone> = {
  WAITING: "neutral",
  ACCEPTED: "green",
  ON_THE_WAY: "green",
  PICKED_UP: "green",
  COMPLETED: "dark",
  CANCELLED: "amber",
  NO_SHOW: "red",
  LIVE: "amber",
  NO_DRIVER: "red",
};

function carTone(status: ScheduledCarRow["status"]): ChipTone {
  return status === "LIVE" || status === "CANCELLED" ? "amber" : status === "OPEN" ? "neutral" : "green";
}

/** The cars of one day as table rows, one per car, in slot order (older servers). */
export function carRows(body: ScheduledDayBody): Array<ScheduledCarRow & { arriveBy: string }> {
  return body.slots.flatMap((s) => s.cars.map((c) => ({ ...c, arriveBy: s.arriveBy })));
}

/** "given back 2× · taken back 1×" (from the log), or null. */
export function handBackWords(c: Pick<ScheduledCarRow, "givenBack" | "takenBack">): string | null {
  const parts = [c.givenBack ? `given back ${c.givenBack}×` : null, c.takenBack ? `taken back ${c.takenBack}×` : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** Today, tomorrow and yesterday as "YYYY-MM-DD" (Accra = UTC). */
export function dayKeys(now: number = Date.now()): { today: string; tomorrow: string; yesterday: string } {
  const day = 24 * 60 * 60_000;
  return { today: isoDay(now), tomorrow: isoDay(now + day), yesterday: isoDay(now - day) };
}

/** "Today", "Tomorrow", "Yesterday", "Mon 23 Nov". */
export function dayTitle(day: string, now: number = Date.now()): string {
  return day === dayKeys(now).tomorrow ? "Tomorrow" : humanDay(day, now);
}

function norm(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/** A phone number's digits without the country code or the leading 0 ("024 123" finds "+23324123…"). */
function phoneDigits(text: string): string {
  const digits = text.replace(/\D/g, "");
  return digits.startsWith("233") ? digits.slice(3) : digits.startsWith("0") ? digits.slice(1) : digits;
}

/** A booking matches a search on its rider's name or phone, or its car's driver's (and a live request's driver). */
function matches(car: ScheduledCarDetail, b: ScheduledBookingDetail, q: string): boolean {
  const people = [b.rider, b.liveDriver, car.driver].filter((p): p is NonNullable<typeof p> => Boolean(p));
  const words = norm(q);
  const digits = phoneDigits(q);
  return people.some((p) => norm(p.name).includes(words) || (digits.length >= 3 && phoneDigits(p.phone).includes(digits)));
}

/**
 * The cars to show: those with at least one booking of the chosen status
 * that matches the search. A shown car keeps ALL its riders, so who shares
 * with whom stays visible; the matching ones are flagged (`hits`).
 */
export function filterCars(
  cars: readonly ScheduledCarDetail[],
  filter: { status: ScheduledBookingStatus | null; q: string },
): Array<{ car: ScheduledCarDetail; hits: Set<string> }> {
  const out: Array<{ car: ScheduledCarDetail; hits: Set<string> }> = [];
  for (const car of cars) {
    const hits = new Set(
      car.bookings.filter((b) => (!filter.status || b.status === filter.status) && (!filter.q.trim() || matches(car, b, filter.q))).map((b) => b.id),
    );
    if (hits.size > 0) out.push({ car, hits });
  }
  return out;
}

/** The car's one line: "Arrive by 9:00 AM · pickup ~8:44 AM · 3 seats · GH₵21". */
export function carHeadline(car: Pick<ScheduledCarDetail, "arriveBy" | "pickupAround" | "seats" | "pricePesewas">): string {
  return [`Arrive by ${scheduleClock(car.arriveBy)}`, car.pickupAround ? `pickup ~${scheduleClock(car.pickupAround)}` : null, `${car.seats} ${car.seats === 1 ? "seat" : "seats"}`, cedis(car.pricePesewas)]
    .filter(Boolean)
    .join(" · ");
}

function Person({ person }: { person: { name: string; phone: string } }) {
  return (
    <span>
      <strong>{person.name}</strong>
      {person.phone ? (
        <>
          {" "}
          <a className="muted small" href={`tel:${person.phone}`}>
            {person.phone}
          </a>
        </>
      ) : null}
    </span>
  );
}

function CarDriverLine({ car }: { car: ScheduledCarDetail }) {
  const back = handBackWords(car);
  return (
    <p className="muted small">
      {car.driver ? (
        <>
          Driver <Person person={car.driver} />
          {car.acceptedAt ? ` · accepted ${dayAndTime(car.acceptedAt)}` : ""}
        </>
      ) : car.acceptedAt ? (
        `Accepted ${dayAndTime(car.acceptedAt)}`
      ) : (
        "No driver yet"
      )}
      {back ? ` · ${back}` : ""}
      {car.liveReason ? ` · ${LIVE_REASON_WORDS[car.liveReason] ?? car.liveReason}` : ""}
    </p>
  );
}

/** One car: its line, its driver, and its riders (who shares with whom). Click to open the details and timeline. */
function CarCard({ car, hits, filtered, onOpen }: { car: ScheduledCarDetail; hits: Set<string>; filtered: boolean; onOpen: () => void }) {
  return (
    <section className="card scheduled-car" data-testid={`scheduled-car-${car.id}`}>
      <div className="card-head">
        <h3>
          <button type="button" className="text-button" onClick={onOpen} aria-label={`Open the ${scheduleClock(car.arriveBy)} car's details`}>
            {carHeadline(car)}
          </button>
        </h3>
        <div className="card-actions">
          <Chip tone={carTone(car.status)}>{car.statusLabel}</Chip>
        </div>
      </div>
      <CarDriverLine car={car} />
      <div className="table-scroll">
        <table className="mini-table">
          <thead>
            <tr>
              <th scope="col">Rider</th>
              <th scope="col">Booked</th>
              <th scope="col">From → to</th>
              <th scope="col" className="right">
                Seats · price
              </th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {car.bookings.map((b) => (
              <tr key={b.id} className={filtered && hits.has(b.id) ? "row-hit" : undefined} onClick={onOpen} style={{ cursor: "pointer" }}>
                <td>{b.rider ? <Person person={b.rider} /> : b.riderLabel}</td>
                <td className="num">{dayAndTime(b.bookedAt)}</td>
                <td>
                  {b.from} → {b.to}
                </td>
                <td className="num right">
                  {b.seats} · {cedis(b.pricePesewas)}
                </td>
                <td>
                  <Chip tone={STATUS_TONE[b.status]}>{b.statusLabel}</Chip>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** A car in full: the driver, every rider with everything about their booking, and the timeline. */
function CarDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const token = useToken();
  const data = usePolled(() => getScheduledCar(token, id), id, undefined, "Loading the scheduled car");
  return (
    <DetailDrawer title="Scheduled car" subtitle={data.data ? `${dayTitle(isoDay(data.data.car.arriveBy))} · ${carHeadline(data.data.car)}` : undefined} onClose={onClose} wide>
      <Loaded {...data} onRetry={data.refresh}>
        {({ car, timeline }) => (
          <div className="stack">
            <p>
              <Chip tone={carTone(car.status)}>{car.statusLabel}</Chip>
            </p>
            <CarDriverLine car={car} />
            <h3>Riders in this car</h3>
            {car.bookings.map((b) => (
              <div key={b.id} className="scheduled-rider">
                <p>
                  {b.rider ? <Person person={b.rider} /> : <strong>{b.riderLabel}</strong>} <Chip tone={STATUS_TONE[b.status]}>{b.statusLabel}</Chip>
                </p>
                <dl className="facts">
                  <dt>Booked</dt>
                  <dd>{dayAndTime(b.bookedAt)}</dd>
                  <dt>Arrive by</dt>
                  <dd>{scheduleClock(b.arriveBy)}</dd>
                  <dt>Pickup around</dt>
                  <dd>{car.pickupAround ? scheduleClock(car.pickupAround) : "—"}</dd>
                  <dt>From → to</dt>
                  <dd>
                    {b.from} → {b.to}
                  </dd>
                  <dt>Seats · price</dt>
                  <dd>
                    {b.seats} · {cedis(b.pricePesewas)}
                  </dd>
                  {b.cancelledAt ? (
                    <>
                      <dt>Cancelled</dt>
                      <dd>
                        {dayAndTime(b.cancelledAt)}
                        {b.cancelReason ? ` · ${b.cancelReason}` : ""}
                        {b.lateCancel ? " · late (strike)" : " · free"}
                        {b.cancelNote ? <span className="muted"> · &ldquo;{b.cancelNote}&rdquo;</span> : null}
                      </dd>
                    </>
                  ) : null}
                  {b.pickedUpAt ? (
                    <>
                      <dt>Picked up</dt>
                      <dd>{dayAndTime(b.pickedUpAt)}</dd>
                    </>
                  ) : null}
                  {b.droppedOffAt ? (
                    <>
                      <dt>Dropped off</dt>
                      <dd>{dayAndTime(b.droppedOffAt)}</dd>
                    </>
                  ) : null}
                  {b.liveDriver ? (
                    <>
                      <dt>Live request driver</dt>
                      <dd>
                        <Person person={b.liveDriver} />
                      </dd>
                    </>
                  ) : null}
                </dl>
              </div>
            ))}
            <h3>What happened</h3>
            {timeline.length === 0 ? (
              <p className="muted">Nothing recorded yet.</p>
            ) : (
              <ol className="timeline">
                {timeline.map((t, i) => (
                  <li key={i}>
                    <span className="num muted">{`${humanDay(t.at)} ${clock(t.at)}`}</span>
                    <span>{t.what}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </Loaded>
    </DetailDrawer>
  );
}

/** Earlier days since launch with any scheduled activity, newest first (no rows of zeros). */
export function historyDays(d: Pick<ScheduledDayBody, "recent" | "day">): ScheduledDayBody["recent"] {
  return [...d.recent]
    .filter((r) => r.day >= LAUNCH_DAY && r.day !== d.day && (r.bookings > 0 || r.cars > 0 || r.started > 0 || r.toLive > 0 || r.noShows > 0 || r.strikes > 0))
    .sort((a, b) => (a.day < b.day ? 1 : -1));
}

const LAUNCH_DAY = LAUNCH_FROM.toISOString().slice(0, 10);

/**
 * Scheduled rides (2026-11-30): Today / Tomorrow / any past day, filtered by
 * status and searched by rider or driver (name or phone). Each car with its
 * riders, so who shares with whom is plain: rider (name and phone for
 * admins), when they booked, from → to, seats and price, status (with the
 * cancel reason). The car's line: arrive-by, estimated pickup, the driver
 * and when they accepted, give-backs and take-backs. A click opens the car
 * with its full timeline. The investor sees "Rider 1" and no phone numbers
 * (the server sends none: /investor/scheduled) and no search.
 */
export function ScheduledPage() {
  const token = useToken();
  const role = useSiteRole();
  const { path, search, navigate } = useRouter();
  const keys = dayKeys();
  const day = search.get("day") || keys.today;
  const status = (SCHEDULED_BOOKING_STATUSES as readonly string[]).includes(search.get("status") ?? "") ? (search.get("status") as ScheduledBookingStatus) : null;
  const q = search.get("q") ?? "";
  const carId = search.get("car");
  const data = usePolled(() => getScheduledDay(token, day), day, undefined, "Loading scheduled rides");
  const set = useCallback((params: Record<string, string | null>) => navigate(withParams(path, search, params)), [navigate, path, search]);
  const shown = useMemo(() => filterCars(data.data?.cars ?? [], { status, q }), [data.data, status, q]);
  const canSearch = role === "ADMIN";

  return (
    <Page title="Scheduled rides" subtitle={dayTitle(day)} controls={<Freshness updatedAt={data.updatedAt} onRefresh={data.refresh} loading={data.loading} />}>
      <div className="toolbar">
        <div className="segmented" role="tablist" aria-label="Day">
          {(
            [
              [keys.today, "Today"],
              [keys.tomorrow, "Tomorrow"],
            ] as const
          ).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={day === key} className={day === key ? "seg active" : "seg"} onClick={() => set({ day: key === keys.today ? null : key, car: null })}>
              {label}
            </button>
          ))}
        </div>
        <label className="field">
          <span>Another day</span>
          <input type="date" value={day} onChange={(e) => set({ day: e.target.value || null, car: null })} />
        </label>
        <label className="field">
          <span>Status</span>
          <select value={status ?? ""} onChange={(e) => set({ status: e.target.value || null })}>
            <option value="">All</option>
            {SCHEDULED_BOOKING_STATUSES.map((s) => (
              <option key={s} value={s}>
                {BOOKING_STATUS_WORDS[s]}
              </option>
            ))}
          </select>
        </label>
        {canSearch ? (
          <label className="field">
            <span>Search rider or driver</span>
            <input type="search" placeholder="Name or phone" value={q} onChange={(e) => set({ q: e.target.value || null })} />
          </label>
        ) : null}
      </div>
      <Loaded {...data} onRetry={data.refresh}>
        {(d) => (
          <>
            <TileRow>
              <StatTile label="Bookings" value={count(d.totals.bookings)} note={`${count(d.totals.seats)} seats, ${count(d.totals.cancels)} cancelled`} />
              <StatTile label="Cars" value={count(d.totals.cars)} note={`${count(d.totals.accepted)} accepted by a driver`} />
              <StatTile label="Became trips" value={count(d.totals.started)} />
              <StatTile label="Converted to live" value={count(d.totals.toLive)} note={`${count(d.totals.carsToLive)} cars`} noteTone={d.totals.toLive > 0 ? "warn" : undefined} />
              <StatTile label="No-shows" value={count(d.totals.noShows)} noteTone={d.totals.noShows > 0 ? "bad" : undefined} note={`${count(d.totals.lateCancels)} late cancels`} />
              <StatTile label="Strikes" value={count(d.totals.strikes)} note={`${count(d.totals.blockedRiders)} riders can't schedule now`} />
            </TileRow>
            <Section title={`${dayTitle(d.day)}: cars and riders`}>
              {(d.cars ?? []).length === 0 ? (
                <p className="muted">No scheduled rides this day.</p>
              ) : shown.length === 0 ? (
                <p className="muted">No bookings match. Try another status or search.</p>
              ) : (
                <div className="stack">
                  {shown.map(({ car, hits }) => (
                    <CarCard key={car.id} car={car} hits={hits} filtered={Boolean(status || q.trim())} onOpen={() => set({ car: car.id })} />
                  ))}
                </div>
              )}
            </Section>
            <Collapsible
              id="scheduled.history"
              title="Past days"
              hint="Earlier days since launch that had scheduled bookings (days with nothing are left out). Pick one to see its cars and riders."
              aside={`${historyDays(d).length} ${historyDays(d).length === 1 ? "day" : "days"}`}
            >
              <DataTable
                columns={[
                  { key: "day", header: "Day", render: (r) => humanDay(r.day), sortValue: (r) => r.day },
                  { key: "b", header: "Bookings", render: (r) => <span className="num">{r.bookings}</span>, align: "right" },
                  { key: "s", header: "Seats", render: (r) => <span className="num">{r.seats}</span>, align: "right" },
                  { key: "c", header: "Cars", render: (r) => <span className="num">{r.cars}</span>, align: "right", phoneHidden: true },
                  { key: "t", header: "Trips", render: (r) => <span className="num">{r.started}</span>, align: "right" },
                  { key: "l", header: "To live", render: (r) => <span className="num">{r.toLive}</span>, align: "right" },
                  { key: "n", header: "No-shows", render: (r) => <span className="num">{r.noShows}</span>, align: "right", phoneHidden: true },
                  { key: "k", header: "Strikes", render: (r) => <span className="num">{r.strikes}</span>, align: "right", phoneHidden: true },
                ]}
                rows={historyDays(d)}
                rowKey={(r) => r.day}
                onRowClick={(r) => set({ day: r.day, car: null })}
                rowLabel={(r) => r.day}
                empty="No scheduled bookings on earlier days yet."
              />
            </Collapsible>
          </>
        )}
      </Loaded>
      {carId ? <CarDrawer id={carId} onClose={() => set({ car: null })} /> : null}
    </Page>
  );
}
