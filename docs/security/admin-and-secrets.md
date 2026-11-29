# Admin protection and secrets

Who can use the admin site, how long they stay signed in, how you'd notice a
stranger, which settings the server refuses to start without, and every
secret to rotate before launch. Written for the owner. Stage 3 of the
pre-launch hardening, 2026-10-15.

## Who can use the admin site

Two keys, both needed:

1. The account's role is `ADMIN` in the database (set by hand with
   `src/scripts/seedAdmin.ts`), **and**
2. its phone number is on **`ADMIN_PHONE_ALLOWLIST`**, a setting that lives
   only on Render.

A database row that says `ADMIN`, through a mistaken edit or a database
leak, gets nowhere without the number also being on the list. An `ADMIN`
account off the list can't log in at all, and its open session ends the
next time it renews.

**Set it:** Render → the server → Environment → `ADMIN_PHONE_ALLOWLIST` =
your number, in any spelling (`0241234567` or `+233241234567`). Use commas for
more than one. In production the server won't start without at least one
valid number, so a typo shows up as a failed deploy rather than a silently
open or locked admin site. To remove someone: delete their number and save
(Render restarts the server); their session ends within seconds.

Outside production an empty list lets any `ADMIN` account in, so local work
needs no setup.

## Admin sessions

| | Value | Setting |
|---|---|---|
| Access token (what each request carries) | 10 minutes, renewed automatically while you use the site | `ADMIN_ACCESS_TOKEN_MINUTES` |
| Signed out after not using the site | 30 days from the last use (each use renews it) | `ADMIN_SESSION_DAYS` |

You stay signed in on each browser for 30 days after you last use the site;
there is no idle timeout and no daily or hourly limit. The renewal token is
single-use and each renewal gives it another 30 days. While you click or
type, the site renews in the background (about every 10 minutes); after a
pause (a sleeping laptop, a background tab), the first request renews it.
Tabs of the same browser share one session (local storage, not a cookie),
and only one tab renews at a time.

Only these end a session:

- **Sign out** on that browser: it ends that browser's sign-in only; your
  other browsers and devices stay signed in.
- **Sign out everywhere** (Settings → Admin users → Your sessions): every
  browser, this one too.
- The number taken off `ADMIN_PHONE_ALLOWLIST` (an admin removed).
- 30 days without using the site.

Nothing else does: not a renewal that raced another tab, was retried, or
arrived late (the server honours a renewal retried with the old token, and
two renewals at once both work); not a deploy, a restart, or a new
`JWT_SECRET` (the site just renews); not a proxy's error page. The site signs
out only when the server answers a renewal with 401 (`code: SESSION_ENDED`).
Each access token names its login and the server checks it on every request,
so a signed-out browser is refused at once, not when its 10-minute token
runs out. The session's end is reported to the site at most 20 days ahead
(the real 30 days stay in the database), so admin-site builds from before
2026-11-28, whose timer overflows past about 24.8 days, never misfire. Open
tabs reload themselves soon after a deploy (when nothing is being typed), so
nobody keeps running old code.

The finance and investor portals work the same way: 30 days from the last
use (`PORTAL_SESSION_DAYS`), ended at once by Sign out, Settings → Portal
users → Sign out everywhere, a new password, or Turn off. Rider and driver
sessions are unchanged.

Why: signing in every day was a chore for people who use the site daily, and
a lost device is now handled by "Sign out everywhere" instead of a short
timer.

## Noticing a stranger: "Admin logins"

Every attempt to sign in to the admin site is recorded with its time, IP
address and device: codes sent, wrong codes, refusals and successes. Attempts
on an admin's number made through the rider app are recorded too. The admin
site's **Admin logins** tab lists them, newest first.

What to look for: a "Signed in" you didn't do, a sign-in from an unfamiliar
device or place, or codes sent to your number that you didn't ask for. That
pattern, especially right after your phone lost signal, is what a stolen SIM
looks like. If you see it, remove your number from `ADMIN_PHONE_ALLOWLIST`
straight away, then call your carrier.

## The admin site's security headers

Before Stage 3, the admin site sent `X-Frame-Options: DENY` and
`X-Robots-Tag: noindex, nofollow`, and its page carried a robots `noindex` tag.
Nothing else.

Now (in `render.yaml`):

| Header | What it does |
|---|---|
| `Content-Security-Policy` | Only the site's own script runs; it may talk only to `https://api.campusride.app` and Sentry's error intake (Stage 5); images only from itself, Cloudinary (driver photos) and OpenStreetMap's map tiles; `frame-ancestors 'none'` (no framing). |
| `X-Frame-Options: DENY` | No framing, for older browsers. |
| `X-Robots-Tag: noindex, nofollow` (+ `robots.txt`) | Never in search results. |
| `Strict-Transport-Security` | HTTPS only, for 180 days. |
| `X-Content-Type-Options: nosniff` | No guessing file types. |
| `Referrer-Policy: no-referrer` | Admin URLs never leak to other sites. |
| `Permissions-Policy` | No camera, microphone, location or payments. |
| `Cross-Origin-Opener-Policy: same-origin` | Other windows can't reach into it. |

