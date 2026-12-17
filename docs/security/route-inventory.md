# Route and socket-event inventory

Every HTTP route and every Socket.io event the server handles: whether it
needs a login, which roles may use it, what it lets a person touch, and how
often. Written for the owner and anyone changing the server.

**This list is checked by a test.** `apps/server/src/routes/authorization.test.ts`
fails if a route exists that is not in these tables, if a row names a route
that no longer exists, or if the **Login** column disagrees with the code. Add
the row in the same change as the route.

Last reviewed: 2026-10-16 (pre-launch hardening, Stages 1–5).

## How to read it

- **Login.** `Yes` = an access token (`Authorization: Bearer …`) for an
  account that still exists. Deleted accounts are refused even with an
  unexpired token. An OTP verification token is not a login: it is refused
  everywhere a login is needed.
- **Roles.** Checked against the account's role **in the database**, not the
  role written into the token, so removing someone's admin role takes effect
  within seconds.
- **Ownership rule.** What the person may touch. When the request names
  someone else's ride, seat or rating, the answer is **404 with the same body
  as for something that doesn't exist**, so trying ids confirms nothing. A
  wrong *role* gets 403 instead: that refuses a kind of request, not someone's
  resource.
- **Input.** Every route checks what it is sent against a schema (no
  unlisted fields, length limits, id and coordinate formats) after the login
  check: [validation-and-errors.md](validation-and-errors.md).
- **Rate limit.** Counted per **person**: the phone number before login,
  the account after. "Account default" is 120 requests a minute per account
  on any signed-in route. "IP backstop" is 1,000 requests per 15 minutes per
  IP address, only on routes nobody is signed in to, and only when the real
  client address is known — high enough that a whole hostel on one Wi-Fi
  never meets it. Every number is a setting; the full list, and how a 429
  looks, is in [rate-limits.md](rate-limits.md). In development and tests the
  limits are 10x looser.

## Public (no login)

