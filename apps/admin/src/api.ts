/**
 * Thin fetch wrapper around the CampusRide API. Deliberately tiny — the admin
 * app hits a handful of endpoints and adding a data-fetching library would be
 * more moving parts than the whole screen count justifies.
 */

import {
  rateLimitMessage,
  type BroadcastAudience,
  type BroadcastKind,
  type DayHours,
  type ServiceOverrideMode,
  type ServiceStatus,
  type BonusTier,
  type DistancePricing,
} from "@rida/shared";
import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";

import { investorMaskingOn, maskPayload } from "./lib/investor";
import { logDetail } from "./lib/log";

const API_URL = (import.meta.env.VITE_API_URL ?? "http://localhost:3000").replace(/\/$/, "");

/**
 * Where the analytics pages (Overview, Supply & demand, Cancellations) read
 * from: the admin routes, or for the investor the /investor routes, which
 * give the same numbers with nothing personal. App.tsx sets it by role.
 */
let analyticsBase: "/admin" | "/investor" = "/admin";
export function setAnalyticsBase(base: "/admin" | "/investor"): void {
  analyticsBase = base;
}

/** GET with the session token (the dashboard's many reads). */
function get<T>(token: string, path: string): Promise<T> {
  return request<T>(path, {}, token);
}

function post<T>(token: string, path: string, body: unknown = {}): Promise<T> {
  return request<T>(path, { method: "POST", body: JSON.stringify(body) }, token);
}

/** What a request that got no answer at all says to the person. The details go to the console. */
export function noAnswerMessage(method: string, path: string): string {
  logDetail(`No answer for ${method.toUpperCase()} ${path.split("?")[0]} (offline, or the browser blocked it)`);
  return OFFLINE_TEXT;
}

export const OFFLINE_TEXT = "We can't reach CampusRide right now. Check your connection and try again.";
export const GENERIC_TEXT = "Something went wrong. Please try again.";
export const SIGNED_OUT_TEXT = "Please sign in again.";

/**
 * A server sentence that is fine to show a person: our own plain-English
 * answers ("Upload at least one receipt."). Anything that looks technical
 * (field names, codes, "ISO", brackets) is not.
 */
export function readableServerText(text: string): boolean {
  return (
    text.length > 0 &&
    text.length <= 200 &&
    /^[A-Z"“]/.test(text) &&
    /[.!?]$/.test(text) &&
    !/[_{}<>[\]=]|\b(ISO|HTTP|API|JSON|null|undefined|id|ids|token|schema|required|must be|Prisma|Error)\b/.test(text)
  );
}

/**
 * The words a person sees when a request fails: short, kind, and saying what
 * to do next. Never a status code or a raw server message; those go to the
 * console. `fallback` is used when there's nothing more specific to say.
 */
export function friendlyError(err: unknown, fallback: string = GENERIC_TEXT): string {
  if (err instanceof ApiError) {
    if (err.status > 0) logDetail(`[api] ${err.status}${err.code ? ` ${err.code}` : ""}: ${err.message}`);
    if (err.status === 0) return OFFLINE_TEXT;
    if (err.status === 429) return err.retryAfterSeconds && err.retryAfterSeconds > 90 ? `Too many tries. Please wait ${Math.ceil(err.retryAfterSeconds / 60)} minutes and try again.` : "Too many tries. Please wait a minute and try again.";
    if (err.status === 401) return SIGNED_OUT_TEXT;
    if (err.status === 403) return "You don't have access to this.";
    if (err.status === 404) return "We couldn't find that. It may have been removed.";
    if (err.status >= 500) return "Something went wrong on our side. Please try again in a moment.";
    if (readableServerText(err.message)) return err.message;
    return fallback;
  }
  if (err) logDetail("[api]", err);
  return fallback;
}

/**
 * What a section shows when its request fails. Loading: "We couldn't load
 * this. Please try again." Saving: the friendly reason, or "That didn't save.
 * Please try again." (`section` stays in the console, for whoever debugs it.)
 */
export function failureText(section: string, err: unknown, fallback?: string): string {
  const loading = /^Loading/i.test(section);
  const base = fallback ?? (loading ? "We couldn't load this. Please try again." : "That didn't save. Please try again.");
  if (err instanceof ApiError) logDetail(`[api] ${section}`);
  if (err instanceof ApiError && err.status >= 400 && err.status < 500 && ![401, 403, 404, 429].includes(err.status)) {
    return readableServerText(err.message) ? err.message : base;
  }
  const text = friendlyError(err, base);
  return text === GENERIC_TEXT ? base : text;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** On a 429: whole seconds until the API will accept the request again. */
    readonly retryAfterSeconds: number | null = null,
    /** The API's machine-readable reason, when it gave one (e.g. "ADMIN_SESSION_ENDED"). */
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Admin sessions (10-minute access tokens, renewed with the refresh token;
 * the session lasts 30 days from its last use — decided by the server). The signed-in
 * session registers these so a request that meets an expired access token
 * renews it once and retries, and a session the server won't renew signs the
 * site out.
 */
export interface SessionHooks {
  /** The tokens as stored now: another tab of the site may have renewed them. */
  current: () => { accessToken: string; refreshToken: string | null } | null;
  /** The new tokens, and the session's new end (30 days from now). */
  onRenewed: (tokens: { accessToken: string; refreshToken: string; sessionExpiresAt?: string }) => void;
  onEnded: (message: string) => void;
}

let sessionHooks: SessionHooks | null = null;
let renewing: Promise<string | null> | null = null;

export function setSessionHooks(hooks: SessionHooks | null): void {
  sessionHooks = hooks;
}

const RENEW_LOCK = "campusride.admin.renew";

/**
 * Runs `work` while no other tab of the site is renewing (Web Locks; every
 * browser the admin site supports has them). Without the API it just runs.
 * `navigator` itself may not exist outside a browser (Node 20 has none), so
 * it is looked up, never assumed.
 */
function inRenewLock<T>(work: () => Promise<T>): Promise<T> {
  const nav = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { locks?: { request(name: string, cb: () => Promise<T>): Promise<T> } });
  const locks = nav?.locks;
  return locks ? locks.request(RENEW_LOCK, work) : work();
}

/**
 * Renews the access token. One renewal at a time, across every tab (refresh
 * tokens are single-use); a tab that waited while another renewed just takes
 * the tokens it stored.
 *
 * Only one answer ends the session: the server saying the sign-in is over
 * (401 from /auth/refresh: signed out, signed out everywhere, account
 * removed, or 30 days unused). Anything else (offline, a deploy or restart,
 * a proxy's error page, too many tries, a renewal answer that never arrived)
 * keeps the session and tries again on the next request; the server honours
 * a renewal retried with the old token.
 */
function renewAccessToken(): Promise<string | null> {
  if (renewing) return renewing;
  const startedWith = sessionHooks?.current()?.refreshToken ?? null;
  renewing = inRenewLock(async () => {
    const now = sessionHooks?.current();
    if (!now?.refreshToken) return null;
    if (now.refreshToken !== startedWith) return now.accessToken;
    try {
      const tokens = await request<{ accessToken: string; refreshToken: string; sessionExpiresAt?: string }>("/auth/refresh", {
        method: "POST",
        body: JSON.stringify({ refreshToken: now.refreshToken }),
      });
      sessionHooks?.onRenewed(tokens);
      return tokens.accessToken;
    } catch (err) {
      if (sessionEndedAnswer(err)) {
        // Another tab may have renewed meanwhile: then this was a stale copy, not the end.
        const after = sessionHooks?.current();
        if (after?.refreshToken && after.refreshToken !== now.refreshToken) return after.accessToken;
        sessionHooks?.onEnded(SIGNED_OUT_TEXT);
        return null;
      }
      throw err;
    }
  }).finally(() => {
    renewing = null;
  });
  return renewing;
}

/** The server's answer to a renewal that means the sign-in is over (and nothing else does). */
export function sessionEndedAnswer(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

/**
 * Renews the session now, while someone is using the site (auth.tsx calls it
 * every few minutes of activity), so the access token is always fresh and
 * the 30 days count from the last use. Never throws.
 */
export async function keepSessionAlive(): Promise<void> {
  await renewAccessToken().catch(() => null);
}

/** Fired on window after every successful write to an /admin route (detail: { path }). */
export const ADMIN_SAVED_EVENT = "campusride:admin-saved";

async function request<T>(path: string, init: RequestInit = {}, token?: string, retried = false): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  // Marks the admin site to the API: only an allowed ADMIN account gets a
  // session here, and every sign-in attempt is recorded.
  headers.set("X-CampusRide-Client", "admin");
  if (token) headers.set("Authorization", `Bearer ${token}`);

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers });
  } catch {
    // No response at all. The browser doesn't say why: the request was
    // refused before it was sent (CORS, the site's CSP), or the connection
    // dropped. It doesn't mean the server is down — other requests may be
    // working — so name the request instead of guessing.
    throw new ApiError(noAnswerMessage(init.method ?? "GET", path), 0);
  }

  const text = await res.text();
  // A proxy's error page during a deploy isn't JSON: read it as "no details".
  let body: unknown = {};
  try {
    body = text ? (JSON.parse(text) as unknown) : {};
  } catch {
    body = {};
  }
  const code = typeof (body as { code?: unknown }).code === "string" ? ((body as { code: string }).code) : null;

  // A portal session (finance, investor) is renewed by the server on each
  // request; it is over only when the server says so with this code.
  if (res.status === 401 && token?.startsWith("crp_") && code === "PORTAL_SESSION_ENDED") {
    sessionHooks?.onEnded(SIGNED_OUT_TEXT);
  } else if (res.status === 401 && token && !token.startsWith("crp_") && !retried) {
    const renewed = await renewAccessToken();
    if (renewed) return request<T>(path, init, renewed, true);
  }

  if (res.status === 429) {
    // "Too many attempts. Try again in 3 minutes." — from the body, or the
    // Retry-After header if a proxy answered.
    const fromBody = (body as { retryAfterSeconds?: unknown }).retryAfterSeconds;
    const seconds =
      typeof fromBody === "number" && fromBody > 0 ? fromBody : Number(res.headers.get("retry-after")) || 60;
    // The API's own sentence when it sent one (it says which limit), else the generic one.
    const said = (body as { error?: unknown }).error;
    throw new ApiError(typeof said === "string" && said ? said : rateLimitMessage(seconds), 429, Math.ceil(seconds));
  }

  if (!res.ok) {
    const message =
      typeof body === "object" && body !== null && "error" in body
        ? String((body as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new ApiError(message, res.status, null, code);
  }

  // A change was saved (any write to /admin/…): Settings closes its editor and shows "Saved".
  const method = (init.method ?? "GET").toUpperCase();
  if (method !== "GET" && path.startsWith("/admin") && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ADMIN_SAVED_EVENT, { detail: { path } }));
  }

  // Investor view: people's names, phones and plates never reach a page.
  if (investorMaskingOn() && path.startsWith("/admin")) return maskPayload(body) as T;
  return body as T;
}