The policy was tested against the real built site in Chrome: every screen,
including the map and driver photos, loads with no violations.

**If you change `VITE_API_URL`,** change `connect-src` in the same header, or
every request from the admin site is blocked.

**Check it after deploying:** these headers apply only if Render manages the
admin site from `render.yaml`. In the Render dashboard, open `campusride-admin`
→ Settings → Headers and confirm they are there; if the site was created by
hand, add them there.

## Passkeys: signing in without a texted code

An admin signs in with a **passkey** (Face ID or Touch ID on a Mac, iPhone or
iPad; a fingerprint or security key elsewhere). Built 2026-10-30
(`services/auth/passkeys.ts`, WebAuthn with `@simplewebauthn/server`).

- **Why:** a texted code can be taken by whoever takes over your number (a SIM
  swap at a carrier shop). A passkey can't be: its private key never leaves
  your devices, it only works on the admin site's own address (so a look-alike
  phishing site gets nothing), and each use needs Face ID / Touch ID.
- **Adding one:** sign in (with a phone code, the first time), then Settings →
  Passkeys → **Add a passkey on this device**. Do it on your Mac and your
  iPhone, or rely on iCloud Keychain, which shares it with your other Apple
  devices.
- **Signing in:** **Sign in with a passkey** on the sign-in page. No number to
  type. The account must still be an ADMIN on `ADMIN_PHONE_ALLOWLIST`, and the
  attempt is in "Admin logins" (a success says `passkey`).
- **Phone codes after that:** once an admin has a passkey, a phone code is
  refused for them (`ADMIN_PASSKEY_REQUIRED`), and no code is even sent, so a
  stolen SIM alone gets nowhere. Admins with no passkey still use codes.
- **Recovery** (every device with your passkey lost): set
  `ADMIN_OTP_FALLBACK=on` in Render, sign in with a phone code, add a passkey
  on your new device, remove the old ones, then delete the setting again.
  Changing Render settings needs your Render login, which a SIM swap alone
  doesn't give.
- **What it rests on:** synced passkeys live in your Apple ID's iCloud
  Keychain. Someone who gets into your Apple ID **and** knows a device
  passcode could add your passkey to their own device — keep your Apple ID's
  password strong and its two-factor sign-in on.
- **The site's address:** a passkey belongs to one address
  (`ADMIN_PASSKEY_RP_ID`, default `campusride-admin.onrender.com`;
  `ADMIN_PASSKEY_ORIGINS`, default `https://campusride-admin.onrender.com`).
  If the admin site moves to another address, sign in with a phone code
  (`ADMIN_OTP_FALLBACK=on`) and add passkeys again there.

## Secrets in the git history (the repo is public)

- **Scanner:** gitleaks 8.30.1 (installed with Homebrew) over all **205
  commits on all 40 branches**, values redacted. **0 findings.**
- **Pattern search** for this project's own formats (Neon `npg_` passwords,
  database URLs with passwords, `JWT_SECRET`, Moolre and Cloudinary keys,
  Firebase `AIza…` keys, private keys, Expo tokens) over every added line.
  Six hits, every one a placeholder in an example file or a test (`password`,
  `replace-with-…`, `shh-secret`).
- **Files ever committed:** no `.env`, `google-services.json`, key or
  credentials file, ever. The committed `scripts/eas-google-services.mjs` is
  a script, not the file.
- **`apps/server/.env.backup-prod-2026-09-25`:** gone from this Mac and never
  committed. Nothing to delete.
- **Found instead:** `apps/server/.env` on this Mac (git-ignored, never
  committed) holds the **current production** database URLs, password
  included. Prisma commands read that file by themselves, so a stray command
  there would act on production. It belongs in the rotation list below. The
  file should go back to development values only (see
  `docs/environments.md`).

## What the server refuses to start without (production)

Checked before the server opens its port. Only setting names are ever
logged, never values. A missing setting means the new deploy never becomes
healthy, and Render keeps the previous version running (normal on paid
plans; I couldn't confirm the free plan does the same, so set these before
merging).

| Setting | Rule |
|---|---|
| `DATABASE_URL`, `DIRECT_URL` | Set; a `postgres://` URL; not localhost |
| `JWT_SECRET` | At least 32 random bytes (`openssl rand -hex 32`); not a placeholder or a repeated character |
| `PUBLIC_BASE_URL` | An `https://` address (SOS links are built from it) |
| `CORS_ALLOWED_ORIGINS` | At least one `https://` origin (the admin site) |
| `ADMIN_PHONE_ALLOWLIST` | At least one admin number; no entries that aren't Ghanaian numbers |
| `SUPPORT_CONTACT_PHONE` | A Ghanaian number (every SOS also reaches it) |
| Login codes | `OTP_PROVIDER=moolre` + `MOOLRE_SMS_ENABLED=true` + `MOOLRE_VAS_KEY` + `MOOLRE_SMS_SENDER_ID` (or `OTP_PROVIDER=mnotify` + `MNOTIFY_ENABLED=true` + `MNOTIFY_API_KEY`) |
| With `MOOLRE_PAYMENTS_ENABLED=true` | `MOOLRE_API_USER`, `MOOLRE_PUBLIC_KEY`, `MOOLRE_PRIVATE_KEY`, `MOOLRE_ACCOUNT_NUMBER`, and `MOOLRE_WEBHOOK_SECRET` of 16+ characters |
| Must NOT be on | `ENABLE_MOCK_DRIVER=true`; `ENABLE_USSD=true` (its callback has no authentication yet); `TRUST_PROXY=true` |
| On Render | `NODE_ENV=production` (every production safeguard depends on it) |