| Route | Login | Roles | Ownership rule / what protects it | Rate limit |
|---|---|---|---|---|
| `GET /health` | No | — | Returns `{status, app}` only. Render's liveness check; never touches the database. | none (Render polls it) |
| `GET /health/ready` | No | — | Also checks the database (`SELECT 1`, at most 3 s): `{status, app, database}`, 503 when it can't be reached. No error details. For UptimeRobot. | none (UptimeRobot polls it) |
| `GET /app/min-version` | No | — | Per app and platform, the lowest store version still allowed and the store link, from the `MIN_VERSION_*` / `STORE_URL_*` Render variables (docs/runbooks/releasing.md). Not secret, the same for everyone; reads nothing from the database. | IP backstop |
| `GET /app/config` | No | — | The number the apps' "Call support" dials, from the `SUPPORT_PHONE` Render variable (default +233548608146), and `service`: whether riders can book now (service hours — open, reason, next opening, closing time, closed message). Not secret, the same for everyone; one cached database read (10 s) and, in open hours, a count of online drivers. | IP backstop |
| `GET /launch-status` | No | — | Launch mode in force (`OFF`, `COUNTDOWN`, `LIVE`), the launch time during a countdown, and the server's clock. Not secret, the same for everyone; one cached database read (10 s). | IP backstop |
| `POST /auth/request-otp` | No | — | Sends a code to the phone given. | per number: 1 per 60 s, 5 / 15 min, 10 / 24 h (an admin's number: 3 / 15 min, 6 / 24 h); per IP: 200 codes / 15 min; IP backstop |
| `POST /auth/verify-otp` | No | — | Returns a 5-minute verification token for that phone only. 5 wrong tries burns the code. | per number: 10 / 15 min (an admin's: 5); IP backstop |
| `POST /auth/verify-code` | No | — | The apps' one phone entry. Checks the code exactly as `/auth/verify-otp` does (purpose LOGIN), then: an open account gets a session, as `/auth/login`; no account (or a deleted one) gets a 5-minute SIGNUP verification token for `/auth/signup`. Whether a number has an account is only said after the right code: `/auth/request-otp` answers the same for every number. Refuses ADMIN accounts not on `ADMIN_PHONE_ALLOWLIST`; attempts about an admin's number are recorded. | per number: 10 / 15 min verifying (an admin's: 5), then 10 / 15 min signing in (with sign-ups); IP backstop |
| `POST /auth/signup` | No | — | Needs a verification token for the same phone, and `ageAndTermsConfirmed: true` ("I'm 18 or older and I agree to the Terms and Privacy Policy"), recorded on the account with the terms version. Role can only be RIDER or DRIVER; a new driver is never approved. | per number: 10 / 15 min (with log-ins); IP backstop |
| `POST /auth/login` | No | — | Needs a verification token for the same phone. Refuses deleted accounts, and ADMIN accounts not on `ADMIN_PHONE_ALLOWLIST`. From the admin site (`X-CampusRide-Client: admin`), only an allowed ADMIN account gets a session. Attempts from the admin site, or about an admin's number, are recorded. | per number: 10 / 15 min (with sign-ups); IP backstop |
| `POST /auth/refresh` | No | — | The refresh token is the credential. One-time use; re-using one revokes that whole login. Refuses deleted accounts. | per login: 10 / 15 min; per account: 30 / 15 min; IP backstop |
| `POST /auth/logout` | No | — | The refresh token is the credential; only that token's own push token is removed. | IP backstop |
| `POST /auth/passkey/options` | No | — | A single-use challenge (5 minutes) for signing in to the admin site with a passkey. Nothing about any account. | IP backstop |
| `POST /auth/passkey/login` | No | — | The passkey's signature is the credential. Gives an admin session only to an open ADMIN account on ADMIN_PHONE_ALLOWLIST; every attempt is in "Admin logins". | IP backstop |
| `POST /demo/otp/send` | No | — | Showcase demo only, separate table from real logins. | its own (per phone 1 / min and 5 / day, per IP 10 / hour, all phones 300 / day); IP backstop |
| `POST /demo/otp/verify` | No | — | As above. 5 wrong tries burns the code. | IP backstop |
| `POST /webhooks/moolre` | No | — | **Not registered in production** (payments are off). When on, Moolre's shared secret is the credential, compared in constant time. | IP backstop |
| `POST /webhooks/paystack` | No | — | Paystack's payment events. The credential is the `x-paystack-signature` header: HMAC-SHA512 of the raw body with `PAYSTACK_SECRET_KEY`, compared in constant time; anything else gets 401. Even then nothing is trusted from the body but the reference: a payment is credited only after Paystack's verify endpoint confirms it (amount, GHS, reference), once per reference. | IP backstop |
| `POST /ussd/callback` | No | — | **Not registered in production** (`ENABLE_USSD` is off). Has no authentication of its own; must not be switched on until Moolre's gateway IPs or a secret are checked. | per subscriber: 30 / min; IP backstop |
| `GET /track/:token` | No | — | The 32-character random token is the credential. Shows one rider's own SOS trip: their name and stops (place names only), driver name, vehicle and plate, status. Never coordinates, fares, the driver's number or other riders. Works while the ride is going on and for `TRACKING_LINK_TTL_HOURS` (default 24) after it ends, then answers 410. | per link: 120 / 15 min (the page refreshes every 15 s); IP backstop |
| `GET /wrapped/:token/card.png` | No | — | The token (`<userId>.<HMAC under JWT_SECRET>`) is the credential; it can't be guessed or forged. The rider's Wrapped share card (PNG): rider type, time type, ride count, top destination, top-100 place, first name. Never money, pickups, home, phone, surname or other riders. 404 while Wrapped is off. | per link: 300 / 15 min; IP backstop |
| `GET /w/:token` | No | — | Same token. A page showing that card, with the card as its link preview (Open Graph), for Android sharing. `noindex`. | per link: 300 / 15 min (shared with the card); IP backstop |

## Any signed-in account

Campus reference data. Nobody's personal information.

| Route | Login | Roles | Ownership rule | Rate limit |
|---|---|---|---|---|
| `GET /zones` | Yes | any | Campus zones. | account default |
| `GET /zones/routes` | Yes | any | Precomputed roads between zones. | account default |
| `GET /places` | Yes | any | Campus landmarks. | account default |
| `GET /places/search` | Yes | any | Campus landmarks. | account default |
| `GET /service-area` | Yes | any | The service-area outline. | account default |
| `POST /routes/legs` | Yes | any | Draws a road through points the caller sends; reveals nobody else's position. | 120 / 15 min; account default |

## The caller's own account

Nothing in the request can point these at another person: the account is
always the one in the token.

| Route | Login | Roles | Ownership rule | Rate limit |
|---|---|---|---|---|
| `GET /me` | Yes | any | Own account only. | account default |
| `GET /me/service-status` | Yes | any | Service hours in force now (as `service` in `GET /app/config`), plus `exempt` (review demo and admin accounts book whatever the hours) and `notifyMe` (this account asked to be told at the next opening). Own account only. | account default |
| `POST /me/service-notify` | Yes | RIDER | "Notify me when you open": puts the caller's own account on the list for one "We're open!" push at the next opening. Refused (409) while riders can book. | account default |
| `DELETE /me/service-notify` | Yes | any | Takes the caller's own account off that list. | account default |
| `GET /me/launch-status` | Yes | any | As `GET /launch-status`, plus `canRide`: whether this account may book now (review demo, admin and early-access accounts can during the countdown). Own account only. | account default |
| `GET /me/wrapped` | Yes | RIDER | Own Wrapped story (own requests, trips, places, own rank and rider number only) and own share links; `{ enabled: false }` while Wrapped is off. Cached 1 h per rider. | account default |
| `PATCH /me` | Yes | any | Own name and emergency contact only. Any other field sent (role, phone, ids) is ignored. | 20 / hour; account default |
| `POST /me/terms` | Yes | any | Own account only: records "I'm 18 or older and I agree to the Terms and Privacy Policy" (time and terms version) for an account from before sign-up asked. | 20 / hour; account default |
| `POST /me/deletion-code` | Yes | any | Texts a confirmation code to the account's **own** phone (never a number from the request); answers with it masked. Refused while a ride is active, before any text is sent. | 5 / hour; the login-code limits for that number; account default |
| `DELETE /me` | Yes | any | Own account only, with the code from `/me/deletion-code`. Refused while a ride is active. Hides the account at once (sessions, push tokens, SOS links gone; name and number replaced), keeps what a safety dispute needs out of sight for 90 days, then erases it ([deleteAccount.ts](../../apps/server/src/services/auth/deleteAccount.ts)). Closes the account's open sockets. | 5 / hour; account default |
| `PUT /me/push-token` | Yes | any | Registers this phone's token to the caller (see "Accepted for now"). Rider tokens only for riders, driver tokens only for drivers. | 30 / 15 min; account default |
| `DELETE /me/push-token` | Yes | any | Removes the token only if it is the caller's. | 30 / 15 min; account default |
| `POST /driver/profile` | Yes | DRIVER | Own vehicle details only. A photo must be the driver's own upload. Approval and online status can't be set here. | 20 / hour; account default |
| `PATCH /driver/profile` | Yes | DRIVER | As above. | 20 / hour; account default |
| `PATCH /driver/availability` | Yes | DRIVER | Own online status; going online needs an approved, complete profile. | account default |
| `PATCH /driver/zone` | Yes | DRIVER | Own current zone. | account default |
| `GET /driver/rides/active` | Yes | DRIVER | Own current trip. Riders' phone numbers only for riders still to be picked up or in the car. | account default |
| `GET /driver/rides/history` | Yes | DRIVER | Own completed trips; place names only. Optional `since` lists only trips since then (at most 8 days back); the summary is always all time. | account default |
| `GET /driver/balance` | Yes | DRIVER | Own commission balance, the rules (limit, warning, enforcement, fee), the payment quote, a payment still going, the latest payment or waiver, and the history. First brings own unfinished payments up to date with Paystack's verify endpoint (each at most every 10 s). No admin notes. | account default |
| `GET /driver/bonus` | Yes | DRIVER | Own December launch bonus for today: riders carried, riders counted, the bonus so far, today's fares, the tiers and the first and last day. Brings own row for today up to date first. | account default |
| `POST /driver/balance/payments` | Yes | DRIVER | Starts paying own whole balance through Paystack (MoMo charge, or the hosted checkout page). The amount is locked on the server; only the last 4 digits of the number are kept. | account default; plus 5 / 15 min |
| `GET /driver/balance/payments/:reference` | Yes | DRIVER | One of own commission payments; while it's unfinished, asks Paystack's verify endpoint about own unfinished payments (each at most every 10 s), expires ones over 30 minutes old, and stops one overtaken by a waiver or another payment. Another driver's reference is "not found". | account default |
| `POST /driver/balance/payments/:reference/otp` | Yes | DRIVER | The code a network asked for, for own payment. Another driver's reference is "not found". | account default; plus 5 / 15 min |
| `GET /driver/rides/eligible` | Yes | DRIVER | Requests offered to this driver (online, approved, nearby zone, not declined). First names and place names, never pins. | account default |
| `GET /driver/scheduled` | Yes | DRIVER | The Schedule tab: the scheduled cars this driver accepted (riders' first names, seats and place names, never pins) and the open scheduled cars offered to drivers, with whether this driver can accept each. | account default |
| `POST /driver/scheduled/:id/accept` | Yes | DRIVER | Accepts an open, offered scheduled car (first wins; online drivers only; refused within the driver gap of another scheduled car they hold). A car another driver holds answers 409. | 60 / 15 min; account default |
| `POST /driver/scheduled/:id/cancel` | Yes | DRIVER | The driver who accepted a scheduled car gives it back before it starts: it is open again and its riders are told. Anyone else gets 404. | account default |
| `GET /driver/settings` | Yes | DRIVER | The driver's own settings: "Auto-add riders on my way" (their choice, else the admin default). | account default |
| `PATCH /driver/settings` | Yes | DRIVER | Saves the driver's own "Auto-add riders on my way". | account default |
| `GET /driver/next-trip` | Yes | DRIVER | The next-trip offer open to this driver and their own queued next trip (names, zones and fare only; no rider pins). | account default |
| `GET /driver/requests/board` | Yes | DRIVER | The request board: every open request on campus still searching (not ones this driver declined), with whether this driver can take each now. First names and place names, never pins. Empty when offline or while CampusRide is closed. | account default |
| `GET /rides/mine` | Yes | RIDER | Own bookings only. | account default |
| `GET /rides/active` | Yes | RIDER | Own current ride (as booker or passenger), own stops only. | account default |
| `GET /rides/nearby-cars` | Yes | RIDER | Up to 20 available cars on campus for the Home map: a key that changes every 5 minutes, a position moved 10-25 m, and a heading. No driver id, name, plate or number. Empty while the rider has a ride going on. Positions come from drivers' sockets, kept in memory only. | 1 / 5 s (instead of the account default) |
| `POST /rides` | Yes | RIDER | Books for the caller only; one active ride at a time. Rider, driver, status and fares can't be set by the app (the server sets the fare: far-trip pricing). A refusal writes an anonymous record (reason, place names and zones; no rider, phone or pin). | 12 / hour (and one active ride at a time); account default |
| `POST /rides/quote` | Yes | RIDER | The price of Shared and Ride alone for a pickup and drop-off, before booking (worked out on the server). While booking is blocked (closed, no drivers, before launch) it also writes an anonymous refused-booking record, once per rider and trip per 30 min (a hash in memory only says which). | account default |
| `POST /uploads/driver-photo/signature` | Yes | DRIVER | Signs an upload that can only land at this driver's own image id. | 10 / hour; account default |
| `POST /uploads/driver-photo/failure` | Yes | DRIVER | Logs the driver's own upload error. | account default |

## Someone's ride, seat or rating

The request names a resource. If it isn't the caller's: **404**, same body as
"doesn't exist", nothing changes. Each row has a cross-user case in
`authorization.test.ts`.

| Route | Login | Roles | Ownership rule | Rate limit |
|---|---|---|---|---|
| `GET /rides/:id` | Yes | RIDER | The booking rider or a rider with a seat on it. Other riders' pins are blanked. The driver's number is shown during the trip and for 24 h after it completes; never on a cancelled ride. | account default |
| `GET /rides/:id/search-status` | Yes | RIDER | The booking rider only. How their search is going, for the "Finding your driver" screen: how many drivers it was shown to and still have it, nearby or campus-wide, how many cars were checked, the nearest free-seat car to the nearest 100 m, whether drivers are busy on trips, whether anyone nearby has waited longer, the usual wait (7-day median to 75th percentile) and the free wait at pickup. Map cars as `GET /rides/nearby-cars` (key changing every 5 min, position moved 10-25 m). No driver ids, names or exact positions. `{ status: null }` once the ride is not searching. Also sent as `ride:search_status` to the rider's own socket room. | account default |
| `POST /rides/:id/decision` | Yes | RIDER | The booking rider only. | account default |
| `POST /rides/scheduled/options` | Yes | RIDER | The schedule screen for the caller's trip (pins/places in the body): today's and tomorrow's arrive-by slots, seats already going their way, cars with a driver they can join (driver's first name), the prices for 1-3 seats, and whether they are stopped from scheduling. | account default |
| `POST /rides/scheduled` | Yes | RIDER | Books 1-3 Shared seats for an arrive-by slot for the caller (joins a car going the same way or starts one). | 12 / hour; account default |
| `GET /rides/scheduled/mine` | Yes | RIDER | The caller's upcoming scheduled ride (seats filled, status, driver's first name and car, pickup window), and whether the intro may show. | account default |
| `POST /rides/scheduled/:id/cancel` | Yes | RIDER | The booking rider cancels their scheduled seats (free until 30 minutes before, then a strike). Anyone else gets 404. | 12 / hour; account default |
| `POST /rides/scheduled/:id/coming` | Yes | RIDER | The booking rider says "I'm coming"; their driver's Schedule tab shows it. Anyone else gets 404. | account default |
| `POST /rides/:id/cancel` | Yes | RIDER | The booking rider, or a rider with a seat on the ride (or whose own request was merged into it). A rider with a seat in a car someone else booked, or in their own car others are in, cancels only their own seat before pickup and the car carries on; a rider alone in their own request cancels the ride. Anyone else gets 404. | 12 / hour; account default |
| `POST /rides/:id/switch` | Yes | RIDER | The booking rider only. | 10 / 15 min; account default |
| `POST /rides/:id/initiate-payment` | Yes | RIDER | The booking rider or a passenger, for their own fare. Answers "cash only" while payments are off. | 15 / 15 min; account default |
| `GET /rides/:id/payment-status` | Yes | RIDER | The booking rider or a passenger; their own payment only. | account default |
| `POST /rides/:id/sos` | Yes | RIDER | Anyone who was on the ride, even if their seat was cancelled: an ownership rule must never block an emergency. The link sent is about the person who pressed SOS. | **never limited**; a repeat press within 2 min doesn't text the same people again |
| `POST /ratings` | Yes | any | A rider who took the completed trip rates its driver, once per trip (sending again corrects it). A rider whose seat was cancelled gets 403. | 20 / hour; account default |
| `POST /ratings/rider` | Yes | DRIVER | The trip's own driver rates a rider who was carried, once per rider per trip. | 20 / hour; account default |
| `GET /rides/:id/rateable-riders` | Yes | DRIVER | The trip's own driver; lists only riders who were carried. | account default |
| `POST /rides/:id/claim` | Yes | DRIVER | An open request (see "Accepted for now"). A trip another driver holds answers 409 "taken" and is not touched. | 60 / 15 min; account default |
| `POST /rides/:id/reject` | Yes | DRIVER | Records only the caller's own decline of an open request. | 120 / 15 min; account default |
| `POST /rides/:id/arrived` | Yes | DRIVER | The trip's own driver. | account default |
| `POST /rides/:id/depart` | Yes | DRIVER | The trip's own driver (nothing about another driver's trip, not even its type, is answered). | account default |
| `POST /rides/:id/complete` | Yes | DRIVER | The trip's own driver. | account default |
| `GET /rides/:id/fill-suggestions` | Yes | DRIVER | The car's own driver. Other open shared requests appear by first name and place name only. | account default |
| `GET /rides/:id/add-preview` | Yes | DRIVER | The car's own driver. The rider being considered is shown by place name, never their pin. | account default |
| `POST /rides/:id/add-passenger` | Yes | DRIVER | The car's own driver. | account default |
| `POST /rides/:id/passengers/:passengerId/arrived` | Yes | DRIVER | The car's own driver, for a seat on that car. Optional `{ lat, lng }` (the phone now) for the wait timer's 100 m check. | account default |
| `POST /rides/:id/passengers/:passengerId/pickup` | Yes | DRIVER | As above. | account default |
| `POST /rides/:id/passengers/:passengerId/dropoff` | Yes | DRIVER | As above. | account default |
| `POST /rides/:id/passengers/:passengerId/cancel` | Yes | DRIVER | As above (the assigned driver only, before pickup). "Cancel pickup" with a reason: the rider's request searches again for another driver; recorded as a `DriverCancellation`. With `{ reason: "NO_SHOW" }`: "Rider didn't show", unchanged. | account default |
| `POST /rides/:id/passengers/:passengerId/no-show` | Yes | DRIVER | As above (older app builds). | account default |
| `POST /rides/:id/passengers/:passengerId/undo` | Yes | DRIVER | As above; only shortly after the step, never the trip's last drop-off. | account default |
| `POST /rides/:id/next-trip/accept` | Yes | DRIVER | A busy driver accepts the next-trip offer made to them: queued until their trip ends. Only the driver holding the offer, with no other next trip queued; anyone else gets 409 and nothing changes. | 60 / 15 min; account default |
| `POST /rides/:id/next-trip/give-back` | Yes | DRIVER | The driver gives back their own queued next trip: the request searches again and is never offered to them again. Anyone else gets 404. | 120 / 15 min; account default |
| `POST /rides/:id/passengers/:passengerId/undo-add` | Yes | DRIVER | The car's driver undoes a rider who was auto-added (fill moving cars first) within 15 s, before pickup: no penalty, the rider's request searches again. Anyone else gets 404. | account default |

## Admin

Two keys, both needed: the account's role is ADMIN in the database **and**
its phone is on `ADMIN_PHONE_ALLOWLIST` (set on Render). Anyone else gets 403,
riders and unlisted admins alike. Every change writes an `AdminAuditLog` row
in the same transaction. Admin sessions are short: a 10-minute access token
renewed while in use, ended after 30 days unused (`ADMIN_SESSION_DAYS`), on
sign-out, or by "Sign out everywhere" (which also stops its access tokens at once).
See [admin-and-secrets.md](admin-and-secrets.md).

| Route | Login | Roles | Ownership rule | Rate limit |
|---|---|---|---|---|
| `GET /admin/drivers/pending` | Yes | ADMIN | All drivers awaiting approval. | account default |
| `POST /admin/drivers/:id/approve` | Yes | ADMIN | Any driver; audit-logged. | account default |
| `POST /admin/drivers/:id/reject` | Yes | ADMIN | Any driver; audit-logged; takes them offline. | account default |
| `GET /admin/rides` | Yes | ADMIN | All rides, filtered (status, type, zone, driver, rider phone, ride id, period) and paginated; phone numbers masked. More than 200 rows (the CSV) needs a period of at most 92 days. | account default; an export also counts against 20 / 15 min |
| `GET /admin/places` | Yes | ADMIN | All places. | account default |
| `POST /admin/places` | Yes | ADMIN | Audit-logged. | account default |
| `PATCH /admin/places/:id` | Yes | ADMIN | Audit-logged. | account default |
| `GET /admin/audit/logins` | Yes | ADMIN | Every attempt to sign in to the admin site, with time, IP and device (for spotting a stranger). | account default |
| `GET /admin/rate-limits` | Yes | ADMIN | A phone number's limits in use (and its account's). Audit-logged. | account default |
| `POST /admin/rate-limits/clear` | Yes | ADMIN | Clears one number's and its account's limits, nobody else's. Audit-logged. | account default |
| `GET /admin/account-deletion` | Yes | ADMIN | The open account on a number (name, role, joined), for an emailed deletion request, and whether it can be deleted now. Audit-logged. | account default |
| `POST /admin/account-deletion/code` | Yes | ADMIN | Texts that number an account-deletion code (valid 30 minutes). Refused for admin accounts and during a ride. Audit-logged. | account default; plus the number's code limits (as `POST /auth/request-otp`) and the per-IP code cap |
| `POST /admin/account-deletion/verify` | Yes | ADMIN | Checks the code the person emailed back; a right one returns a 5-minute token for that account and that admin only. 5 wrong tries burns the code. Audit-logged, never the code. | account default; plus the number's code-check limit |
| `POST /admin/account-deletion/delete` | Yes | ADMIN | Closes that one account with the token, exactly as in-app deletion does. Refused for admin accounts and during a ride. Audit-logged. | account default |
| `GET /admin/launch` | Yes | ADMIN | Launch mode as stored, as in force now, who last changed it, and how many riders have early access. | account default |
| `PUT /admin/launch` | Yes | ADMIN | Sets the launch mode; a countdown needs a launch time in the future. Audit-logged (`launch.update`, before and after). | account default |
| `GET /admin/early-access` | Yes | ADMIN | One phone number's account and whether it has early access. | account default |
| `POST /admin/early-access` | Yes | ADMIN | Gives or takes away one rider's early access (rider accounts only). Audit-logged (`early_access.grant` / `early_access.revoke`). | account default |
| `POST /admin/early-access/all-riders` | Yes | ADMIN | Gives early access to every open rider account that exists now (not review demo accounts). Audit-logged once with the count (`early_access.grant_all`). | account default |
| `GET /admin/service-hours` | Yes | ADMIN | Service hours as stored (weekly schedule, override, closed message, no-drivers switch), the state in force, drivers online and how many riders asked to be notified. | account default |
| `PUT /admin/service-hours` | Yes | ADMIN | Saves the weekly schedule, closed message and "block when no drivers are online". Audit-logged (`service_hours.update`, before and after). | account default |
| `PUT /admin/service-hours/override` | Yes | ADMIN | Open now / Close now (until the next scheduled change) or back to the schedule. Audit-logged (`service_hours.override`). | account default |
| `PUT /admin/launch/push` | Yes | ADMIN | Switches the one-time launch push ("CampusRide is live!") on or off. Refused once CampusRide is already Live or the push has gone out. Audit-logged (`launch.push.enable` / `launch.push.disable`). | account default |
| `GET /admin/wrapped` | Yes | ADMIN | The Wrapped setting: on/off, period end, title, who last changed it. | account default |
| `PUT /admin/wrapped` | Yes | ADMIN | Sets the Wrapped setting. Audit-logged (`wrapped.settings`, before and after). | account default |
| `GET /admin/notifications` | Yes | ADMIN | The notification send history (text, audience, counts; one number only masked) and this hour's use of the caps. | account default |
| `GET /admin/notifications/audience` | Yes | ADMIN | How many app installs a send would reach now; for one number, whose account it is (name, role, masked number). | account default |
| `POST /admin/notifications` | Yes | ADMIN | Sends a notification to all riders, all drivers, everyone, or one number's account; delivered in the background. Audit-logged (`notification.send`, with the text). | account default; plus 5 sends to "all" audiences per hour and 10 single-number/test sends per hour, for all admins together, counted from the history |
| `POST /admin/notifications/test` | Yes | ADMIN | Sends to the rider or driver account on the admin's own number only (none while that number is the admin account), and says why nothing arrived. Audit-logged (`notification.test`). | account default; plus the single-number/test cap |
| `GET /admin/passkeys` | Yes | ADMIN | The caller's own passkeys: name, synced or not, added, last used. No key material. | account default |
| `POST /admin/passkeys/options` | Yes | ADMIN | A single-use challenge to add a passkey to the caller's own account. | account default |
| `POST /admin/passkeys` | Yes | ADMIN | Adds a passkey to the caller's own account (public key only). Audit-logged (`admin.passkey.add`). | account default |
| `DELETE /admin/passkeys/:id` | Yes | ADMIN | Removes one of the caller's own passkeys; another admin's answers 404. Audit-logged (`admin.passkey.remove`). | account default |
| `GET /admin/summary` | Yes | ADMIN | The sidebar badges: open SOS count, drivers waiting for approval, commission still owed in total, launch mode, and whether the database answers. Cached 60 s. | account default |
| `GET /admin/search` | Yes | ADMIN | The top bar's search: a phone number, ride id, or a driver's name or plate (riders by name). At most 10 results, phone numbers masked. | account default |
| `GET /admin/overview` | Yes | ADMIN | Overview for a period (`from`/`to`, at most 400 days): requests vs a week earlier, fares and CampusRide's 15% of completed trips, requests and drivers online per hour, no-driver requests, latest 8 rides (phones masked). Cached 60 s per period. | account default |
| `GET /admin/live` | Yes | ADMIN | The live map: online drivers' exact positions and app status, trips under way, requests waiting (offered/declined counts). From the server's memory; the database part is read at most once a minute for everyone. | account default |
| `GET /admin/system` | Yes | ADMIN | Read-only facts for Settings: app minimum versions, review demo mode on/off (setting names only), server commit and start time. | account default |
| `GET /admin/audit` | Yes | ADMIN | The audit log, newest first, filtered by action, admin and text; phone numbers masked. Paginated. | account default |
| `GET /admin/rides/:id` | Yes | ADMIN | One ride in full: timeline, offers and answers, seats and fares, exact pins and route, ratings, SOS, tracking links. | account default |
| `POST /admin/rides/:id/cancel` | Yes | ADMIN | Cancels a whole ride in any active status, with a required reason. Riders and driver told. Audit-logged (`ride.cancel`). | account default; plus 60 changes / 15 min |
| `POST /admin/rides/:id/seats/:seatId/cancel` | Yes | ADMIN | Cancels one rider's seat (any status but dropped off), with a required reason; on a merged request's leftover seat, the rider's seat in the car it joined too. Audit-logged (`ride.seat.cancel`). | account default; plus 60 changes / 15 min |
| `GET /admin/supply-demand` | Yes | ADMIN | Supply & demand for a period: requests, got a driver, median time to a driver, no-driver heat grid, driver-hours online, per-zone verdict. Cached 60 s per period. | account default |
| `GET /admin/cancellations` | Yes | ADMIN | Cancellations for a period: who, why, before/after a driver took it, by hour, the cancelled rides (phones masked). Cached 60 s per period. | account default |
| `GET /admin/places/activity` | Yes | ADMIN | Pickups and drop-offs for a period on a ~55 m grid, and the busiest places. Cached 60 s per period. | account default |
| `GET /admin/drivers` | Yes | ADMIN | Every driver with the period's trips, hours online, earnings, acceptance, reply time, rating (phones masked). Cached 60 s per period. | account default |
| `GET /admin/drivers/:id` | Yes | ADMIN | One driver (by Driver or User id): details incl. phone, the period's stats, balance owed, recent trips, sessions, offers, days with a location trail. Cached 60 s. | account default |
| `GET /admin/drivers/:id/trail` | Yes | ADMIN | One driver's location trail for one Accra day (`day=YYYY-MM-DD`). Audit-logged (`driver.trail.view`). | account default; plus 60 trails / hour |
| `POST /admin/drivers/:id/suspend` | Yes | ADMIN | Suspends a driver with a required reason: offline at once, refused going online until lifted. Audit-logged (`driver.suspend`). | account default; plus 60 changes / 15 min |
| `POST /admin/drivers/:id/unsuspend` | Yes | ADMIN | Lifts a suspension, with a required reason. Audit-logged (`driver.unsuspend`). | account default; plus 60 changes / 15 min |
| `GET /admin/cash` | Yes | ADMIN | Cash owed: still owed in total, the period's 15% and payments, every driver's balance and status. Cached 60 s per period. | account default |
| `GET /admin/cash/payments` | Yes | ADMIN | The payments ledger by period and driver, with reversals. Paginated. | account default |
| `POST /admin/cash/payments` | Yes | ADMIN | Records cash a driver handed over (amount, method, note, date). Never edited or deleted. Audit-logged (`cash.payment.record`). | account default; plus 60 changes / 15 min |
| `POST /admin/cash/payments/:id/reverse` | Yes | ADMIN | Reverses a payment with a negative entry and a required reason; once per payment. Audit-logged (`cash.payment.reverse`). | account default; plus 60 changes / 15 min |
| `POST /admin/cash/payouts` | Yes | ADMIN | Records money CampusRide paid a driver it owes (launch bonus beyond their commission); never more than it owes them now. Reversed like a payment. Audit-logged (`cash.payout.record`). | account default; plus 60 changes / 15 min |
| `POST /admin/cash/waive-all` | Yes | ADMIN | Waives every driver's whole balance (a WAIVER row each) with a required reason. Audit-logged (`cash.waive.all`). | account default; plus 60 changes / 15 min |
| `GET /admin/drivers/:id/ledger` | Yes | ADMIN | One driver's balance history: commissions, payments, waivers, reversals, with notes and who recorded each. | account default |
| `POST /admin/drivers/:id/waive` | Yes | ADMIN | Waives some or all of one driver's balance (never more than owed) with a required reason. Audit-logged (`cash.waive`). | account default; plus 60 changes / 15 min |
| `GET /admin/commission-settings` | Yes | ADMIN | The commission rules: debt limit, warning level, enforcement, Paystack fee and cap; whether a Paystack key is set (never the key). | account default |
| `PUT /admin/commission-settings` | Yes | ADMIN | Saves the commission rules (bounds checked). Audit-logged (`commission.settings`, before → after). | account default; plus 60 changes / 15 min |
| `GET /admin/kpis` | Yes | ADMIN | The investor KPIs for a period (sign-ups, requesters, riders served, repeat, requests, completed, completion and no-driver %, GMV, riders per car trip, active drivers, median time to accept), per-day and per-hour series, top places, funnel and retention; week-1 report definitions, test data left out. No names or phones. Cached 60 s per period. | account default |
| `GET /admin/commission-terms` | Yes | ADMIN | The commission rate, whether commission is waived and from which day, and the all-time waived / charged totals. | account default |
| `PUT /admin/commission-terms` | Yes | ADMIN | Saves the rate (0–50%) and the waiver (on from a day not in the future, or off). On marks trips completed from that day as waived (owed by nobody). Audit-logged (`commission.terms`, before → after). | account default; plus 60 changes / 15 min |
| `GET /admin/payouts` | Yes | ADMIN | The period's top-ups paid to drivers (with who recorded or removed each), and fares − commission due + top-ups per driver and per day. Cached 60 s per period. | account default |
| `GET /admin/bonus` | Yes | ADMIN | The launch bonus report for a period: per driver per day (riders, tier, bonus, fares, commission, net), per day, per week, and each driver's balance now. Brings today's and yesterday's rows up to date first. | account default |
| `GET /admin/bonus/settings` | Yes | ADMIN | The launch bonus settings (on/off, tiers, first and last day, shortest trip, same-rider limit). | account default |
| `PUT /admin/bonus/settings` | Yes | ADMIN | Saves the launch bonus settings (turned on with no first day: today). Audit-logged (`bonus.update`). | account default; plus 60 changes / 15 min |
| `POST /admin/payouts` | Yes | ADMIN | Turned off (2026-12-03): always 410 `TOP_UPS_OFF` (the December launch bonus replaced top-ups). Records nothing. | account default; plus 60 changes / 15 min |
| `POST /admin/payouts/:id/remove` | Yes | ADMIN | Removes a top-up recorded by mistake, with a required reason; the row is kept, marked removed. Audit-logged (`payout.topup.remove`). | account default; plus 60 changes / 15 min |
| `GET /admin/settings/changes` | Yes | ADMIN | For each Settings section, the latest audit entry that changed it: when and which admin (by name). | account default |
| `GET /admin/admins` | Yes | ADMIN | The admin accounts: name, masked phone, when added, which one is the caller. | account default |
| `PATCH /admin/admins/:id` | Yes | ADMIN | Changes an admin account's display name (2–60 characters). Audit-logged (`admin.rename`, old → new). | account default; plus 60 changes / 15 min |
| `GET /admin/far-pricing` | Yes | ADMIN | The two Shared prices (normal, far) and the places in each far end (North, South). | account default |
| `PUT /admin/far-pricing` | Yes | ADMIN | Saves both Shared prices (GH₵1–100, far ≤ Ride alone) and exactly these far-end places (each North or South). New requests only. Audit-logged (`fares.update`). | account default; plus 60 changes / 15 min |
| `PUT /admin/distance-pricing` | Yes | ADMIN | Saves the distance prices for Shared (on/off, bands and cut-offs, 2- and 3-seat discounts). New bookings only. Audit-logged (`fares.distance.update`). | account default; plus 60 changes / 15 min |
| `POST /admin/distance-pricing/preview` | Yes | ADMIN | The road distance between two places (the Pricing page's preview). Read-only. | account default |
| `GET /admin/zone-neighbours` | Yes | ADMIN | Zones in service, the neighbour pairs dispatch uses, and the suggested pairs (from where the zones are). | account default |
| `PUT /admin/zone-neighbours` | Yes | ADMIN | Makes the neighbour pairs exactly these (every zone keeps at least one). Audit-logged (`zones.neighbours`). | account default; plus 60 changes / 15 min |
| `GET /admin/refused-bookings` | Yes | ADMIN | Refused bookings in a period, per day and per reason, and the most refused pickup zones. Anonymous records only. Cached 60 s per period. | account default |
| `GET /admin/dispatch-settings` | Yes | ADMIN | How long a request searches for a driver (seconds), the default and the bounds. | account default |
| `PUT /admin/dispatch-settings` | Yes | ADMIN | Saves the search window (1–30 minutes). Audit-logged (`dispatch.search_window`). | account default; plus 60 changes / 15 min |
| `GET /admin/wait-fee-settings` | Yes | ADMIN | The pickup wait fee settings (free wait seconds, fee in pesewas, no-show minutes), the defaults and the bounds. | account default |
| `PUT /admin/wait-fee-settings` | Yes | ADMIN | Saves them for waits that start from then on. Audit-logged (`ride.wait_fee`). | account default; plus 60 changes / 15 min |
| `GET /admin/scheduled` | Yes | ADMIN | Scheduled rides for one Accra day (`?day=YYYY-MM-DD`, default today): slots, totals, the last 14 days' counts, and every car with its riders: rider name and phone, booked at, arrive-by and estimated pickup, from → to, seats and price, status (with the cancel reason and note), the driver (name and phone) and when they accepted, give-backs and take-backs. No pins. | account default |
| `GET /admin/scheduled/tomorrow` | Yes | ADMIN | Overview's "Tomorrow's scheduled rides": tomorrow's (Accra) bookings, seats and cars, and the cars by estimated pickup time with pickup/drop-off zone names and riders' first names. No phones or pins. | account default |
| `GET /admin/scheduled/cars/:id` | Yes | ADMIN | One scheduled car in full (as in `GET /admin/scheduled`) and its timeline: bookings, offers, accepts, give-backs, take-backs, reminders, cancels with reasons, strikes, start, pickups, drop-offs. No pins. | account default |
| `GET /admin/schedule-settings` | Yes | ADMIN | The scheduled ride settings (on/off, the intro switch, slots, cutoff, grouping radius, offer thresholds and times, reminders, driver gap, free cancel, strikes), the defaults and the bounds. | account default |
| `PUT /admin/schedule-settings` | Yes | ADMIN | Saves them all at once. Audit-logged (`schedule.settings`). | account default; plus 60 changes / 15 min |
| `GET /admin/wait-fees` | Yes | ADMIN | Wait fees collected (pesewas, riders) and no-shows per Accra day in the period (`?from=&to=`). Counts only. | account default |
| `GET /admin/riders` | Yes | ADMIN | Rider totals for a period, sign-ups per day, and a page of riders (phones masked; search by phone or name). | account default |
| `GET /admin/riders/:id` | Yes | ADMIN | One rider in full, incl. their phone number: rides, ratings given, SOS. | account default |
| `GET /admin/safety` | Yes | ADMIN | Open SOS (any date) and the period's handled ones, SOS from before records, 1–2 star ratings. Cached 60 s per period. | account default |
| `POST /admin/sos/:id/handle` | Yes | ADMIN | Marks an SOS handled with a required note; once. Audit-logged (`sos.handle`). | account default; plus 60 changes / 15 min |

## Finance and investor portals

Portal users (the finance person, role FINANCE; the investor, role INVESTOR)
are not accounts in the apps: they are `PortalUser` rows created by an admin,
signing in with a phone number and a password. Their session token
(`crp_…`, stored only as a SHA-256) is checked against the database on every
request. It lasts `PORTAL_SESSION_DAYS` (30) from its last use (each request
renews it), and ends at once on sign-out, "Sign out everywhere", or when an
admin resets the password or turns the account off. It opens no rider,
driver or admin route (401 there). "Staff" routes take a portal session or
an admin's access token; the roles listed are enforced by
`middleware/staff.ts`, and riders and drivers get 403. Every sign-in (right
or wrong), sign-out, page view, file view and entry is in the activity log.

| Route | Login | Roles | Ownership rule / what protects it | Rate limit |
|---|---|---|---|---|
| `POST /portal/auth/login` | No | — | Phone + password; the same answer for a wrong number or a wrong password (one scrypt check either way). A turned-off account is refused. Every attempt is logged. | per number: 8 / 15 min; per IP: 40 / 15 min; IP backstop |
| `POST /portal/auth/logout` | Yes | FINANCE, INVESTOR | Ends the caller's own session. | account default |
| `GET /portal/me` | Yes | FINANCE, INVESTOR | The caller's own name and role. | account default |
| `GET /finance/summary` | Yes | ADMIN, FINANCE, INVESTOR | Balances per account, totals for a range, open mismatches. No personal data about riders or drivers. | account default |
| `GET /finance/entries` | Yes | ADMIN, FINANCE, INVESTOR | Entries with their balance checks and file names (never file bytes). | account default |
| `GET /finance/entries/:id` | Yes | ADMIN, FINANCE, INVESTOR | One entry. | account default |
| `GET /finance/files/:id` | Yes | ADMIN, FINANCE, INVESTOR | A receipt or balance screenshot's bytes (`no-store`, sandboxed). An upload not yet on an entry: only its uploader (404 otherwise). Logged as `file.open` / `file.download`. | account default |
| `POST /finance/uploads` | Yes | ADMIN, FINANCE | One image or PDF (≤ 6 MB, type from its first bytes), kept unattached until used in an entry by the same person. | 120 / hour |
| `POST /finance/entries` | Yes | ADMIN, FINANCE | Submits a locked entry (no route edits or deletes one; database triggers refuse it). Files must be the caller's own unused uploads. Sends the alert text. | 40 / 15 min |
| `GET /investor/requests` | Yes | ADMIN, INVESTOR | One day's ride requests: place names, seats, fare, type, outcome, stage times, "Driver N" codes. No names, phones, plates, GPS points, notes or ids; `privacyGuard` refuses an answer with a personal field. | account default |
| `GET /investor/kpis` | Yes | ADMIN, INVESTOR | The Overview KPIs (aggregates only). | account default |
| `GET /investor/bonus` | Yes | ADMIN, INVESTOR | The launch bonus: totals per day and week and what CampusRide owes drivers (aggregates only, no names). | account default |
| `GET /investor/supply-demand` | Yes | ADMIN, INVESTOR | Supply & demand (aggregates and zone names). | account default |
| `GET /investor/cancellations` | Yes | ADMIN, INVESTOR | Cancellation counts and reasons, without the list of rides. | account default |
| `GET /investor/refused-bookings` | Yes | ADMIN, INVESTOR | Refused bookings on Supply & demand: counts by reason and day, top pickup zones. Anonymous. | account default |
| `GET /investor/scheduled-tomorrow` | Yes | ADMIN, INVESTOR | The same as `GET /admin/scheduled/tomorrow` without riders' names: counts, estimated pickup times and zone names only. Anonymous. | account default |
| `GET /investor/scheduled` | Yes | ADMIN, INVESTOR | The same day view as `GET /admin/scheduled` with NO people: riders are "Rider 1", "Rider 2" in their car; no names, phone numbers, notes, account ids or slots with drivers' names. | account default |
| `GET /investor/scheduled/cars/:id` | Yes | ADMIN, INVESTOR | One car's timeline the same way ("Rider 2", "the driver"). | account default |
| `POST /activity/page-view` | Yes | ADMIN, FINANCE, INVESTOR | Records the page the caller opened (path only, no query). | account default |
| `GET /admin/portal-users` | Yes | ADMIN | Portal users with their full numbers, and when each last signed in. | account default |
| `POST /admin/portal-users` | Yes | ADMIN | Creates a FINANCE or INVESTOR user with a password (≥ 10 characters). Logged. | account default; plus 60 changes / 15 min |
| `POST /admin/portal-users/:id/password` | Yes | ADMIN | Sets a new password and ends all their sessions. Logged. | account default; plus 60 changes / 15 min |
| `POST /admin/portal-users/:id/disable` | Yes | ADMIN | Turns the account off and ends all its sessions. Logged. | account default; plus 60 changes / 15 min |
| `POST /admin/portal-users/:id/enable` | Yes | ADMIN | Turns it back on. Logged. | account default; plus 60 changes / 15 min |
| `POST /admin/portal-users/:id/sign-out` | Yes | ADMIN | "Sign out everywhere": ends every session of that portal user at once. Logged. | account default; plus 60 changes / 15 min |
| `POST /admin/me/sign-out-everywhere` | Yes | ADMIN | Ends every session of the caller's own admin account, this browser included; their access tokens stop working at once. Logged. | account default; plus 60 changes / 15 min |
| `POST /admin/finance/accounts` | Yes | ADMIN | Adds a finance account (its opening balance is an entry). Logged. | account default; plus 60 changes / 15 min |
| `GET /admin/finance/alerts` | Yes | ADMIN | Who gets the finance alert texts, with their numbers. | account default |
| `PUT /admin/finance/alerts` | Yes | ADMIN | Changes who gets them. Logged. | account default; plus 60 changes / 15 min |
| `GET /admin/activity` | Yes | ADMIN | The activity log: sign-ins, sign-outs, pages, files, entries, portal-user changes, every admin change; with IP and device; by person, date and kind. | account default |

## Socket.io

One connection per app, on the same address as the API. Tested in
`apps/server/src/realtime/rideSocket.integration.test.ts`.

**Handshake.** The app sends its access token. The server refuses the
connection (`connect_error: "unauthorized"`, the same message for every
reason) if the token is missing, invalid, expired, an OTP verification token,
or belongs to a deleted account. Once connected, a socket stays connected
until the app closes it or the account is deleted (deletion closes it at
once). The app reconnects with its newest token, and after a refusal it
refreshes the token and tries again.

On connecting, every account joins its own personal room, and drivers also
join their driver room. Nobody else can join those.

### Events the apps send

| Event | Login | Roles | Ownership rule | Rate limit |
|---|---|---|---|---|
| `ride:subscribe` (ride id) | Yes | any | Joins the ride's room only for: its driver; a rider whose own seat is still live (waiting, at pickup or in the car); the booking rider of an older ride with no seats. A rider who has been dropped off or cancelled stops following the car, and is removed from the room when that happens. Optional acknowledgement `{ok}`: `false` for someone else's ride and for a ride that doesn't exist alike. Malformed ids are ignored. | 60 / min per account (past it: `{ok: false}`) |
| `ride:unsubscribe` (ride id) | Yes | any | Leaves the caller's own socket from that room. | none (no database work) |
| `driver:location` (`{rideId, lat, lng}`) | Yes | DRIVER | Relayed to the ride's room only from that ride's own driver while the trip is active (matched, arrived or under way). Coordinates must be real numbers on the globe. Anything else is dropped silently, without disconnecting. | 1 per 2 s per driver; extras dropped silently |
| `driver:position` (`{lat, lng}`) | Yes | DRIVER | Online without a trip: kept in the server's memory for riders' Home maps (blurred, unnamed) and the online records; never relayed as it is. Coordinates must be real numbers on the globe; anything else is dropped. | 1 per 2 s per driver (counted apart from trip positions); extras dropped silently |
| `driver:presence` (`{state: "foreground" \| "background"}`, with an answer) | Yes | DRIVER | The driver's own app in front or in the background. The server never takes a driver offline whose app last said "background"; the answer (`{takenOffline}`) is about the caller only. | answers count toward the account's live-ride subscriptions limit (60 / minute) |

### Events the server sends

| Event | Sent to | Contains |
|---|---|---|
| `ride:status` | The ride's room | Ride id and status; for a request merged into a car, also the reason and the car's ride id. |
| `ride:driver_assigned` | The ride's room | Driver's name, phone, car, plate, rating, photo. |
| `ride:driver_location` | The ride's room | Driver's position. |
| `ride:completed` | Each carried rider's personal room, at their own drop-off and again when the ride completes | That rider's own fare. |
| `ride:passenger_status` | That rider's personal room | That rider's own seat status. |
| `ride:car_notice` | That rider's personal room | "Picking up 1 more rider", for riders in the car. |
| `ride:broadcast` | Driver rooms of the drivers it is offered to | Place names and fare; never pins. |
| `ride:offer_closed` | Driver rooms of the drivers it was offered to | Ride id and why it closed. |

## Accepted for now

Known, deliberate, and small. Each could be tightened later if it matters.

- **Claiming by id.** An online, approved driver can claim any open request
  whose id they have, not only one currently offered to them. Ids are long
  random strings that reach drivers only through offers, and checking the
  offer at claim time would refuse a driver who drove into the next zone
  during the 15-second offer.
- **Fill your car.** A driver with a shared car sees every open shared request
  on campus (first name and place name only) so they can fill seats. That is
  the feature.
- **Push tokens follow the phone.** Registering a push token that another
  account had moves it to the caller (one phone, a new sign-in). Doing it on
  purpose needs the other phone's token, which only that phone has.
- **Corrected ratings.** Sending a rating again for the same trip replaces it.
  There is still only one rating per direction per trip.
- **A few seconds of cache.** Whether an account is open, and its role, is
  cached for 10 seconds. Deleting an account takes effect at once on this
  server. With more than one server instance, the others would notice within
  those 10 seconds.
- **Dormant routes.** `POST /ussd/callback` and `POST /webhooks/moolre` exist
  in the code but are not registered while USSD and payments are off.