// ── Auth (the SAME endpoints the rider/driver apps use) ─────────────────────

export interface AuthUser {
  id: string;
  name: string;
  phone: string;
  role: "RIDER" | "DRIVER" | "ADMIN" | "FINANCE" | "INVESTOR";
}

export interface LoginResult {
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
  /** When this admin session ends whatever happens (ISO time). */
  sessionExpiresAt?: string;
}

/**
 * Whether the API is the STAGING server: its /health says `staging: true`
 * (only a staging server that passes its checks does). Any failure: no.
 */
export async function serverIsStaging(): Promise<boolean> {
  try {
    const res = await fetch(`${API_URL}/health`);
    const body = (await res.json()) as { staging?: unknown };
    return res.ok && body.staging === true;
  } catch {
    return false;
  }
}

export function requestOtp(phone: string): Promise<{ ok: true }> {
  return request("/auth/request-otp", {
    method: "POST",
    body: JSON.stringify({ phone, purpose: "LOGIN" }),
  });
}

export function verifyOtp(phone: string, code: string): Promise<{ verifiedToken: string }> {
  return request("/auth/verify-otp", {
    method: "POST",
    body: JSON.stringify({ phone, code, purpose: "LOGIN" }),
  });
}

export function login(phone: string, verifiedToken: string): Promise<LoginResult> {
  return request("/auth/login", {
    method: "POST",
    body: JSON.stringify({ phone, verifiedToken }),
  });
}

/** Ends the session on the server too. Best effort: signing out never waits on it. */
export function logout(refreshToken: string): Promise<unknown> {
  return request("/auth/logout", { method: "POST", body: JSON.stringify({ refreshToken }) }).catch(() => undefined);
}

// ── Admin ───────────────────────────────────────────────────────────────────

export interface PendingDriver {
  id: string;
  carMake: string | null;
  carModel: string | null;
  carColor: string | null;
  plate: string | null;
  photoUrl: string | null;
  isApproved: boolean;
  createdAt: string;
  user: { id: string; name: string; phone: string };
}

export function getPendingDrivers(token: string): Promise<{ drivers: PendingDriver[] }> {
  return request("/admin/drivers/pending", {}, token);
}

export function approveDriver(token: string, driverId: string): Promise<{ driver: PendingDriver }> {
  return request(`/admin/drivers/${driverId}/approve`, { method: "POST", body: "{}" }, token);
}

export function rejectDriver(
  token: string,
  driverId: string,
  reason: string,
): Promise<{ driver: PendingDriver }> {
  return request(
    `/admin/drivers/${driverId}/reject`,
    { method: "POST", body: JSON.stringify(reason ? { reason } : {}) },
    token,
  );
}

// ── Campus places ───────────────────────────────────────────────────────────

export type PlaceCategory = "HALL" | "HOSTEL" | "FACULTY" | "GATE" | "FOOD" | "LANDMARK" | "OTHER";

export interface AdminPlace {
  id: string;
  name: string;
  aliases: string[];
  latitude: number;
  longitude: number;
  category: PlaceCategory;
  zoneId: string;
  isActive: boolean;
  /** "osm:way/…" for seeded places, null for ones added here. */
  source: string | null;
  updatedAt: string;
  zone: { name: string };
}

export interface PlaceInput {
  name?: string;
  aliases?: string[];
  latitude?: number;
  longitude?: number;
  category?: PlaceCategory;
  isActive?: boolean;
}

export function getPlaces(token: string, q = ""): Promise<{ places: AdminPlace[] }> {
  return request(`/admin/places${q ? `?q=${encodeURIComponent(q)}` : ""}`, {}, token);
}

export function createPlace(token: string, input: PlaceInput): Promise<{ place: AdminPlace }> {
  return request("/admin/places", { method: "POST", body: JSON.stringify(input) }, token);
}

export function updatePlace(token: string, id: string, input: PlaceInput): Promise<{ place: AdminPlace }> {
  return request(`/admin/places/${id}`, { method: "PATCH", body: JSON.stringify(input) }, token);
}

// ── Rate limits ─────────────────────────────────────────────────────────────

export interface PersonLimit {
  name: string;
  label: string;
  /** Counted against the number itself, or its account. */
  scope: "phone" | "account";
  used: number;
  max: number;
  windowSeconds: number;
  resetsInSeconds: number;
  blocked: boolean;
}

export interface RateLimitLookup {
  phone: string;
  account: { id: string; name: string; role: string } | null;
  limits: PersonLimit[];
}

export function getRateLimits(token: string, phone: string): Promise<RateLimitLookup> {
  return request(`/admin/rate-limits?phone=${encodeURIComponent(phone)}`, {}, token);
}

export function clearRateLimits(
  token: string,
  phone: string,
): Promise<{ phone: string; cleared: PersonLimit[] }> {
  return request("/admin/rate-limits/clear", { method: "POST", body: JSON.stringify({ phone }) }, token);
}

// ── Recent admin logins ─────────────────────────────────────────────────────

export interface AdminLoginEvent {
  id: string;
  at: string;
  /** "success", "failure" or "code_sent". */
  outcome: string;
  /** Why a failure failed, e.g. "bad_code", "not_admin". */
  reason: string | null;
  ip: string | null;
  userAgent: string | null;
  account: { id: string; name: string; role: string } | null;
  /** For an attempt with no account: the number, partly masked. */
  target: string | null;
}

export function getRecentLogins(token: string): Promise<{ logins: AdminLoginEvent[] }> {
  return request("/admin/audit/logins?limit=100", {}, token);
}

// ── Account deletion by email ───────────────────────────────────────────────

export interface DeletionLookup {
  phone: string;
  account: { id: string; name: string; role: "RIDER" | "DRIVER" | "ADMIN"; createdAt: string } | null;
  /** Why it can't be deleted right now, when it can't. */
  blocked: { reason: "admin" | "active_ride"; message: string; rideId?: string } | null;
}

export function lookUpForDeletion(token: string, phone: string): Promise<DeletionLookup> {
  return request(`/admin/account-deletion?phone=${encodeURIComponent(phone)}`, {}, token);
}

export function sendDeletionCode(
  token: string,
  phone: string,
): Promise<{ sent: true; phone: string; expiresInMinutes: number }> {
  return request("/admin/account-deletion/code", { method: "POST", body: JSON.stringify({ phone }) }, token);
}

export function verifyDeletionCode(
  token: string,
  phone: string,
  code: string,
): Promise<{ verified: true; confirmToken: string; expiresInMinutes: number }> {
  return request("/admin/account-deletion/verify", { method: "POST", body: JSON.stringify({ phone, code }) }, token);
}

export function deleteAccountByEmail(
  token: string,
  phone: string,
  confirmToken: string,
): Promise<{ deleted: true; role: string; erasedAfter: string }> {
  return request(
    "/admin/account-deletion/delete",
    { method: "POST", body: JSON.stringify({ phone, confirmToken }) },
    token,
  );
}

// ── Settings: launch mode and early access ──────────────────────────────────

export type LaunchMode = "OFF" | "COUNTDOWN" | "LIVE";

export interface LaunchStatus {
  /** In force now: a countdown whose launch time has passed is LIVE. */
  mode: LaunchMode;
  launchAt: string | null;
  serverTime: string;
}

export interface LaunchSettings {
  /** As last saved here. */
  setting: {
    mode: LaunchMode;
    launchAt: string | null;
    updatedAt: string | null;
    updatedBy: { id: string; name: string } | null;
  };
  status: LaunchStatus;
  /** Rider accounts with early access now. */
  earlyAccessRiders: number;
  /** "Send 'CampusRide is live!' when launch mode turns Live", and the send once it has gone out. */
  launchPush: LaunchPushState;
}

export interface LaunchPushState {
  enabled: boolean;
  sent: Broadcast | null;
}

export interface EarlyAccessLookup {
  phone: string;
  account: { id: string; name: string; role: "RIDER" | "DRIVER" | "ADMIN"; earlyAccessAt: string | null } | null;
}

export function getLaunchSettings(token: string): Promise<LaunchSettings> {
  return request("/admin/launch", {}, token);
}

export function saveLaunchMode(
  token: string,
  mode: LaunchMode,
  launchAt: string | null,
): Promise<{ status: LaunchStatus }> {
  return request("/admin/launch", { method: "PUT", body: JSON.stringify({ mode, launchAt }) }, token);
}

export function lookUpEarlyAccess(token: string, phone: string): Promise<EarlyAccessLookup> {
  return request(`/admin/early-access?phone=${encodeURIComponent(phone)}`, {}, token);
}

export function setEarlyAccess(token: string, phone: string, enabled: boolean): Promise<EarlyAccessLookup> {
  return request("/admin/early-access", { method: "POST", body: JSON.stringify({ phone, enabled }) }, token);
}

