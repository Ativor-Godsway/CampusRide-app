# Finance and investor portals

For the owner. How the finance person and the investor sign in, what each
one sees, and the steps to switch it on in production.

## Who sees what

| Who | Signs in with | Pages |
|---|---|---|
| Admins | phone code or passkey, as before | everything, plus **Finance**, **Requests feed** and **Activity log** |
| Finance person (role FINANCE) | phone + password | **Finance** only: records money in and out |
| Investor (role INVESTOR) | phone + password | **Overview** (where they land), **Requests** (live feed), **Supply & demand**, **Cancellations**, **Finance**, all read-only |

The server enforces this on every request (`middleware/staff.ts`); hiding
pages in the site is only for comfort. Investor answers never carry rider or
driver names, phone numbers, plates, GPS points, notes or ids: drivers are
"Driver 1", "Driver 2"… (the order their accounts were made).

Portal users are created only in **Settings → Portal users**: name, phone,
role and a password (at least 10 characters; "Make one" suggests a strong
one). Tell them the password yourself: nothing is sent. "Set a new password",
"Turn off" and "Sign out everywhere" end every session they have at once. There is no sign-up and no
"forgot password".

Sessions (yours too) last 30 days after they were last used, renewed on
every use (`PORTAL_SESSION_DAYS`, `ADMIN_SESSION_DAYS`). They end at once on
sign-out, a new password, Turn off, or **Sign out everywhere** (Settings →
Portal users for them; Settings → Admin users → Your sessions for you).
Sign-ins are limited to 8 tries per number and 40 per IP in 15 minutes.

## Finance rules

- Accounts: **Main account** and **Operations float** exist from the
  migration. Add more in Finance → "Add an account". Each one needs its
  **Opening balance** entry (amount + screenshot) before anything else.
- Entries: Money in, Money out, Transfer (from one account to another),
  Opening balance, Correction. Every field is required, with at least one
  receipt (photo or PDF) and, for each account touched, the balance left
  and a screenshot of it.
- Auto-check: the books' balance (opening + every entry since) is compared
  with the balance typed. A difference shows in red ("GH₵50 missing") on the
  entry, the account card, the totals and the banner at the top. It can't be
  dismissed: only a later **correction** on that account whose balance
  matches clears it.
- Locked: no one can edit or delete an entry (there is no button, no API
  route, and database triggers refuse it). "Correct this entry" adds a
  correction with the right amount and a reason; both stay visible.
- Files are stored in the database, never at a public address; every view
  and download is in the activity log.
- Alert texts go out on every entry to every admin and every active investor
  (Settings → Finance alerts changes who). They use "GHS", not "GH₵": the
  cedi sign is outside the plain SMS alphabet and doubles the cost of a text.

## Switching it on in production

1. **Migration first**: apply `20261130120000_finance_investor_portals` to
   production as usual (additive: new tables, the two accounts, the lock
   triggers).
2. Merge; Render deploys the API and the admin site.
3. **Portal addresses (optional)**, so the same site also answers on
   `investor.campusride.app` and `finance.campusride.app`:
   1. Render → **campusride-admin** (the static site) → Settings → Custom
      Domains → **Add Custom Domain** → `investor.campusride.app`; again for
      `finance.campusride.app`. Render shows the DNS record for each.
   2. Namecheap → Domain List → campusride.app → Manage → **Advanced DNS** →
      Add New Record: **CNAME**, Host `investor`, Value
      `campusride-admin.onrender.com` (or exactly what Render shows), TTL
      Automatic. The same with Host `finance`.
   3. Back in Render, wait until both domains say **Verified** and the
      certificate is issued (minutes, up to an hour).
   4. Render → **campusride-server** (the API) → Environment →
      `CORS_ALLOWED_ORIGINS`: add
      `,https://investor.campusride.app,https://finance.campusride.app` to the
      end of the existing value (no spaces, no trailing `/`). Save; it
      restarts.
   5. Open `https://investor.campusride.app`: it shows the password form.
   Admins keep using `https://campusride-admin.onrender.com`: passkeys only
   work at the address they were added on.
4. Optional: `PORTAL_SITE_URL` on the API is the address in the alert texts'
   "Details:" link. It defaults to `https://campusride-admin.onrender.com`,
   where everyone can sign in; leave it unless you want another.
5. Settings → **Portal users**: add Bill (FINANCE) and Isaac (INVESTOR).
6. Settings → **Finance alerts**: check the list of who gets the texts.
7. Bill (or you) submits the **Opening balance** of each account.
