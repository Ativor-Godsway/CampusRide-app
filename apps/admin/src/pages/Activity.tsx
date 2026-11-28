import { useEffect, useState } from "react";
import { getActivity, type ActivityKind, type ActivityRow } from "../api";
import { useToken } from "../auth";
import { Chip } from "../components/Chip";
import { DataTable, type Column } from "../components/DataTable";
import { useRouter } from "../lib/router";
import { dayAndTime, isoDay } from "../lib/time";
import { usePolled } from "../lib/usePolled";
import { Freshness, Page, Section } from "../shell/Page";

const KINDS: Array<{ value: ActivityKind | ""; label: string }> = [
  { value: "", label: "Everything" },
  { value: "logins", label: "Sign-ins and sign-outs" },
  { value: "pages", label: "Pages viewed" },
  { value: "files", label: "Files opened" },
  { value: "finance", label: "Finance entries" },
  { value: "users", label: "Portal user changes" },
  { value: "actions", label: "Other admin changes" },
];

const LABELS: Record<string, string> = {
  "admin.login.success": "Signed in",
  "admin.login.failure": "Sign-in refused",
  "admin.login.code_sent": "Sign-in code sent",
  "admin.logout": "Signed out",
  "portal.login.success": "Signed in",
  "portal.login.failure": "Sign-in refused",
  "portal.logout": "Signed out",
  "portal.session.ended": "Session ended",
  "page.view": "Opened a page",
  "file.open": "Opened a file",
  "file.download": "Downloaded a file",
  "finance.entry.create": "Submitted a finance entry",
  "finance.account.create": "Added a finance account",
  "finance.alerts.update": "Changed finance alert recipients",
  "finance.alert.sent": "Finance alert texts",
  "portal_user.create": "Created a portal user",
  "portal_user.password": "Set a portal user's password",
  "portal_user.disable": "Turned a portal user off",
  "portal_user.enable": "Turned a portal user on",
  "portal_user.sign_out": "Signed a portal user out everywhere",
  "admin.sign_out_everywhere": "Signed out everywhere",
  "admin.request": "Changed something",
};

const REASONS: Record<string, string> = {
  bad_password: "wrong password",
  no_account: "no such account",
  disabled: "account turned off",
  rate_limited: "too many tries",
  expired: "30 days unused",
  bad_code: "wrong code",
  code_expired: "code expired",
};

/** What happened, in words. */
export function activityLabel(action: string): string {
  return LABELS[action] ?? action.replace(/[._]/g, " ");
}

/** "Chrome on Mac", "Safari on iPhone": enough to tell devices apart. */
export function deviceLabel(ua: string | null): string {
  if (!ua) return "—";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

function details(r: ActivityRow): string {
  if (r.action === "page.view") return r.target;
  if (r.action.startsWith("file.")) return `${r.reason ?? "file"}${r.entrySeq ? ` (entry #${r.entrySeq})` : ""}`;
  if (r.action.startsWith("portal_user.")) return r.reason ?? r.targetPerson ?? "";
  if (r.reason && REASONS[r.reason]) return REASONS[r.reason]!;
  if (r.action.includes("login.failure") && !r.reason) return "";
  return r.reason ?? "";
}

const ROLE_WORDS: Record<string, string> = { ADMIN: "Admin", FINANCE: "Finance", INVESTOR: "Investor" };

const COLUMNS: Column<ActivityRow>[] = [
  { key: "at", header: "When", render: (r) => dayAndTime(r.at) },
  {
    key: "who",
    header: "Who",
    render: (r) => (
      <span>
        {r.actor.name} {r.actor.role && ROLE_WORDS[r.actor.role] ? <span className="muted small">· {ROLE_WORDS[r.actor.role]}</span> : null}
      </span>
    ),
  },
  {
    key: "what",
    header: "What",
    render: (r) => (r.action.endsWith("failure") || (r.reason ?? "").includes("MISMATCH") ? <Chip tone="red">{activityLabel(r.action)}</Chip> : activityLabel(r.action)),
  },
  { key: "details", header: "Details", render: (r) => <span className="muted small">{details(r)}</span> },
  { key: "ip", header: "IP", render: (r) => r.ip ?? "—", phoneHidden: true },
  { key: "device", header: "Device", render: (r) => <span title={r.userAgent ?? undefined}>{deviceLabel(r.userAgent)}</span>, phoneHidden: true },
];

/**
 * The activity log (admins only): every sign-in (right or wrong), sign-out,
 * page viewed, file opened or downloaded, finance entry, portal-user change
 * and admin change, with who, when, the IP address and the device. By
 * person, by date range and by kind.
 */
export function ActivityPage() {
  const token = useToken();
  const { search, setParams } = useRouter();
  const actor = search.get("actor") ?? "";
  const kind = (search.get("kind") ?? "") as ActivityKind | "";
  const fromDay = search.get("from") ?? "";
  const toDay = search.get("to") ?? "";
  const query = new URLSearchParams();
  if (actor) query.set("actor", actor);
  if (kind) query.set("kind", kind);
  if (fromDay) query.set("from", `${fromDay}T00:00:00.000Z`);
  if (toDay) query.set("to", new Date(Date.parse(`${toDay}T00:00:00.000Z`) + 86_400_000).toISOString());
  const q = query.toString();
  const page = usePolled(() => getActivity(token, q), q, undefined, "Loading the activity log");
  const [older, setOlder] = useState<{ rows: ActivityRow[]; next: string | null }>({ rows: [], next: null });
  useEffect(() => setOlder({ rows: [], next: null }), [q]);
  const next = older.rows.length ? older.next : (page.data?.nextBefore ?? null);

  async function loadOlder() {
    if (!next) return;
    const more = await getActivity(token, `${q ? `${q}&` : ""}before=${encodeURIComponent(next)}`);
    setOlder((o) => ({ rows: [...o.rows, ...more.rows], next: more.nextBefore }));
  }

  const rows = [...(page.data?.rows ?? []), ...older.rows];
  const today = isoDay(Date.now());

  return (
    <Page title="Activity log" subtitle="Who signed in, what they opened and what they changed. Admins only." controls={<Freshness updatedAt={page.updatedAt} onRefresh={page.refresh} loading={page.loading} />}>
      <div className="toolbar">
        <label className="field inline">
          <span>Person</span>
          <select value={actor} onChange={(e) => setParams({ actor: e.target.value || null }, { replace: true })}>
            <option value="">Everyone</option>
            {(page.data?.people ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({ROLE_WORDS[p.role] ?? p.role})
              </option>
            ))}
          </select>
        </label>
        <label className="field inline">
          <span>Kind</span>
          <select value={kind} onChange={(e) => setParams({ kind: e.target.value || null }, { replace: true })}>
            {KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field inline">
          <span>From</span>
          <input type="date" value={fromDay} max={today} onChange={(e) => setParams({ from: e.target.value || null }, { replace: true })} />
        </label>
        <label className="field inline">
          <span>To</span>
          <input type="date" value={toDay} max={today} onChange={(e) => setParams({ to: e.target.value || null }, { replace: true })} />
        </label>
      </div>
      <Section>
        <DataTable columns={COLUMNS} rows={rows} rowKey={(r) => r.id} pageSize={100} loading={page.loading && !page.data} error={page.error} onRetry={page.refresh} empty="Nothing recorded for this choice." />
        {next ? (
          <button type="button" className="tonal-button" onClick={() => void loadOlder()}>
            Show older
          </button>
        ) : null}
      </Section>
    </Page>
  );
}