export function giveEarlyAccessToAllRiders(
  token: string,
): Promise<{ granted: number; earlyAccessRiders: number }> {
  return request("/admin/early-access/all-riders", { method: "POST", body: "{}" }, token);
}

export function setLaunchPush(token: string, enabled: boolean): Promise<{ launchPush: LaunchPushState }> {
  return request("/admin/launch/push", { method: "PUT", body: JSON.stringify({ enabled }) }, token);
}

// ── Service hours ───────────────────────────────────────────────────────────

export interface ServiceHoursSettings {
  setting: {
    /** 7 days, index 0 = Sunday; null = closed all day. */
    weekly: (DayHours | null)[];
    override: { mode: ServiceOverrideMode; until: string | null } | null;
    closedMessage: string | null;
    blockWhenNoDrivers: boolean;
    updatedAt: string | null;
    updatedBy: { id: string; name: string } | null;
  };
  status: ServiceStatus;
  /** "Open – closes at 5:00 PM", "Closed (manual) until tomorrow at 8:00 AM", … */
  stateLine: string;
  driversOnline: number;
  /** Riders waiting for "We're open!". */
  waiting: number;
}

export function getServiceHours(token: string): Promise<ServiceHoursSettings> {
  return request("/admin/service-hours", {}, token);
}

export function saveServiceHours(
  token: string,
  body: { weekly: (DayHours | null)[]; closedMessage: string | null; blockWhenNoDrivers: boolean },
): Promise<{ status: ServiceStatus }> {
  return request("/admin/service-hours", { method: "PUT", body: JSON.stringify(body) }, token);
}

/** "OPEN" (Open now), "CLOSED" (Close now), or null (back to the schedule). */
export function setServiceOverride(token: string, mode: ServiceOverrideMode | null): Promise<{ status: ServiceStatus }> {
  return request("/admin/service-hours/override", { method: "PUT", body: JSON.stringify({ mode }) }, token);
}

// ── Notifications ───────────────────────────────────────────────────────────

export interface Broadcast {
  id: string;
  kind: BroadcastKind;
  audienceLabel: string;
  /** One number and tests: the number, masked. */
  maskedPhone: string | null;
  title: string;
  body: string;
  status: "SENDING" | "SENT" | "FAILED" | "INTERRUPTED";
  devices: number;
  /** Accepted for delivery; a failure reported later (~15 minutes) moves to `failed`. */
  delivered: number;
  failed: number;
  createdAt: string;
  finishedAt: string | null;
  /** Null for the launch push (sent by the server). */
  sentBy: { id: string; name: string } | null;
}

export interface CapStatus {
  used: number;
  max: number;
}

export interface BroadcastHistory {
  broadcasts: Broadcast[];
  caps: { broadcast: CapStatus; direct: CapStatus };
}

export interface AudiencePreview {
  devices: number;
  recipient: { name: string; role: "RIDER" | "DRIVER"; maskedPhone: string } | null;
}

export interface TestSendResult {
  devices: number;
  delivered: number;
  failed: number;
  message: string;
}

export function getBroadcasts(token: string): Promise<BroadcastHistory> {
  return request("/admin/notifications", {}, token);
}

export function previewAudience(token: string, audience: BroadcastAudience, phone: string): Promise<AudiencePreview> {
  const query = new URLSearchParams({ audience, ...(audience === "PHONE" ? { phone } : {}) });
  return request(`/admin/notifications/audience?${query.toString()}`, {}, token);
}

export function sendBroadcast(
  token: string,
  input: { audience: BroadcastAudience; phone?: string; title: string; body: string },
): Promise<{ broadcast: Broadcast }> {
  return request("/admin/notifications", { method: "POST", body: JSON.stringify(input) }, token);
}

export function sendTestToMe(token: string, input: { title: string; body: string }): Promise<TestSendResult> {
  return request("/admin/notifications/test", { method: "POST", body: JSON.stringify(input) }, token);
}

// ── Passkeys (Face ID / Touch ID sign-in) ───────────────────────────────────

