import { getRequestsFeed, type FeedRow, type FeedStatus } from "../api";
import { useToken } from "../auth";
import { Chip, type ChipTone } from "../components/Chip";
import { DataTable, type Column } from "../components/DataTable";
import { StatTile, TileRow } from "../components/StatTile";
import { Loaded } from "../components/States";
import { cedis, count } from "../lib/money";
import { useRouter } from "../lib/router";
import { clock, isoDay, longDay } from "../lib/time";
import { usePolled } from "../lib/usePolled";
import { Freshness, Page, Section } from "../shell/Page";

/** The feed refreshes itself this often while the tab is open. */
export const FEED_REFRESH_MS = 15_000;

const TONES: Record<FeedStatus, ChipTone> = {
  searching: "amber",
  accepted: "neutral",
  picked_up: "dark",
  completed: "green",
  cancelled_rider: "red",
  cancelled_driver: "red",
  cancelled_admin: "red",
  no_driver: "red",
};

/** "Accepted 10:42 · Picked up 10:49 · Completed 11:02". */
export function stageLine(r: FeedRow): string {
  const t = r.times;
  const parts: Array<[string, string | null]> = [
    ["Accepted", t.accepted],
    ["Driver arrived", t.driverArrived],
    ["Picked up", t.pickedUp],
    ["Completed", t.completed],
    ["Cancelled", t.cancelled],
    ["No driver found", t.noDriver],
  ];
  return parts
    .filter(([, at]) => at)
    .map(([label, at]) => `${label} ${clock(at!)}`)
    .join(" · ");
}

const COLUMNS: Column<FeedRow>[] = [
  { key: "time", header: "Time", render: (r) => clock(r.requestedAt), sortValue: (r) => r.requestedAt },
  {
    key: "route",
    header: "Pickup → drop-off",
    render: (r) => (
      <span>
        {r.pickup} → {r.dropoff}
      </span>
    ),
  },
  { key: "type", header: "Ride", render: (r) => `${r.type === "LONE" ? "Ride alone" : "Shared"}${r.booking === "SCHEDULED" ? " · booked ahead" : ""}`, phoneHidden: true },
  { key: "seats", header: "Seats", render: (r) => r.seats, align: "right", sortValue: (r) => r.seats },
  { key: "fare", header: "Fare", render: (r) => (r.farePesewas === null ? "—" : `${cedis(r.farePesewas)}${r.fareFinal ? "" : " quoted"}`), align: "right", sortValue: (r) => r.farePesewas },
  { key: "status", header: "What happened", render: (r) => <Chip tone={TONES[r.status]}>{r.statusLabel}</Chip>, sortValue: (r) => r.status },
  { key: "driver", header: "Driver", render: (r) => r.driver ?? "—", phoneHidden: true },
  { key: "stages", header: "When", render: (r) => <span className="muted small">{stageLine(r) || "Still searching"}</span> },
];

/**
 * The investor's live requests feed: every request of one day, where from
 * and to, seats, fare, ride type, what happened and when. Nothing personal
 * (the server never sends it); drivers are "Driver 1", "Driver 2"… Refreshes
 * itself every 15 seconds.
 */
export function RequestsFeedPage() {
  const token = useToken();
  const { search, setParams } = useRouter();
  const today = isoDay(Date.now());
  const day = search.get("day") ?? today;
  const status = (search.get("status") ?? "") as FeedStatus | "";
  const feed = usePolled(() => getRequestsFeed(token, day, status), `${day}|${status}`, FEED_REFRESH_MS, "Loading the requests");

  return (
    <Page
      title="Requests"
      subtitle={`${day === today ? "Today" : longDay(`${day}T12:00:00Z`)} · updates every 15 seconds · nothing personal is shown`}
      controls={<Freshness updatedAt={feed.updatedAt} onRefresh={feed.refresh} loading={feed.loading} />}
    >
      <div className="toolbar">
        <label className="field inline">
          <span>Day</span>
          <input type="date" value={day} max={today} onChange={(e) => setParams({ day: e.target.value && e.target.value !== today ? e.target.value : null }, { replace: true })} />
        </label>
        <label className="field inline">
          <span>What happened</span>
          <select value={status} onChange={(e) => setParams({ status: e.target.value || null }, { replace: true })}>
            <option value="">Everything</option>
            {(feed.data?.statuses ?? []).map((s) => (
              <option key={s.status} value={s.status}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Loaded {...feed} onRetry={feed.refresh} what="Loading the requests…">
        {(f) => (
          <>
            <TileRow>
              <StatTile label="Requests" value={count(f.total)} />
              <StatTile label="Completed" value={count(f.counts.completed)} />
              <StatTile label="On the way / on a trip" value={count(f.counts.accepted + f.counts.picked_up)} note={f.counts.searching ? `${f.counts.searching} searching now` : undefined} />
              <StatTile label="No driver found" value={count(f.counts.no_driver)} noteTone={f.counts.no_driver ? "warn" : undefined} />
              <StatTile label="Cancelled" value={count(f.counts.cancelled_rider + f.counts.cancelled_driver + f.counts.cancelled_admin)} note={`${f.counts.cancelled_rider} by riders · ${f.counts.cancelled_driver} by drivers`} />
            </TileRow>
            <Section>
              <DataTable columns={COLUMNS} rows={f.requests} rowKey={(r) => r.ref} pageSize={50} empty={status ? "No requests like that on this day." : "No requests on this day yet."} />
            </Section>
          </>
        )}
      </Loaded>
    </Page>
  );
}