Warnings only: Cloudinary not configured (driver photo uploads answer 503),
`TRUST_PROXY` set at all, payments pointed at Moolre's sandbox,
`PAYSTACK_SECRET_KEY` unset (drivers can't pay their commission in the app)
or a Paystack test key (`sk_test_…`, no real money).

## Secrets to rotate before launch

Rotate everything that has been typed, pasted or kept on a laptop during
development. After each change on Render, the server restarts by itself.

| Secret | Where it is set | How to rotate | What happens |
|---|---|---|---|
| **Neon production database password** (inside `DATABASE_URL` and `DIRECT_URL`) | Render (server); also in `apps/server/.env` on this Mac | Neon console → production project → Roles → `neondb_owner` → Reset password. Paste the new password into both URLs on Render. Remove it from `apps/server/.env`. | A few seconds of restart. |
| **`JWT_SECRET`** | Render | `openssl rand -hex 32` on your Mac → paste into Render | Everyone is signed out and logs in again. Best done before launch. |
| **`MOOLRE_VAS_KEY`** (SMS) | Render | Moolre dashboard → API keys → regenerate the VAS key → Render | Login codes pause for the seconds between the two steps. |
| `MOOLRE_PRIVATE_KEY`, `MOOLRE_PUBLIC_KEY`, `MOOLRE_API_USER` (payments; off today) | Render, if set | Moolre dashboard → regenerate → Render | None while payments are off. |
| `MOOLRE_WEBHOOK_SECRET` (payments) | Render and Moolre's webhook settings | Choose a new 32+ character value, set it in both places | None while payments are off. |
| **`PAYSTACK_SECRET_KEY`** (driver commission payments; also signs Paystack's webhooks) | Render | Paystack dashboard → Settings → API Keys & Webhooks → generate new secret key → Render. The webhook signature uses the same key, so nothing else changes | Payments started in the seconds between may fail; drivers try again. Webhooks signed with the old key are refused, but each payment is still confirmed by the app's status check. |
| `MNOTIFY_API_KEY` | Render, if set | mNotify dashboard → API → regenerate | Only matters if mNotify is used. |
| **`CLOUDINARY_API_SECRET`** (+ `CLOUDINARY_API_KEY`) | Render | Cloudinary console → Settings → API Keys → generate a new pair → Render → delete the old pair | Driver photo uploads pause for those seconds. |
| `EXPO_ACCESS_TOKEN` | Render, if set | expo.dev → Account settings → Access tokens → create a new one, revoke the old | Push sends pause for those seconds. |
| **Firebase service-account key** (FCM, for Android push) | Uploaded to EAS with `eas credentials` | Google Cloud console → IAM → Service accounts → Keys → add a new key → `npx -y eas-cli@24 credentials` → upload → delete the old key in Google Cloud | None if done in that order. |
| Firebase Android API key (inside `google-services.json`, EAS file variable `GOOGLE_SERVICES_JSON`) | EAS (and the gitignored local copy) | Not a true secret (it ships inside the app). **Restrict it** instead: Google Cloud console → APIs & Services → Credentials → the key → Android apps → add `com.campusride.rider` / `com.campusride.driver` with their signing SHA-1s | Rotating it would need new store builds; restricting doesn't. |
| Google Maps Android API key (EAS variable `GOOGLE_MAPS_ANDROID_API_KEY`, Sensitive) | EAS, in both apps' `production` environment | Not a true secret (it ships inside the app). It is restricted to the two package names with their Play and EAS SHA-1s, and to Maps SDK for Android only. To rotate: [docs/runbooks/google-maps-android.md](../runbooks/google-maps-android.md), "Changing or rotating the key" | New builds of both apps; delete the old key only once everyone has them. |
| Mapbox token (`EXPO_PUBLIC_MAPBOX_TOKEN`) | The apps' `.env` / EAS | Public by design (it ships inside the app). Restrict it in the Mapbox account to the apps' bundle ids | None. |
| Old US Neon project password (the one in the deleted backup file) | The old project | Delete the old US Neon project once retired, or reset its password now | None. |
| Your Expo, Render, Neon, Cloudinary, Moolre, GitHub and UptimeRobot logins | Each service | Strong unique passwords and two-factor sign-in on every one; these accounts can change everything above | None. |

The admin site and `VITE_API_URL` hold no secrets. Nothing secret is
committed to the repository.