export interface Passkey {
  id: string;
  name: string;
  /** Synced to the admin's other devices (iCloud Keychain and the like). */
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

/**
 * Signs in with a passkey: the browser offers this site's passkeys (Face ID /
 * Touch ID), and the server starts an admin session for the account the
 * chosen one belongs to. Throws ApiError for a refusal; the browser's own
 * error (cancelled, no passkey) as it is.
 */
export async function signInWithPasskey(): Promise<LoginResult> {
  const { challengeId, options } = await request<{
    challengeId: string;
    options: PublicKeyCredentialRequestOptionsJSON;
  }>("/auth/passkey/options", { method: "POST", body: "{}" });
  const response = await startAuthentication({ optionsJSON: options });
  return request("/auth/passkey/login", { method: "POST", body: JSON.stringify({ challengeId, response }) });
}

export function getPasskeys(token: string): Promise<{ passkeys: Passkey[] }> {
  return request("/admin/passkeys", {}, token);
}

/** Adds a passkey on this device to the signed-in admin's account. */
export async function addPasskey(token: string, name: string): Promise<{ passkey: Passkey }> {
  const { challengeId, options } = await request<{
    challengeId: string;
    options: PublicKeyCredentialCreationOptionsJSON;
  }>("/admin/passkeys/options", { method: "POST", body: "{}" }, token);
  const response = await startRegistration({ optionsJSON: options });
  return request("/admin/passkeys", { method: "POST", body: JSON.stringify({ challengeId, response, name }) }, token);
}

export function removePasskey(token: string, id: string): Promise<{ removed: true }> {
  // An empty JSON body: request() always says it sends JSON, and the server refuses that with no body.
  return request(`/admin/passkeys/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" }, token);
}

// ── Dashboard v2 (routes/adminDashboard.ts, adminInsights.ts, adminPeople.ts) ──
// Every number follows docs/admin-metrics.md. Money is integer pesewas;
// times are ISO strings. Lists carry masked phones ("+233*****146").

export type LaunchModeName = "OFF" | "COUNTDOWN" | "LIVE";

export interface Summary {
  openSos: number;
  driversNeedingApproval: number;
  cashOutstandingPesewas: number;
  launchMode: LaunchModeName;
  database: "ok" | "down";
  generatedAt: string;
}

export const getSummary = (token: string) => get<Summary>(token, "/admin/summary");

export interface SearchResult {
  kind: "ride" | "rider" | "driver";
  id: string;
  title: string;
  subtitle: string;
}

export const search = (token: string, q: string) => get<{ results: SearchResult[] }>(token, `/admin/search?q=${encodeURIComponent(q)}`);

export interface RideRow {
  id: string;
  createdAt: string;
  completedAt: string | null;
  cancelledAt: string | null;
  status: string;
  /** Still going on (searching, a driver on the way, on the trip). Absent from older servers. */
  open?: boolean;
  type: "LONE" | "SHARED";
  source: string;
  paymentMethod: string;
  /** Booked ahead or live (redesign; absent from older servers). */
  booking?: "LIVE" | "SCHEDULED";
  /** How a driver took it: POPUP, LIST, BOARD, AUTO, or "next_trip" (a busy driver's queue). Absent from older servers. */
  acceptedVia?: string | null;
  /** Waiting as a busy driver's next trip. Absent from older servers. */
  nextTrip?: { driverId: string; driverName: string; queuedAt: string } | null;
  waitFeePesewas?: number;
  seats: number;
  fareTotal: number | null;
  fareFinal: boolean;
  rider: { id: string; name: string; maskedPhone: string | null };
  driver: { id: string; driverId: string | null; name: string; plate: string | null } | null;
  pickup: string;
  dropoff: string;
  pickupZone: { id: string; name: string };
  dropoffZone: { id: string; name: string };
  cancelReason: string | null;
  cancelledBy: "rider" | "driver" | "system" | null;
  riderCancelReason: string | null;
  riderCancelReasonLabel: string | null;
  riderCancelNote: string | null;
  riderCancelFlagged: boolean;
}

export interface Overview {
  generatedAt: string;
  requests: { count: number; previousCount: number; gotDriver: number };
  completed: { trips: number; sharedTrips: number; faresPesewas: number; commissionPesewas: number };
  cashOutstandingPesewas: number;
  hourly: { requests: number[]; driversOnline: number[] };
  noDriver: { count: number; firstHour: number | null; lastHour: number | null; topZones: string[] };
  latestRides: RideRow[];
}

export const getOverview = (token: string, period: string) => get<Overview>(token, `/admin/overview?${period}`);

export interface LivePosition {
  latitude: number;
  longitude: number;
  heading: number | null;
  at: string | null;
  /** False: the last position on record, not a live one. */
  live: boolean;
}

export interface LiveDriver {
  userId: string;
  driverId: string;
  name: string;
  plate: string | null;
  status: "WAITING" | "ON_TRIP";
  rideId: string | null;
  /** The request queued on them as their next trip (absent from older servers). */
  nextTripRideId?: string | null;
  position: LivePosition | null;
  seenAt: string | null;
  app: { connected: boolean; state: "foreground" | "background" | null } | null;
}

export interface LiveRequest {
  rideId: string;
  riderId: string;
  riderName: string;
  type: "LONE" | "SHARED";
  requestedAt: string;
  pickup: { latitude: number; longitude: number; label: string } | null;
  pickupLabel: string;
  dropoffLabel: string;
  offeredTo: number;
  declined: number;
  timedOut: number;
}

export interface LiveTrip {
  rideId: string;
  driverUserId: string;
  status: string;
  type: "LONE" | "SHARED";
  /** Riders in the car or still to be picked up now. */
  riders: number;
  /** Seats picked up and not yet dropped off. Optional: older servers don't send it. */
  onBoard?: number;
  /** Seats still to be picked up. Optional: older servers don't send it. */
  toPickUp?: number;
  stops: Array<{ kind: "pickup" | "dropoff"; latitude: number; longitude: number; label: string; done: boolean }>;
}

/** A request queued on a busy driver as their next trip. */
export interface LiveNextTrip {
  rideId: string;
  driverUserId: string;
  driverName: string;
  riderName: string;
  type: "LONE" | "SHARED";
  pickupLabel: string;
  dropoffLabel: string;
  queuedAt: string;
}

export interface Live {
  generatedAt: string;
  boardAt: string;
  drivers: LiveDriver[];
  requests: LiveRequest[];
  trips: LiveTrip[];
  /** Absent from older servers. */
  nextTrips?: LiveNextTrip[];
  counts: { online: number; onTrip: number; waitingDrivers: number; ridersWaiting: number; tripsRunning: number; nextTripsQueued?: number };
}

export const getLive = (token: string) => get<Live>(token, "/admin/live");

export interface RideQuery {
  period?: string;
  status?: string;
  type?: string;
  booking?: string;
  zoneId?: string;
  driverId?: string;
  riderPhone?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}

export interface RidePage {
  rides: RideRow[];
  total: number;
  page: number;
  pageSize: number;
}

export function getRidePage(token: string, query: RideQuery): Promise<RidePage> {
  const params = new URLSearchParams(query.period ?? "");
  for (const key of ["status", "type", "booking", "zoneId", "driverId", "riderPhone", "q"] as const) {
    if (query[key]) params.set(key, query[key]!);
  }
  if (query.page) params.set("page", String(query.page));
  if (query.pageSize) params.set("pageSize", String(query.pageSize));
  return get(token, `/admin/rides?${params.toString()}`);
}

export interface RideDetail {
  ride: RideRow & {
    pickupPin: { latitude: number; longitude: number; label: string; note: string | null } | null;
    dropoffPin: { latitude: number; longitude: number; label: string } | null;
    routePolyline: string | null;
    mergedIntoRideId: string | null;
    /** The whole ride can be cancelled from here (it is still going on). */
    cancellable?: boolean;
  };
  timeline: Array<{ at: string; kind: string; text: string }>;
  offers: Array<{ driver: { id: string; name: string }; offeredAt: string; outcome: string | null; responseMs: number | null }>;
  seats: Array<{
    id: string;
    rider: { id: string; name: string; maskedPhone: string | null };
    status: string;
    farePesewas: number | null;
    pickup: string;
    dropoff: string;
    pickupPin: { latitude: number; longitude: number } | null;
    dropoffPin: { latitude: number; longitude: number } | null;
    joinedAt: string;
    arrivedAt: string | null;
    noShowAt: string | null;
    pickedUpAt?: string | null;
    droppedOffAt?: string | null;
    seatCount?: number;
    waitFeePesewas?: number;
    /** The leftover seat of a request merged into another car (the rider rides there). */
    movedToCar?: boolean;
    /** This seat can be cancelled from here (anything not finished). */
    cancellable?: boolean;
    /** The driver cancelled this rider's pickup ("Cancel pickup"). */
    driverCancel?: {
      driverName: string;
      reason: string | null;
      reasonLabel: string | null;
      note: string | null;
      at: string;
      rebookedRideId: string | null;
    } | null;
  }>;
  ratings: Array<{ stars: number; comment: string | null; createdAt: string; rater: { id: string; name: string; role: string }; ratee: { id: string; name: string; role: string } }>;
  sos: Array<{ id: string; createdAt: string; riderId: string; smsDelivered: boolean; supportNotified: boolean; handledAt: string | null }>;
  trackingLinks: Array<{ riderName: string; createdAt: string; active: boolean }>;
  mergedRides: Array<{ id: string; riderName: string }>;
}

export const getRideDetail = (token: string, id: string) => get<RideDetail>(token, `/admin/rides/${encodeURIComponent(id)}`);

/** Cancels a whole ride (any active status), with a reason for the audit log. */
export const cancelRideAsAdmin = (token: string, id: string, reason: string) =>
  post<{ status: string; cancelledSeats: number }>(token, `/admin/rides/${encodeURIComponent(id)}/cancel`, { reason });

/** Cancels one rider's seat, with a reason for the audit log. */
export const cancelSeatAsAdmin = (token: string, rideId: string, seatId: string, reason: string) =>
  post<{ status: string; changed: boolean; alsoCancelledOnRideId?: string }>(
    token,
    `/admin/rides/${encodeURIComponent(rideId)}/seats/${encodeURIComponent(seatId)}/cancel`,
    { reason },
  );

export interface ZoneSupply {
  zoneId: string;
  name: string;
  requests: number;
  noDriver: number;
  medianTimeToDriverMs: number | null;
  need: number;
  window: string | null;
  windows: Array<{ label: string; requests: number; noDriver: number; need: number }>;
}

export interface SupplyDemand {
  generatedAt: string;
  requests: number;
  previousRequests: number;
  gotDriver: number;
  gotDriverRate: number | null;
  medianTimeToDriverMs: number | null;
  noDriver: number;
  heat: { noDriver: number[][]; requests: number[][] };
  hourly: { requests: number[]; driverHours: number[] };
  zones: ZoneSupply[];
  suggestion: string | null;
}

export const getSupplyDemand = (token: string, period: string) => get<SupplyDemand>(token, `${analyticsBase}/supply-demand?${period}`);

export interface Cancellations {
  generatedAt: string;
  cancellations: number;
  requests: number;
  rate: number | null;
  byWho: { rider: number; driver: number; system: number };
  beforeMatch: number;
  afterMatch: number;
  byHour: number[];
  reasons: Array<{ reason: string; label: string; count: number }>;
  rides: RideRow[];
  /** Drivers' "Cancel pickup"s (the rider searched again). Absent from older servers. */
  driverCancels?: {
    count: number;
    reasons: Array<{ reason: string; label: string; count: number }>;
    rows: DriverCancelRow[];
  };
  /** Scheduled bookings riders cancelled in the period, free or late, and why. Absent from older servers. */
  scheduled?: {
    cancellations: number;
    free: number;
    late: number;
    reasons: Array<{ reason: string; label: string; count: number }>;
  };
}

export interface DriverCancelRow {
  id: string;
  at: string;
  rideId: string;
  rebookedRideId: string | null;
  driver: { id: string; driverId: string | null; name: string };
  riderName: string;
  reason: string | null;
  reasonLabel: string | null;
  note: string | null;
}

export const getCancellations = (token: string, period: string, who?: string) =>
  get<Cancellations>(token, `${analyticsBase}/cancellations?${period}${who && analyticsBase === "/admin" ? `&who=${who}` : ""}`);

export interface PlacesActivity {
  generatedAt: string;
  pickups: Array<{ latitude: number; longitude: number; count: number }>;
  dropoffs: Array<{ latitude: number; longitude: number; count: number }>;
  places: Array<{ name: string; pickups: number; dropoffs: number; noDriver: number }>;
}

export const getPlacesActivity = (token: string, period: string) => get<PlacesActivity>(token, `/admin/places/activity?${period}`);

export interface DriverRow {
  driverId: string;
  userId: string;
  name: string;
  maskedPhone: string | null;
  plate: string | null;
  car: string | null;
  photoUrl: string | null;
  isApproved: boolean;
  isOnline: boolean;
  suspended: boolean;
  onTrip: boolean;
  joinedAt: string;
  trips: number;
  hoursOnlineMs: number;
  earnedPesewas: number;
  offers: number;
  acceptanceRate: number | null;
  avgReplyMs: number | null;
  rating: number | null;
  ratings: number;
  /** Since the 2026-11-29 redesign (absent from older servers). */
  riders?: number;
  faresPesewas?: number;
  commissionDuePesewas?: number;
  commissionWaivedPesewas?: number;
  incomePesewas?: number;
  topUpsPesewas?: number;
  faresPerOnlineHourPesewas?: number | null;
  commissionChargedPesewas?: number;
  commissionPaidPesewas?: number;
  balancePesewas?: number;
}

export interface DriverList {
  generatedAt: string;
  drivers: DriverRow[];
  counts: { all: number; online: number; needsApproval: number; suspended: number };
}

export const getDrivers = (token: string, period: string) => get<DriverList>(token, `/admin/drivers?${period}`);

export interface DriverDetail {
  generatedAt: string;
  driver: {
    driverId: string;
    userId: string;
    name: string;
    phone: string | null;
    carMake: string | null;
    carModel: string | null;
    carColor: string | null;
    plate: string | null;
    photoUrl: string | null;
    isApproved: boolean;
    isOnline: boolean;
    suspendedAt: string | null;
    suspendedReason: string | null;
    joinedAt: string;
  };
  period: {
    trips: number;
    faresPesewas: number;
    commissionPesewas: number;
    earnedPesewas: number;
    hoursOnlineMs: number;
    offers: number;
    accepted: number;
    declined: number;
    timedOut: number;
    acceptanceRate: number | null;
    avgReplyMs: number | null;
    cancelledByDriver: number;
    riders?: number;
    commissionWaivedPesewas?: number;
    topUpsPesewas?: number;
    incomePesewas?: number;
    faresPerOnlineHourPesewas?: number | null;
  };
  /** Earnings by Accra day (redesign; absent from older servers). */
  byDay?: Array<{ day: string; trips: number; riders: number; faresPesewas: number; commissionDuePesewas: number; commissionWaivedPesewas?: number; topUpsPesewas: number; hoursOnlineMs: number }>;
  /** Their "Cancel pickup"s in the period, newest first. Absent from older servers. */
  cancellations?: Array<{ at: string; rideId: string; riderName: string; reason: string | null; reasonLabel: string | null; note: string | null }>;
  rating: number | null;
  ratings: number;
  balance: { earnedPesewas?: number; commissionWaivedPesewas?: number; owedPesewas: number; paidPesewas: number; waivedPesewas: number; balancePesewas: number; oldestUnpaidAt: string | null };
  recentTrips: RideRow[];
  sessions: Array<{ startedAt: string; endedAt: string | null; endReason: string | null; ms: number }>;
  offers: Array<{ rideId: string; offeredAt: string; outcome: string | null; responseMs: number | null }>;
  trailDays: string[];
}

export const getDriverDetail = (token: string, id: string, period: string) =>
  get<DriverDetail>(token, `/admin/drivers/${encodeURIComponent(id)}?${period}`);

export interface TrailPoint {
  latitude: number;
  longitude: number;
  at: string;
  onTrip: boolean;
}

export const getDriverTrail = (token: string, id: string, day: string) =>
  get<{ day: string; points: TrailPoint[] }>(token, `/admin/drivers/${encodeURIComponent(id)}/trail?day=${day}`);

export const suspendDriver = (token: string, id: string, reason: string) => post<{ suspended: true }>(token, `/admin/drivers/${encodeURIComponent(id)}/suspend`, { reason });
export const unsuspendDriver = (token: string, id: string, reason: string) => post<{ suspended: false }>(token, `/admin/drivers/${encodeURIComponent(id)}/unsuspend`, { reason });

export interface CashDriverRow {
  userId: string;
  driverId: string;
  name: string;
  plate: string | null;
  owedInPeriodPesewas: number;
  paidInPeriodPesewas: number;
  balancePesewas: number;
  oldestUnpaidAt: string | null;
  status: "PAID" | "PART_PAID" | "NOT_PAID";
  /** All time, reconciled (redesign round 2): earned = paid + waived + still owed − paid ahead. */
  earnedPesewas?: number;
  allPaidPesewas?: number;
  allWaivedPesewas?: number;
}

export interface CommissionReconciliation {
  earnedPesewas: number;
  chargedPesewas: number;
  commissionWaivedPesewas: number;
  balanceWaivedPesewas: number;
  waivedPesewas: number;
  paidPesewas: number;
  adjustedPesewas: number;
  /** The launch bonus credited, and money CampusRide paid drivers (2026-12-03; absent from an older server). */
  bonusPesewas?: number;
  paidOutPesewas?: number;
  stillOwedPesewas: number;
  paidAheadPesewas: number;
}

export interface CashOwed {
  generatedAt: string;
  reconciliation?: CommissionReconciliation;
  outstandingPesewas: number;
  driversOwing: number;
  /** What CampusRide owes drivers now (launch bonus beyond their commission), and how many (absent from an older server). */
  owedToDriversPesewas?: number;
  driversOwed?: number;
  bonusInPeriodPesewas?: number;
  paidOutInPeriodPesewas?: number;
  oldestUnpaidAt: string | null;
  earnedInPeriodPesewas: number;
  faresInPeriodPesewas: number;
  paidInPeriodPesewas: number;
  paymentsInPeriod: number;
  collectedPaystackPesewas: number;
  collectedInPersonPesewas: number;
  waivedInPeriodPesewas: number;
  adjustedInPeriodPesewas: number;
  /** Commission on the period's trips completed while commission was waived (redesign). */
  waivedCommissionInPeriodPesewas?: number;
  /** The payment fees drivers added on top of their balance. */
  paystackFeesPaidByDriversPesewas: number;
  /** What Paystack reports it kept. */
  paystackFeesChargedPesewas: number;
  drivers: CashDriverRow[];
}

export const getCash = (token: string, period: string) => get<CashOwed>(token, `/admin/cash?${period}`);

export type CashMethod = "CASH" | "MOMO" | "OTHER";
/** How a payment was made; PAYSTACK only for payments drivers made in the app. */
export type PaymentMethodLabel = CashMethod | "PAYSTACK";
/** PAYOUT: money CampusRide paid a driver it owed (launch bonus beyond commission). */
export type CreditKind = "PAYMENT" | "WAIVER" | "ADJUSTMENT" | "PAYOUT";

export interface CashPayment {
  id: string;
  driver: { id: string; name: string };
  kind: CreditKind;
  amountPesewas: number;
  /** Null for a waiver. */
  method: PaymentMethodLabel | null;
  note: string | null;
  paidAt: string;
  createdAt: string;
  recordedBy: { id: string; name: string };
  reversesId: string | null;
  reversalReason: string | null;
  reversedBy: { id: string; at: string; reason: string | null } | null;
  /** A payment made in the driver app. */
  paystack: { reference: string; grossPesewas: number; feePesewas: number; momoNetwork: string | null; phoneLast4: string | null } | null;
}

export function getPayments(token: string, q: { period?: string; driverId?: string; kind?: "PAYMENT" | "WAIVER"; page?: number; pageSize?: number }) {
  const params = new URLSearchParams(q.period ?? "");
  if (q.driverId) params.set("driverId", q.driverId);
  if (q.kind) params.set("kind", q.kind);
  if (q.page) params.set("page", String(q.page));
  if (q.pageSize) params.set("pageSize", String(q.pageSize));
  return get<{ payments: CashPayment[]; total: number; page: number; pageSize: number }>(token, `/admin/cash/payments?${params.toString()}`);
}

export const recordPayment = (token: string, input: { driverId: string; amountPesewas: number; method: CashMethod; note: string | null; paidAt: string }) =>
  post<{ payment: { id: string } }>(token, "/admin/cash/payments", input);
export const reversePayment = (token: string, id: string, reason: string) => post(token, `/admin/cash/payments/${encodeURIComponent(id)}/reverse`, { reason });

export const waiveBalance = (token: string, driverId: string, amountPesewas: number, reason: string) =>
  post<{ waiver: { id: string; amountPesewas: number } }>(token, `/admin/drivers/${encodeURIComponent(driverId)}/waive`, { amountPesewas, reason });
export const waiveAllBalances = (token: string, reason: string) => post<{ drivers: number; totalPesewas: number }>(token, "/admin/cash/waive-all", { reason });

/** One row of a driver's balance history: + adds to what they owe, − takes it off. */
export interface LedgerEntry {
  id: string;
  kind: "COMMISSION" | "BONUS" | CreditKind;
  effectPesewas: number;
  at: string;
  rideId: string | null;
  route: string | null;
  method: PaymentMethodLabel | null;
  reference: string | null;
  momoNetwork: string | null;
  phoneLast4: string | null;
  grossPesewas: number | null;
  feePesewas: number | null;
  isReversal: boolean;
  note: string | null;
  recordedBy: string | null;
}

export const getDriverLedger = (token: string, id: string) => get<{ entries: LedgerEntry[] }>(token, `/admin/drivers/${encodeURIComponent(id)}/ledger`);

export interface CommissionRulesInput {
  debtLimitPesewas: number;
  warningPercent: number;
  enforcementEnabled: boolean;
  /** Basis points: 195 = 1.95%. */
  feeBps: number;
  feeCapPesewas: number | null;
}

export interface CommissionSettings {
  settings: CommissionRulesInput & { updatedAt: string | null; updatedBy: { id: string; name: string } | null };
  envDefaults: { feeBps: number; feeCapPesewas: number | null };
  paystackConfigured: boolean;
  paystackTestMode: boolean;
}

export const getCommissionSettings = (token: string) => get<CommissionSettings>(token, "/admin/commission-settings");
export const saveCommissionSettings = (token: string, rules: CommissionRulesInput) =>
  request<CommissionSettings>("/admin/commission-settings", { method: "PUT", body: JSON.stringify(rules) }, token);

export interface RiderRow {
  id: string;
  name: string;
  maskedPhone: string | null;
  joinedAt: string;
  rides: number;
  lastRideAt: string | null;
  earlyAccess: boolean;
}

export interface RiderList {
  generatedAt: string;
  riders: number;
  newInPeriod: number;
  activeInPeriod: number;
  riddenEver: number;
  returning: number;
  returningRate: number | null;
  signupsPerDay: Array<{ day: string; count: number }>;
  list: RiderRow[];
  total: number;
  page: number;
  pageSize: number;
}

export function getRiders(token: string, period: string, q: string, page: number): Promise<RiderList> {
  const params = new URLSearchParams(period);
  if (q.trim()) params.set("q", q.trim());
  params.set("page", String(page));
  return get(token, `/admin/riders?${params.toString()}`);
}

export interface RiderDetail {
  rider: { id: string; name: string; phone: string | null; joinedAt: string; closed: boolean; earlyAccessAt: string | null; hasEmergencyContact: boolean };
  stats: { requests: number; completed: number; cancelled: number };
  rides: RideRow[];
  ratingsGiven: Array<{ stars: number; comment: string | null; createdAt: string; rideId: string; ratee: { id: string; name: string } }>;
  sos: Array<{ id: string; rideId: string; createdAt: string; handledAt: string | null }>;
}

export const getRiderDetail = (token: string, id: string) => get<RiderDetail>(token, `/admin/riders/${encodeURIComponent(id)}`);

export interface SosRow {
  id: string;
  createdAt: string;
  rideId: string;
  rideStatus: string;
  route: string;
  rider: { id: string; name: string; maskedPhone: string | null };
  driver: { id: string; name: string } | null;
  latitude: number | null;
  longitude: number | null;
  hasContact: boolean;
  smsDelivered: boolean;
  supportNotified: boolean;
  handledAt: string | null;
  handledBy: { id: string; name: string } | null;
  handledNote: string | null;
}

export interface Safety {
  generatedAt: string;
  openCount: number;
  sos: SosRow[];
  earlierSos: Array<{ rideId: string; riderName: string; createdAt: string }>;
  lowRatings: Array<{
    id: string;
    stars: number;
    comment: string | null;
    createdAt: string;
    rideId: string;
    rater: { id: string; name: string; role: string };
    ratee: { id: string; name: string; role: string; driverId: string | null };
  }>;
}

export const getSafety = (token: string, period: string) => get<Safety>(token, `/admin/safety?${period}`);
export const handleSos = (token: string, id: string, note: string) => post(token, `/admin/sos/${encodeURIComponent(id)}/handle`, { note });

export interface AuditEntry {
  id: string;
  at: string;
  action: string;
  actor: { id: string; name: string } | null;
  target: string;
  reason: string | null;
}

export function getAudit(token: string, q: { action?: string; q?: string; actor?: string; page?: number }) {
  const params = new URLSearchParams();
  if (q.action) params.set("action", q.action);
  if (q.actor) params.set("actor", q.actor);
  if (q.q) params.set("q", q.q);
  params.set("page", String(q.page ?? 1));
  return get<{ entries: AuditEntry[]; actions: string[]; admins: Array<{ id: string; name: string }>; total: number; page: number; pageSize: number }>(token, `/admin/audit?${params.toString()}`);
}

export interface SystemInfo {
  minVersions: Record<"rider" | "driver", Record<"ios" | "android", { minVersion: string | null; storeUrl: string | null } | null>>;
  reviewDemo: { enabled: boolean; problems: string[] };
  server: { commit: string | null; startedAt: string; environment: string };
}

export const getSystem = (token: string) => get<SystemInfo>(token, "/admin/system");

/** The campus zones (the same list the apps get), for filters. */
export const getZones = (token: string) => get<{ zones: Array<{ id: string; name: string }> }>(token, "/zones");

// ─── Far-trip pricing, zone neighbours, refused bookings (2026-11-24) ───────

/** Every price an admin sets (2026-11-26): Shared by seats in one booking, far per seat, Ride alone. */
export interface FarePriceSettings {
  sharedPesewas: number;
  shared2Pesewas: number;
  shared3Pesewas: number;
  farPerSeatPesewas: number;
  lonePesewas: number;
}

export interface FarPricing {
  settings: FarePriceSettings & {
    /** Older names, still sent: a far 1-seat booking, and Ride alone. */
    sharedFarPesewas: number;
    loneFarePesewas: number;
    updatedAt: string | null;
    updatedBy: { id: string; name: string } | null;
  };
  defaults: FarePriceSettings;
  farPlaces: Array<{ id: string; name: string; isActive: boolean; zoneName: string; end: "NORTH" | "SOUTH" }>;
  /** Shared by road distance (2026-12-03). Absent from an older server. */
  distance?: DistancePricing;
  distanceDefaults?: DistancePricing;
}

/** Saves the distance prices (bands, cut-offs, seat discounts, on/off). */
export const saveDistancePricing = (token: string, input: DistancePricing) =>
  request<FarPricing>("/admin/distance-pricing", { method: "PUT", body: JSON.stringify(input) }, token);

/** The road distance between two places, for the Pricing page's preview. */
export const previewDistance = (token: string, fromPlaceId: string, toPlaceId: string) =>
  post<{ from: string; to: string; meters: number | null }>(token, "/admin/distance-pricing/preview", { fromPlaceId, toPlaceId });

export const getFarPricing = (token: string) => get<FarPricing>(token, "/admin/far-pricing");
/** Saves the prices and exactly these far-end places together. */
export const saveFarPricing = (
  token: string,
  input: FarePriceSettings & { farPlaces: Array<{ id: string; end: "NORTH" | "SOUTH" }> },
) =>
  request<FarPricing>("/admin/far-pricing", { method: "PUT", body: JSON.stringify(input) }, token);

/** The prices as they are saved now (what a save of the far places sends back unchanged). */
export function priceSettingsOf(f: FarPricing): FarePriceSettings {
  const { sharedPesewas, shared2Pesewas, shared3Pesewas, farPerSeatPesewas, lonePesewas } = f.settings;
  return { sharedPesewas, shared2Pesewas, shared3Pesewas, farPerSeatPesewas, lonePesewas };
}

export interface ZoneNeighbours {
  zones: Array<{ id: string; name: string }>;
  pairs: Array<{ a: string; b: string }>;
  suggested: Array<{ a: string; b: string; centreMeters: number; borderMeters: number }>;
}

export const getZoneNeighbours = (token: string) => get<ZoneNeighbours>(token, "/admin/zone-neighbours");
export const saveZoneNeighbours = (token: string, pairs: Array<{ a: string; b: string }>) =>
  request<ZoneNeighbours>("/admin/zone-neighbours", { method: "PUT", body: JSON.stringify({ pairs }) }, token);

export interface RefusedBookings {
  days: Array<{ day: string; total: number; byReason: Record<string, number>; requests: number; quotes: number }>;
  byReason: Array<{ reason: string; total: number; requests: number; quotes: number }>;
  total: number;
  topPickupZones: Array<{ zoneId: string | null; name: string | null; total: number }>;
  labels: Record<string, string>;
}

export const getRefusedBookings = (token: string, period: string) => get<RefusedBookings>(token, `${analyticsBase}/refused-bookings?${period}`);

// ─── Ride requests: the search window (2026-11-25) ──────────────────────────

export interface DispatchSettings {
  settings: {
    searchWindowSeconds: number;
    /** Fill moving cars first: the whole step, and drivers' auto-add default. Absent from older servers. */
    movingFirstEnabled?: boolean;
    autoAddDefault?: boolean;
    /** Next trip offers to busy drivers. Absent from older servers. */
    nextTripEnabled?: boolean;
    updatedAt: string | null;
    updatedBy: { id: string; name: string } | null;
  };
  defaults: { searchWindowSeconds: number };
  bounds: { min: number; max: number };
  /** How long a driver's offer pop-up lasts (set on the server; redesign). */
  offerSeconds?: number;
  /** What the moving-car step did with live Shared requests in the last 7 days. */
  movingSteps7d?: Record<string, number>;
  /** Next trips in the last 7 days: accepted by a busy driver, and became their trip. */
  nextTrips7d?: { queued: number; started: number };
}

export const getDispatchSettings = (token: string) => get<DispatchSettings>(token, "/admin/dispatch-settings");
export const saveDispatchSettings = (
  token: string,
  searchWindowSeconds: number,
  moving?: { movingFirstEnabled: boolean; autoAddDefault: boolean; nextTripEnabled?: boolean },
) => request<DispatchSettings>("/admin/dispatch-settings", { method: "PUT", body: JSON.stringify({ searchWindowSeconds, ...(moving ?? {}) }) }, token);

// ─── Pickup wait fee (2026-11-25) ───────────────────────────────────────────

export interface WaitFeeValues {
  freeWaitSeconds: number;
  feePesewas: number;
  noShowMinutes: number;
}

export interface WaitFeeSettingsBody {
  settings: WaitFeeValues & { updatedAt: string | null; updatedBy: { id: string; name: string } | null };
  defaults: WaitFeeValues;
  bounds: { [K in keyof WaitFeeValues]: { min: number; max: number } };
}

export const getWaitFeeSettings = (token: string) => get<WaitFeeSettingsBody>(token, "/admin/wait-fee-settings");
export const saveWaitFeeSettings = (token: string, values: WaitFeeValues) =>
  request<WaitFeeSettingsBody>("/admin/wait-fee-settings", { method: "PUT", body: JSON.stringify(values) }, token);

export interface WaitFees {
  days: Array<{ day: string; feesPesewas: number; lateRiders: number; noShows: number }>;
  totalPesewas: number;
  lateRiders: number;
  noShows: number;
}

export const getWaitFees = (token: string, period: string) => get<WaitFees>(token, `/admin/wait-fees?${period}`);

// ─── Scheduled rides (server: routes/scheduled.ts) ──────────────────────────

export interface ScheduledCarRow {
  id: string;
  status: "OPEN" | "ACCEPTED" | "STARTED" | "LIVE" | "CANCELLED";
  seats: number;
  bookings: number;
  cancelled: number;
  noShows: number;
  driverName: string | null;
  acceptedVia: string | null;
  offeredAt: string | null;
  leaveBy: string | null;
  liveReason: string | null;
  rideId: string | null;
  /** How many times a driver gave this car back, and took it back (the log). Absent from older servers. */
  givenBack?: number;
  takenBack?: number;
}

export interface ScheduledDayBody {
  day: string;
  /** Every car of the day with its riders (absent from older servers). */
  cars?: ScheduledCarDetail[];
  totals: {
    bookings: number;
    seats: number;
    cars: number;
    accepted: number;
    started: number;
    toLive: number;
    carsToLive: number;
    noShows: number;
    lateCancels: number;
    cancels: number;
    strikes: number;
    blockedRiders: number;
  };
  slots: Array<{ arriveBy: string; cars: ScheduledCarRow[] }>;
  recent: Array<{ day: string; bookings: number; seats: number; cars: number; started: number; toLive: number; noShows: number; strikes: number }>;
}

export const getScheduledDay = (token: string, day?: string) =>
  get<ScheduledDayBody>(token, `${analyticsBase}/scheduled${day ? `?day=${encodeURIComponent(day)}` : ""}`);

/** A person on the Scheduled page: admins only (the investor's answers have none). */
export interface ScheduledPerson {
  id: string;
  name: string;
  phone: string;
}

export const SCHEDULED_BOOKING_STATUSES = ["WAITING", "ACCEPTED", "ON_THE_WAY", "PICKED_UP", "COMPLETED", "CANCELLED", "NO_SHOW", "LIVE", "NO_DRIVER"] as const;
export type ScheduledBookingStatus = (typeof SCHEDULED_BOOKING_STATUSES)[number];

export interface ScheduledBookingDetail {
  id: string;
  bookedAt: string;
  arriveBy: string;
  from: string;
  to: string;
  seats: number;
  pricePesewas: number;
  status: ScheduledBookingStatus;
  statusLabel: string;
  cancelReason: string | null;
  cancelledAt: string | null;
  lateCancel: boolean;
  pickedUpAt: string | null;
  droppedOffAt: string | null;
  riderLabel: string;
  rider?: ScheduledPerson;
  cancelNote?: string | null;
  liveDriver?: ScheduledPerson | null;
}

export interface ScheduledCarDetail {
  id: string;
  arriveBy: string;
  pickupAround: string | null;
  status: ScheduledCarRow["status"];
  statusLabel: string;
  seats: number;
  pricePesewas: number;
  acceptedAt: string | null;
  acceptedVia: string | null;
  givenBack: number;
  takenBack: number;
  liveReason: string | null;
  rideId: string | null;
  driver?: ScheduledPerson | null;
  bookings: ScheduledBookingDetail[];
}

export const getScheduledCar = (token: string, id: string) =>
  get<{ car: ScheduledCarDetail; timeline: Array<{ at: string; what: string }> }>(token, `${analyticsBase}/scheduled/cars/${encodeURIComponent(id)}`);

export interface ScheduleSettingsBody {
  settings: import("@rida/shared").ScheduleSettings & { updatedAt: string | null; updatedBy: { id: string; name: string } | null };
  defaults: import("@rida/shared").ScheduleSettings;
}

export const getScheduleSettings = (token: string) => get<ScheduleSettingsBody>(token, "/admin/schedule-settings");
export const saveScheduleSettings = (token: string, values: import("@rida/shared").ScheduleSettings) =>
  request<ScheduleSettingsBody>("/admin/schedule-settings", { method: "PUT", body: JSON.stringify(values) }, token);

// ── Admin redesign (2026-11-29): KPIs, commission terms, payouts ───────────

export interface Kpis {
  generatedAt: string;
  launchDay: string;
  period: { from: string; to: string };
  kpis: {
    registeredRiders: number;
    newSignups: number;
    ridersRequested: number;
    ridersServed: number;
    repeatRiders: number;
    repeatPct: number | null;
    requests: number;
    tripAttempts: number;
    completedRides: number;
    seatsCarried: number;
    completionPct: number | null;
    completionPctOfAttempts: number | null;
    acceptedPct: number | null;
    noDriverPct: number | null;
    gmvPesewas: number;
    avgFarePesewas: number | null;
    carTrips: number;
    ridersPerCarTrip: number | null;
    activeDrivers: number;
    medianAcceptSeconds: number | null;
    medianPickupWaitMin: number | null;
    commissionAtRatePesewas: number;
    rateBps: number;
  };
  daily: Array<{ day: string; signups: number; requests: number; completed: number; completionPct: number | null; noDriver: number; gmvPesewas: number; carTrips: number; ridersRequesting: number }>;
  byHour: Array<{ hour: number; requests: number; completed: number }>;
  topPickups: Array<{ name: string; requests: number; completed: number }>;
  topDropoffs: Array<{ name: string; requests: number; completed: number }>;
  funnel: Array<{ step: string; riders: number; pctOfRegistered: number | null; pctOfPrevious: number | null }>;
  retention: {
    served: number;
    repeat: number;
    repeatPct: number | null;
    cameBackBase: number;
    cameBack: number;
    cameBackPct: number | null;
    neverServedBase: number;
    neverServedCameBack: number;
    neverServedCameBackPct: number | null;
  };
}

export const getKpis = (token: string, period: string) => get<Kpis>(token, `${analyticsBase}/kpis?${period}`);

/** Overview's "Tomorrow's scheduled rides" (rider first names only on the admin route). */
export interface ScheduledTomorrow {
  day: string;
  bookings: number;
  seats: number;
  cars: number;
  rows: Array<{
    carId: string;
    pickupAround: string;
    arriveBy: string;
    pickupZone: string;
    dropoffZone: string;
    seats: number;
    bookings: number;
    accepted: boolean;
    riderFirstNames?: string[];
  }>;
  more: number;
}

export const getScheduledTomorrow = (token: string) =>
  get<ScheduledTomorrow>(token, analyticsBase === "/investor" ? "/investor/scheduled-tomorrow" : "/admin/scheduled/tomorrow");

export interface CommissionTerms {
  terms: { rateBps: number; waived: boolean; waivedFromDay: string | null; updatedAt: string | null; updatedBy: { id: string; name: string } | null };
  bounds: { min: number; max: number };
  launchDay: string;
  totals: { waivedPesewas: number; waivedTrips: number; chargedPesewas: number; chargedTrips: number };
}

export const getCommissionTerms = (token: string) => get<CommissionTerms>(token, "/admin/commission-terms");

export const saveCommissionTerms = (token: string, input: { rateBps: number; waived: boolean; waivedFromDay: string | null }) =>
  request<CommissionTerms>("/admin/commission-terms", { method: "PUT", body: JSON.stringify(input) }, token);

/** How a top-up was paid. */
export type TopUpMethod = "MOMO" | "CASH";

export interface TopUp {
  id: string;
  driver: { userId: string; driverId: string | null; name: string };
  amountPesewas: number;
  paidOn: string;
  method: TopUpMethod;
  note: string | null;
  recordedBy: string;
  createdAt: string;
  removed: { at: string; by: string | null; reason: string | null } | null;
}

export interface DriverIncome {
  userId: string;
  driverId: string | null;
  name: string;
  plate: string | null;
  trips: number;
  riders: number;
  faresPesewas: number;
  commissionDuePesewas: number;
  topUpsPesewas: number;
  /** The December launch bonus (absent from an older server). */
  bonusPesewas?: number;
  incomePesewas: number;
}

export interface Payouts {
  generatedAt: string;
  totals: { trips: number; faresPesewas: number; commissionDuePesewas: number; topUpsPesewas: number; bonusPesewas?: number; incomePesewas: number; topUpCount: number };
  perDriver: DriverIncome[];
  perDay: Array<{ day: string; trips: number; faresPesewas: number; commissionDuePesewas: number; topUpsPesewas: number; bonusPesewas?: number; incomePesewas: number }>;
  topUps: TopUp[];
}

export const getPayouts = (token: string, period: string) => get<Payouts>(token, `/admin/payouts?${period}`);

export const recordTopUp = (token: string, input: { driverId: string; amountPesewas: number; paidOn: string; method: TopUpMethod; note: string | null }) =>
  post<{ topUp: { id: string; amountPesewas: number } }>(token, "/admin/payouts", input);

export const removeTopUp = (token: string, id: string, reason: string) =>
  post<{ topUp: { id: string } }>(token, `/admin/payouts/${encodeURIComponent(id)}/remove`, { reason });

export type SettingsSectionKey = "serviceHours" | "dispatch" | "pricing" | "scheduled" | "commission" | "notifications" | "wrapped" | "admins";

// ── CampusRide Wrapped (2026-12-16) ─────────────────────────────────────────

export const getWrappedSettings = (token: string) =>
  get<{ settings: import("@rida/shared").WrappedSettingsView }>(token, "/admin/wrapped");
export const saveWrappedSettings = (token: string, values: { enabled: boolean; periodEnd: string | null; title: string }) =>
  request<{ settings: import("@rida/shared").WrappedSettingsView }>("/admin/wrapped", { method: "PUT", body: JSON.stringify(values) }, token);

export const getSettingsChanges = (token: string) =>
  get<{ sections: Partial<Record<SettingsSectionKey, { at: string; action: string; by: string } | null>> }>(token, "/admin/settings/changes");

export interface AdminAccount {
  id: string;
  name: string;
  maskedPhone: string | null;
  joinedAt: string;
  isMe: boolean;
}

export const getAdmins = (token: string) => get<{ admins: AdminAccount[] }>(token, "/admin/admins");

export const renameAdmin = (token: string, id: string, name: string) =>
  request<{ admin: { id: string; name: string } }>(`/admin/admins/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ name }) }, token);

// ── Finance and investor portals ─────────────────────────────────────────────

export type PortalRole = "FINANCE" | "INVESTOR";

export interface PortalLoginResult {
  token: string;
  user: { id: string; name: string; role: PortalRole };
  sessionExpiresAt: string;
  /** How long the session lasts after its last use (30). */
  sessionDays: number;
}

/** Phone + password sign-in for the finance person and the investor. */
export function portalLogin(phone: string, password: string): Promise<PortalLoginResult> {
  return request("/portal/auth/login", { method: "POST", body: JSON.stringify({ phone, password }) });
}

/** Ends the portal session. Best effort. */
export function portalLogout(token: string): Promise<unknown> {
  return request("/portal/auth/logout", { method: "POST", body: "{}" }, token).catch(() => undefined);
}

/** The page someone opened, for the activity log. Never throws. */
export function recordPageView(token: string, path: string): void {
  void request("/activity/page-view", { method: "POST", body: JSON.stringify({ path }) }, token).catch(() => undefined);
}

export interface PortalUserRow {
  id: string;
  name: string;
  phone: string;
  role: PortalRole;
  active: boolean;
  disabledAt: string | null;
  createdAt: string;
  passwordSetAt: string;
  lastSignInAt: string | null;
  /** Browsers signed in now. */
  activeSessions: number;
}

export const getPortalUsers = (token: string) => get<{ users: PortalUserRow[] }>(token, "/admin/portal-users");
export const createPortalUser = (token: string, input: { name: string; phone: string; role: PortalRole; password: string }) =>
  post<{ user: PortalUserRow }>(token, "/admin/portal-users", input);
export const setPortalPassword = (token: string, id: string, password: string) =>
  post<{ user: PortalUserRow }>(token, `/admin/portal-users/${encodeURIComponent(id)}/password`, { password });
/** Ends every session of a portal user at once (they can sign in again). */
export const signOutPortalUserEverywhere = (token: string, id: string) =>
  post<{ ended: number }>(token, `/admin/portal-users/${encodeURIComponent(id)}/sign-out`, {});
/** Ends every session of the signed-in admin's own account, this browser too. */
export const signOutMeEverywhere = (token: string) => post<{ ended: number }>(token, "/admin/me/sign-out-everywhere", {});
export const setPortalUserActive = (token: string, id: string, active: boolean) =>
  post<{ user: PortalUserRow }>(token, `/admin/portal-users/${encodeURIComponent(id)}/${active ? "enable" : "disable"}`, {});

// Finance

export type FinanceEntryType = "OPENING" | "IN" | "OUT" | "TRANSFER" | "CORRECTION";
export type FinanceMethod = "MOMO" | "BANK" | "CASH";
export type FinanceFilePurpose = "RECEIPT" | "BALANCE_SCREENSHOT";

export interface FinanceFileMeta {
  id: string;
  purpose: FinanceFilePurpose;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface FinanceCheck {
  accountId: string;
  accountName: string;
  typedPesewas: number;
  expectedPesewas: number;
  diffPesewas: number;
  status: "ok" | "open" | "cleared";
  clearedBySeq: number | null;
  screenshot: FinanceFileMeta;
}

export interface FinanceEntry {
  id: string;
  seq: number;
  type: FinanceEntryType;
  account: { id: string; name: string };
  toAccount: { id: string; name: string } | null;
  amountPesewas: number;
  amountInForcePesewas: number | null;
  occurredAt: string;
  createdAt: string;
  category: string;
  categoryLabel: string;
  description: string;
  counterparty: string;
  method: FinanceMethod;
  createdBy: { name: string; kind: string };
  corrects: { id: string; seq: number | null } | null;
  correctionReason: string | null;
  correctionDeltaPesewas: number | null;
  correctedBy: Array<{ id: string; seq: number }>;
  checks: FinanceCheck[];
  flagged: boolean;
  receipts: FinanceFileMeta[];
}

export interface FinanceSummary {
  generatedAt: string;
  accounts: Array<{
    id: string;
    name: string;
    holder: string;
    opened: boolean;
    balancePesewas: number | null;
    expectedPesewas: number | null;
    diffPesewas: number;
    differenceText: string | null;
    openFlags: number;
    lastEntryAt: string | null;
  }>;
  totals: {
    inPesewas: number;
    outPesewas: number;
    transferredPesewas: number;
    outByCategory: Array<{ category: string; label: string; pesewas: number }>;
    inByCategory: Array<{ category: string; label: string; pesewas: number }>;
    entries: number;
  };
  mismatches: {
    open: number;
    missingPesewas: number;
    extraPesewas: number;
    list: Array<{ entryId: string; seq: number | null; accountId: string; accountName: string; diffPesewas: number; text: string | null }>;
  };
  /** Drivers' money, totals only (2026-12-03; absent from an older server). */
  drivers?: { bonusPesewas: number; owedToDriversPesewas: number; driversOwed: number; owedByDriversPesewas: number };
  categories: { in: Array<{ category: string; label: string }>; out: Array<{ category: string; label: string }> };
}

export interface FinanceEntryInput {
  type: FinanceEntryType;
  accountId: string;
  toAccountId?: string | null;
  amountPesewas: number;
  occurredAt: string;
  category?: string | null;
  description?: string | null;
  counterparty?: string | null;
  method?: FinanceMethod | null;
  receiptFileIds?: string[];
  balances: Array<{ accountId: string; balancePesewas: number; screenshotFileId: string }>;
  correctsId?: string | null;
  correctionReason?: string | null;
}

/** `range`: "from=…&to=…", or "" for all time. */
export const getFinanceSummary = (token: string, range: string) => get<FinanceSummary>(token, `/finance/summary${range ? `?${range}` : ""}`);
export const getFinanceEntries = (token: string, query: string) => get<{ entries: FinanceEntry[] }>(token, `/finance/entries${query ? `?${query}` : ""}`);
export const getFinanceEntry = (token: string, id: string) => get<{ entry: FinanceEntry }>(token, `/finance/entries/${encodeURIComponent(id)}`);
export const submitFinanceEntry = (token: string, input: FinanceEntryInput) => post<{ entry: FinanceEntry }>(token, "/finance/entries", input);
export const uploadFinanceFile = (token: string, input: { purpose: FinanceFilePurpose; fileName: string; dataBase64: string }) =>
  post<{ file: FinanceFileMeta }>(token, "/finance/uploads", input);
export const addFinanceAccount = (token: string, input: { name: string; holder: string }) =>
  post<{ account: { id: string; name: string; holder: string } }>(token, "/admin/finance/accounts", input);

export interface FinanceAlerts {
  settings: { admins: boolean; investors: boolean; extraPhones: string[] };
  updatedAt?: string | null;
  updatedBy?: string | null;
  recipients: Array<{ phone: string; label: string }>;
}
export const getFinanceAlerts = (token: string) => get<FinanceAlerts>(token, "/admin/finance/alerts");
export const saveFinanceAlerts = (token: string, settings: FinanceAlerts["settings"]) =>
  request<FinanceAlerts>("/admin/finance/alerts", { method: "PUT", body: JSON.stringify(settings) }, token);

/**
 * A receipt or screenshot's bytes, through the API (which checks the role
 * and logs the view), as a blob the page can show or save.
 */
export async function fetchFinanceFile(token: string, id: string, download = false): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/finance/files/${encodeURIComponent(id)}${download ? "?download=true" : ""}`, {
      headers: { Authorization: `Bearer ${token}`, "X-CampusRide-Client": "admin" },
    });
  } catch {
    throw new ApiError(noAnswerMessage("GET", "/finance/files"), 0);
  }
  if (!res.ok) throw new ApiError(res.status === 404 ? "File not found" : `Couldn't open the file (${res.status})`, res.status);
  return res.blob();
}

// Investor

export type FeedStatus = "searching" | "accepted" | "picked_up" | "completed" | "cancelled_rider" | "cancelled_driver" | "cancelled_admin" | "no_driver";

export interface FeedRow {
  ref: string;
  requestedAt: string;
  type: "LONE" | "SHARED";
  booking: "LIVE" | "SCHEDULED";
  pickup: string;
  dropoff: string;
  seats: number;
  farePesewas: number | null;
  fareFinal: boolean;
  status: FeedStatus;
  statusLabel: string;
  driver: string | null;
  times: { requested: string; accepted: string | null; driverArrived: string | null; pickedUp: string | null; completed: string | null; cancelled: string | null; noDriver: string | null };
}

export interface RequestsFeed {
  day: string;
  generatedAt: string;
  total: number;
  counts: Record<FeedStatus, number>;
  statuses: Array<{ status: FeedStatus; label: string }>;
  requests: FeedRow[];
}

export const getRequestsFeed = (token: string, day: string, status: FeedStatus | "") =>
  get<RequestsFeed>(token, `/investor/requests?day=${day}${status ? `&status=${status}` : ""}`);

// Activity log

export type ActivityKind = "logins" | "pages" | "files" | "finance" | "users" | "actions";

export interface ActivityRow {
  id: string;
  at: string;
  actor: { id: string; name: string; kind: "admin" | "portal" | "other" | "unknown"; role: string | null };
  action: string;
  target: string;
  targetPerson: string | null;
  entrySeq: number | null;
  reason: string | null;
  ip: string | null;
  userAgent: string | null;
}

export interface ActivityPage {
  rows: ActivityRow[];
  nextBefore: string | null;
  people: Array<{ id: string; name: string; kind: "admin" | "portal"; role: string }>;
}

export const getActivity = (token: string, query: string) => get<ActivityPage>(token, `/admin/activity${query ? `?${query}` : ""}`);

// ── December launch bonus (2026-12-03) ───────────────────────────────────────

export interface BonusSettings {
  enabled: boolean;
  tiers: BonusTier[];
  startsOn: string | null;
  endsOn: string;
  minTripMeters: number;
  maxPerRiderPerDay: number;
  updatedAt: string | null;
  updatedBy?: string | null;
}

export interface BonusDriverDay {
  day: string;
  driver: { userId: string; driverId: string | null; name: string; plate: string | null };
  riders: number;
  countedRiders: number;
  tierRiders: number | null;
  bonusPesewas: number;
  faresPesewas: number;
  commissionPesewas: number;
  /** commission − bonus that day: below 0, CampusRide owes the driver. */
  netPesewas: number;
  final: boolean;
}

export interface BonusReport {
  generatedAt: string;
  settings: BonusSettings;
  totals: { bonusPesewas: number; faresPesewas: number; commissionPesewas: number; owedToDriversPesewas: number; driversOwed: number };
  perDay: Array<{ day: string; drivers: number; driversPaid: number; riders: number; bonusPesewas: number; faresPesewas: number; commissionPesewas: number }>;
  perWeek: Array<{ weekOf: string; days: number; bonusPesewas: number; faresPesewas: number; commissionPesewas: number }>;
  perDriverDay: BonusDriverDay[];
  drivers: Array<BonusDriverDay["driver"] & { balancePesewas: number; bonusAllTimePesewas: number; paidOutPesewas: number }>;
}

/** Totals only (investors). */
export interface BonusTotals {
  generatedAt: string;
  settings: Pick<BonusSettings, "enabled" | "startsOn" | "endsOn" | "tiers">;
  bonusPesewas: number;
  owedToDriversPesewas: number;
  driversOwed: number;
  perDay: Array<{ day: string; drivers: number; driversPaid: number; riders: number; bonusPesewas: number }>;
  perWeek: Array<{ weekOf: string; days: number; bonusPesewas: number }>;
}

export const getBonusReport = (token: string, period: string) => get<BonusReport>(token, `/admin/bonus?${period}`);
export const getBonusTotals = (token: string, period: string) => get<BonusTotals>(token, `/investor/bonus?${period}`);
export const saveBonusSettings = (token: string, input: Omit<BonusSettings, "updatedAt" | "updatedBy" | "startsOn"> & { startsOn?: string | null }) =>
  request<BonusSettings>("/admin/bonus/settings", { method: "PUT", body: JSON.stringify(input) }, token);

/** Records money CampusRide paid a driver it owes. */
export const recordPayout = (token: string, input: { driverId: string; amountPesewas: number; method: CashMethod; note: string | null; paidAt?: string }) =>
  post<{ payout: { id: string; amountPesewas: number; paidAt: string } }>(token, "/admin/cash/payouts", input);
