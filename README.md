# Privacy Opt-Out Dashboard

DROP Texas: a privacy opt-out tracker for Texans covering direct mail, data brokers, credit freezes, Do Not Call, and paid removal services.
Vite + React frontend, Cloudflare Worker + D1/KV backend (the only store). Nothing about the user (records, Texas requests, identifiers) is kept in browser storage; plaintext caches left by older versions are wiped on every load.

## Frontend setup
```bash
npm install
cp .env.example .env   # VITE_API_URL: empty for same-origin /api/* (production); http://localhost:8787 for wrangler dev
npm run dev            # http://localhost:5173
npm run build          # production build to dist/
```
If the API is unreachable, the legacy dashboard shows "offline: read-only, reload to retry" and disables editing, so it can never overwrite server state with defaults. There is no offline cache. `npm run test:storage` checks the cache wipe and the read-only rules.

### Access key (legacy dashboard, dev builds only)
Identifiers ("Your identifiers" on the Texas tab) load from `GET/PUT /api/profile` on the signed-in session, encrypted in D1. `/api/profile` is a same-origin alias of the step-up-gated `/profile`. An MFA-pending, not-stepped-up, or otherwise forbidden session (`403`, see the `code` values below) gets its own note on the page. If the session is missing or the server is unreachable, the editor is read-only.

The Worker does not serve `/records`, `/txrequests`, or `/settings` (including `/settings/profile` and the id routes). `Authorization: Bearer <API_TOKEN>` on those paths is not accepted and does not read or write KV. The dev-only dashboard client in `src/storage.js` still contains the old calls; they receive `404`. The `API_TOKEN` secret is unchanged.

### Deploy frontend (Cloudflare Pages)
```bash
VITE_API_URL= npm run build   # empty = same-origin: the app calls /api/* on its own origin (see "Topology")
npx wrangler pages deploy dist --project-name <project> --branch main
```

## Worker (Cloudflare) setup

The API is one Worker (`privacy-dashboard-api`, `worker/`) with a D1 database (binding `DB`) and a KV namespace (binding `RECORDS`, legacy records). It serves two hosts, picked by the request `Host`: the sign-in host (`ACCOUNTS_HOST`, e.g. `accounts.droptexas.com`) and the API on the app origin (`APP_ORIGIN`, e.g. `https://droptexas.com/api/*`). 
**Topology (production).** `workers_dev = false` and `preview_urls = false`, so there is no `*.workers.dev` URL. The Worker's only route is the custom domain `accounts.droptexas.com` (`[[routes]]` in `wrangler.toml`), which serves the sign-in and OAuth pages. The JSON API is same-origin at `https://droptexas.com/api/*`: the landing site forwards `/api/*` to this Worker through its `env.API` service binding. Frontend builds therefore leave `VITE_API_URL` empty (`src/authApi.js` then calls `/api/*` on its own origin). For a different setup, use your own custom domain in your zone (e.g. `privacy-api.example.com`) and set `VITE_API_URL` to it.

The legacy KV dashboard client (`src/storage.js`: `/records`, `/txrequests`, `/settings`) is included only when `VITE_API_URL` is set. Production leaves `VITE_API_URL` empty, so that client is omitted and every route shows the account area / sign-in (`npm run check:no-legacy` verifies this). The Worker does not serve those collections.

**Development.** `cd worker && npx wrangler dev` serves the Worker at `http://localhost:8787` with local D1/KV (put secrets in `worker/.dev.vars`, and dev origins in `ALLOWED_ORIGIN` there). Point the frontend at it with `VITE_API_URL=http://localhost:8787`.

### 1. Install and create storage
```bash
cd worker
npm install
npx wrangler login                                  # one-time, interactive
npx wrangler kv namespace create RECORDS            # paste the id into [[kv_namespaces]] binding = "RECORDS"
npx wrangler d1 create privacy-dashboard            # paste database_id into [[d1_databases]] binding = "DB"
```
`account_id` is not tracked in `wrangler.toml`; set `CLOUDFLARE_ACCOUNT_ID` in your environment.

### 2. Migrations (`worker/migrations`)
| File | What it does |
|---|---|
| `0001_init.sql` | users, sessions, opt-out requests, confirmations, encrypted PII payloads, audit_log |
| `0002_pii_backup_retention.sql` | backup codes, encrypted profile, PII key versioning, record kinds + retention fields, legacy import ids |
| `0003_in_progress_status.sql` | adds the `in_progress` request status |
| `0004_audit_append_only.sql` | append-only triggers on audit_log, the expiry gate and maintenance_log (idempotent) |
| `0007_social_auth.sql` | user_identities (google/microsoft), oauth_states_used, auth_handoffs, step-up columns, audit ip/user_agent |
| `0008_rate_limits.sql` | strongly consistent fixed-window rate-limit counters (replaces the old KV limiter) |
| `0010_inactive_accounts.sql` | `users.last_active_at` + `users.inactivity_warned_at` for the inactive-account lifecycle (backfills `last_active_at = created_at`) |
| `0011_tx_requests_per_user.sql` | partial unique index `(user_id, service_id) WHERE kind = 'tx' AND service_id LIKE 'tx-%'`: one Texas request row per user per broker (signup rows, `service_id = 'signup'`, are excluded) |
| `0012_broker_hash_engine.sql` | write-once broker hash tables: lists, items, statuses, hash audit (see [docs/broker-hash-packaging.md](docs/broker-hash-packaging.md)) |
| `0013_broker_delivery.sql` | broker delivery: per-broker credentials (HMAC only), delivery brokers, monthly runs, request refs for shared hashes, and the gated 24-month broker purge |
| `0014_users_email_hmac.sql` | `users.email_hmac` blind index, `email_enc` + `email_key_version`, `email_placeholder`. Does not rebuild `users` |

There are no 0005/0006/0009 files (those numbers were skipped). Wrangler applies whatever is unapplied, in file order:
```bash
npm run db:migrate:local                                  # = wrangler d1 migrations apply DB --local
npx wrangler d1 migrations apply DB --remote              # production; only with the owner's approval
npx wrangler d1 migrations list DB --remote               # see what is pending
```

`0014_users_email_hmac.sql` adds columns only. D1 cannot HMAC or encrypt (the keys are Worker secrets), so rows that already have a plaintext `users.email` stay that way until the Worker seals them: on password sign-in, when an inactivity warning is prepared, and in the daily `user_email_backfill` job (100 rows per run). Until `email_enc` is set, sign-in still finds that row by the old address and then seals it. After sealing, `email_hmac` is the lookup key, `email_enc` holds the normalized address (trim, lowercase) under `PII_ENC_KEY`, and the legacy `email` column stores the same blind index so it is no longer the address. New accounts, including the `<id>@users.invalid` social placeholder, are written that way from the start. A missing or reused `EMAIL_HMAC_KEY` fails closed (no plaintext write; sign-in returns the same invalid-credentials response as an unknown account). For the base64 secrets, reuse means the same decoded bytes, including padding and whitespace differences. Set `EMAIL_HMAC_KEY` and apply `0014` before deploying the Worker that reads those columns. Remote apply still needs the owner's approval.

### 3. Secrets (`npx wrangler secret put <NAME>`; local values go in `worker/.dev.vars`, gitignored)
| Secret | Purpose | How to generate |
|---|---|---|
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret | Google Cloud console, see [docs/oauth-setup.md](docs/oauth-setup.md) |
| `MICROSOFT_CLIENT_SECRET` | Microsoft Entra client secret (the secret **Value**, not its ID) | Entra > Certificates & secrets |
| `OAUTH_COOKIE_KEY` | seals the `__Host-oauth` state cookie and the single-use start token | `openssl rand -base64 32` |
| `TOTP_ENC_KEY` | encrypts TOTP secrets at rest | `openssl rand -base64 32` |
| `PII_ENC_KEY` | encrypts signup/PII payloads (name, DOB, address, email, phone, and a child signup's name, DOB and address) and the account address in `users.email_enc` (AAD `user-email:<user id>`) | `openssl rand -base64 32` (separate from TOTP_ENC_KEY) |
| `EMAIL_HMAC_KEY` | HMAC-SHA256 blind index for account-email lookup (`users.email_hmac`). Dedicated key. The five base64 secrets (`PII_ENC_KEY`, `PII_ENC_KEY_PREV`, `TOTP_ENC_KEY`, `OAUTH_COOKIE_KEY`, `SIGNUP_PII_KEY`) are compared as decoded bytes, so stripped padding or surrounding whitespace is still reuse. `API_TOKEN` and `ADMIN_BOOTSTRAP_TOKEN` are compared as exact strings | `openssl rand -base64 32` |
| `BROKER_CRED_KEYS` | JSON `{kid: base64 key}` (kid `[a-z0-9]{1,16}`, key >= 32 bytes) for broker credential HMACs and signed links; pair with var `BROKER_CRED_ACTIVE_KID` | `openssl rand -base64 32` per key |
| `API_TOKEN` | Existing secret. Removing `/records`, `/txrequests`, and `/settings` does not delete, rotate, or change it. Those paths do not accept it. | leave the current value in place |
| `ADMIN_BOOTSTRAP_TOKEN` | optional, **off by default**: enables `POST /admin/bootstrap` while it is set | `openssl rand -base64 48` (>=32 chars); delete after use |
| `INTERNAL_PROXY_KEYS` | JSON map `{"<kid>": "<base64 key>"}` of HMAC keys shared with the landing Worker for `X-Internal-Auth` (see Landing proxy contract). Each key >= 32 random bytes and distinct from `PII_ENC_KEY`/`SIGNUP_PII_KEY`/`EMAIL_HMAC_KEY` and every other secret; shorter or reused keys are dropped at load | `openssl rand -base64 32` per key; kid `[a-z0-9]{1,16}` |
| `PII_ENC_KEY_PREV` | optional, only during PII key rotation (old key, readable with `PII_PREV_KEY_VERSION`) | the previous `PII_ENC_KEY` |

### 4. Vars (`[vars]` in `wrangler.toml`)
- `INACTIVE_WARN_DAYS` (default `700`, about 23 months), `INACTIVE_DELETE_DAYS` (default `730`, 24 months), `INACTIVE_MIN_NOTICE_DAYS` (default `14`) – inactive-account lifecycle, see below.
- `MAIL_FROM` – sender address for account mail. **Stub**: commented out until Email Sending is enabled for the Worker.
- `GOOGLE_CLIENT_ID`, `MICROSOFT_CLIENT_ID` – public client IDs (placeholders in the repo; set yours at deploy).
- `OAUTH_REDIRECT_URIS` – comma-separated exact allowlist, e.g. `https://accounts.droptexas.com/oauth/google/callback,https://accounts.droptexas.com/oauth/microsoft/callback`. Must match the provider consoles exactly.
- `ALLOWED_ORIGIN` – comma-separated CORS origins, production only (`npm run check:origins` enforces this). Dev origins go in `.dev.vars`.
- `ACCOUNTS_HOST` (sign-in host) and `APP_ORIGIN` (origin that receives the handoff and the `__Host-sid` cookie).
- Sessions (`__Host-sid` is always SameSite=Lax; `SESSION_COOKIE_SAMESITE` is no longer read): `SESSION_IDLE_SECONDS` (43200), `SESSION_ABSOLUTE_SECONDS` (604800), `PREAUTH_SECONDS` (300).
- Retention (days): `PII_RETENTION_DAYS` 30, `PII_HARD_MAX_DAYS` 90, `SESSION_PURGE_DAYS` 7, `FINISHED_RECORD_RETENTION_DAYS` 730, `TX_RECORD_RETENTION_DAYS` 1095, `AUDIT_RETENTION_DAYS` 365 (minimum 365).
- `PII_KEY_VERSION` (and `PII_PREV_KEY_VERSION` during rotation).

### 5. Deploy
```bash
npm test && npm run check:sql && npm run check:origins
npx wrangler deploy
```
The sign-in host `accounts.droptexas.com` is a live Workers Custom Domain, declared in the `[[routes]]` block of `wrangler.toml`; `wrangler deploy` keeps the attachment and manages its DNS record. If you fork this, change that pattern to a host in your zone before deploying.

### Rate limits (`rate_limits`, migration 0008)
- Columns: `key` (sha256 of `scope|id`, where id is IP + account identifier or user id; no raw IPs or emails), `window_start`, `count`, `expires_at` (window end). Primary key `(key, window_start)`, index on `expires_at`.
- Fixed windows (`LIMITS` in `worker/src/ratelimit.js`, e.g. login: 5 failures / 15 min per IP+account, shared by password, TOTP and step-up, and also used for backup-code regen and admin bootstrap). Each counted request is one atomic `INSERT ... ON CONFLICT DO UPDATE SET count = count + 1 RETURNING count`; D1 is strongly consistent.
- Over the limit: `429` with the usual body and `Retry-After` = seconds until the window ends. Because windows are fixed, up to 2x the limit can land across a window boundary (the old KV TTL restarted on every hit).
- Reserve-then-verify: every limited request first increments the counter atomically and decides from the returned count; above the limit it gets 429 without any password/TOTP/token verification, so at most `max` attempts per window reach a verifier even under parallel bursts. Credential checks (password login, TOTP/backup code, step-up password, admin bootstrap) refund their slot on success, so only failures stay counted. Other scopes (OAuth start/callback, handoff, opt-out writes, backup-code regen) count every attempt.
- Opt-out writes (`POST /optouts`, `PATCH /optouts/:id`, `POST /api/optouts/signup`) share one limit of 30 per hour per user (keyed by user id, not IP). Every attempt counts, including rejected ones: 400 (validation) and 404 (unknown id) responses count toward the 30, and the 31st write in the hour gets 429 with Retry-After. A user can only lock out their own opt-out writes, never login or another account.
- Texas broker request edits (`PUT /tx-requests/:id`) have a separate `tx` limit: 60 per hour per user. A full pass over the 445-broker registry is at least one write per broker (445+ PUTs), so it spans about 8 hourly windows. The dashboard debounces each broker's edits (800 ms), so typing notes sends one PUT, not one per keystroke. When it does get a `429`, it shows a visible "Saving paused" error with the retry time, keeps every unsent edit, and retries after `Retry-After`. It never reports this as offline. Texas edits never use up the 30/hour opt-out bucket, and opt-outs never use up the Texas one.
- Session errors on these routes are distinct: `401 {error:'unauthorized'}` means no session, `403 {code:'mfa_required'}` means a session (any sign-in method) that has not passed TOTP while TOTP is enrolled, and `403 {code:'step_up_required'}` means re-authentication is needed. The dashboard shows a different note for each one and keeps unsent edits.
- The daily cron deletes ended windows. Old `rl:*` keys in KV are no longer read or written and expire on their own TTL.

### Admin bootstrap (password + TOTP fallback account)
1. `npx wrangler secret put ADMIN_BOOTSTRAP_TOKEN`
2. `POST /admin/bootstrap` with `Authorization: Bearer <ADMIN_BOOTSTRAP_TOKEN>` and `{"email","password"}`. It only succeeds while the users table is empty (atomic `INSERT ... WHERE NOT EXISTS`), then returns 404 forever; it is rate-limited and audited (`user.bootstrap`).
3. Sign in via `POST /auth/login`, enroll TOTP (`/auth/totp/enroll`, `/auth/totp/confirm`).
4. `npx wrangler secret delete ADMIN_BOOTSTRAP_TOKEN`.

### Cron
`crons = ["0 8 * * *", "0 9 1 * *"]`. The monthly 09:00 UTC run on the 1st builds broker deletion lists. The daily 08:00 UTC run handles purge, audit expiry, inactive accounts, and the gated **broker purge** (broker list data older than 24 months). The daily jobs:
- **purge**: deletes PII past its hard max (`purge_after`) or `PII_RETENTION_DAYS` after confirmation; sessions `SESSION_PURGE_DAYS` after expiry/revocation; used OAuth states (>1 day) and expired handoff codes; finished opt-out records after 730 days and Texas requests after 1095 days (cascades to confirmations and PII). Ended rate-limit windows are deleted too.
- **audit expiry** (`expireAudit`): the only path that deletes audit rows. In one D1 transaction it opens the expiry gate, records the run in `maintenance_log` (job, ran_at, cutoff, rows deleted), deletes rows older than `AUDIT_RETENTION_DAYS` (min 365), and closes the gate.

### Audit log
`audit_log` is append-only: triggers reject every UPDATE and any DELETE outside the expiry gate (and the gate refuses a cutoff newer than 365 days). Rows record user, action, time, `ip` and `user_agent` (in D1 only, never in Workers Logs; unauthenticated `auth.fail` rows store a NULL user_agent). Retention is 12 months, removed only by the expiry job. `maintenance_log` is append-only too.

### Routes
Sign-in host (`ACCOUNTS_HOST`):
- `GET /signin` – sign-in page (Google, Microsoft); `GET /` redirects there.
- `GET /oauth/{google|microsoft}/start` – consumes the start token, redirects to the provider (PKCE + nonce).
- `GET /oauth/{google|microsoft}/callback` – verifies the ID token (JWKS), issues a 60 s single-use handoff code.
- `POST /oauth/{google|microsoft}/bound` – step-up / account-link flow submitted by the browser (`{st}`).

App origin (`/api`, JSON, cookie session `__Host-sid`; state-changing requests need `X-CSRF-Token`):
- `GET /api/auth/{google|microsoft}/start` – sets `__Host-login`, sends the browser to the sign-in host.
- `GET /api/auth/complete?code=` – redeems the handoff code, creates the session.
- `POST /api/auth/{google|microsoft}/stepup`, `POST /api/auth/stepup/password` – re-authentication (valid 10 min). Sensitive routes return `403 {"error":"step_up_required","code":"step_up_required"}` without it.
- Auth errors on session routes: no session (or an expired or revoked one) is `401 {"error":"unauthorized"}`. A `403` body carries a `code` field the client branches on:
  - `mfa_required`: a session that has not passed TOTP; any session must pass TOTP when it is enrolled (the account page prompts for a TOTP or backup code, calls `POST /api/auth/mfa/verify`, then retries the request);
  - `step_up_required`: re-authentication needed;
  - `forbidden`: a CSRF or Origin failure. Its body is `{"error":"forbidden"}`, and the client treats a 403 with no `code` the same way.
  
  These come after the session cookie check, so they reveal nothing about other accounts. The sign-in endpoints keep their uniform messages.
- `POST /api/auth/logout`, `GET /api/me`.
- `GET|PUT /api/profile`: same-origin alias of `/profile` below (step-up gated; same body and errors).
- `GET /api/tx-requests`, `GET|PUT /api/tx-requests/:id`: same-origin aliases of `/tx-requests` below.
- `POST /api/account/identities/{p}/link`, `DELETE /api/account/identities/{p}`.
- `GET|PATCH /api/account/profile`, `GET /api/account/optouts`, `GET /api/account/sessions`, `POST /api/account/sessions/{id}/revoke`, `POST /api/account/export`, `POST /api/account/delete`.
- `POST /api/optouts/signup` – v2 payload (landing PR #12 `shared/signup.ts`, copied byte-identical to `worker/src/shared/signup.ts`): `{firstName, middleName?, lastName, dob, addressLine1, addressLine2?, city, state, zip, email, phone?, texasResident, submitter?, child?, guardianAttestation?}`. `submitter` is `self` (default) or `child`; a child signup needs `child` and `guardianAttestation: true`. **COPPA:** the handler refuses any signup whose signer DOB, or whose `child.dob` (when `submitter` is `child`), is under 13 with `422 {"ok":false,"error":"under_13","message":"DROP Texas can't accept requests for children under 13 right now."}` before validation; nothing about the child is stored (audit `optout.signup_refused` / `under_13`). Because shared `signup.ts` only accepts children under 13, child signups are currently disabled; self signups from age 13 up still work. `jurisdiction` and `nonTexasFlag` are derived server-side, never client-set. `phone` is optional: a US number, normalized to E.164 (`+1` + 10 digits); missing, empty and null all mean "no phone". Stored encrypted (`pii_payloads`, key `v: 2`). The old v1 body (`{fullName, mailingAddress, ...}`) is now a **400**, so this change must ship together with landing PR #12 (which sends v2); stored v1 records are still readable.

Older session API (same Worker): `/auth/login`, `/auth/totp/*`, `/auth/refresh`, `/auth/logout`, `/auth/backup-codes/regenerate`, `/me`, `/optouts`, `/brokers`, `/profile` (step-up gated), `/tx-requests` (below), `/admin/bootstrap`.
TOTP on the older routes and `/api/*`: a **password** session always needs a finished TOTP for `/profile`, `/optouts`, `/tx-requests` and the account routes. A Google or Microsoft session needs it too when the account has TOTP enrolled: until `POST /api/auth/mfa/verify` (`{code}`: a TOTP or backup code; same `login` rate limit and replay protection) rotates it to a verified session, it gets `403 {"error":"mfa required","code":"mfa_required"}` everywhere except `/api/me`, logout and mfa/verify. Social sessions on accounts without TOTP are unchanged.
`/records`, `/txrequests`, and `/settings` (including `/settings/profile` and `GET`/`POST`/`PUT`/`DELETE` on an id) are not served. `Authorization: Bearer <API_TOKEN>` on those paths is not accepted.

### Landing proxy contract (droptexas.com Worker -> this API over the `API` service binding)
Only these routes are forwarded; anything else is a 404 at the landing Worker and never reaches the API.

| Method | Path | Signed (`X-Internal-Auth`) |
|---|---|---|
| GET | `/api/me` | yes |
| GET | `/api/auth/{google\|microsoft}/start` | yes (browser redirect; pass `Location` + `Set-Cookie` back) |
| GET | `/api/auth/complete` | yes (pass `Set-Cookie` back) |
| POST | `/api/auth/logout` | yes |
| POST | `/api/auth/stepup/password` | yes |
| POST | `/api/auth/{google\|microsoft}/stepup` | yes |
| GET | `/api/account/profile` | yes |
| PATCH | `/api/account/profile` | yes |
| GET | `/api/account/optouts` | yes |
| GET | `/api/account/sessions` | yes |
| POST | `/api/account/sessions/{16 hex}/revoke` | yes |
| POST | `/api/account/export` | yes |
| POST | `/api/account/delete` | yes |
| POST | `/api/account/identities/{google\|microsoft}/link` | yes |
| DELETE | `/api/account/identities/{google\|microsoft}` | yes |
| POST | `/api/optouts/signup` | yes |
| GET | `/api/brokers/participation` | yes (public read; no session) |
| GET | `/api/brokers/live-feed` | yes (public read; no session) |
| GET | `/api/brokers/live-feed/kit.csv` | yes (public read; no session) |
| GET | `/api/brokers/live-feed/manifest.json` | yes (public read; no session) |
| GET | `/api/admin/brokers` | yes (admin session; do not link from public pages) |
| GET | `/api/admin/brokers/{registration_id}` | yes (admin session) |
| POST | `/api/admin/brokers/events` | yes (admin session; body cap 64 KB on the landing proxy) |
| POST | `/api/admin/brokers/import` | yes (admin session; body cap 2 MB) |
| POST | `/api/admin/brokers/evidence` | yes (admin session; API accepts 5 MB) |
| POST | `/api/admin/brokers/delivery` | yes (admin session) |

Every route above is signed when the landing proxy forwards it (GETs included). `GET /api/brokers/participation`, `GET /api/brokers/live-feed`, and the two kit downloads do not require a session. The `/api/admin/brokers/*` routes require the admin account's session and send `X-Robots-Tag: noindex, nofollow`. Do not link them from a public page. Request headers the landing Worker sends upstream (build a fresh `Headers`; never copy the client's):
- `Content-Type`, `Accept` (client values, <= 256 chars).
- `Cookie: __Host-sid=<value>` only. The session is still required: the internal header does not authenticate a user.
- `Origin: https://droptexas.com` (the landing Worker's own origin; must be in this API's `ALLOWED_ORIGIN`).
- `CF-Connecting-IP`: the client IP. On a verified signed call the API takes the client IP **only** from this signed value and ignores `request.cf` and every other edge header (`True-Client-IP`, `X-Forwarded-For`, `X-Real-IP`). `request.cf` + `CF-Connecting-IP` are trusted only on unsigned direct traffic. A service-binding call without valid auth never uses the forwarded header; all such calls share one bucket.
- `X-Internal-Auth: v1.<kid>.<ts>.<sig>` **instead of** `X-CSRF-Token` (never forward the client's CSRF token or any client `X-Internal-Auth`).
  - `kid`: `[a-z0-9]{1,16}`. The landing side picks the active kid (`INTERNAL_PROXY_ACTIVE_KID`); the API accepts any kid present in `INTERNAL_PROXY_KEYS`.
  - `ts`: Unix seconds, decimal. Accepted within +/-60 s.
  - `sig`: base64url without padding of HMAC-SHA256(key[kid], canonical), where canonical is
    `"v1\n" + kid + "\n" + METHOD + "\n" + pathname+search + "\n" + ts + "\n" + ip + "\n" + hex(SHA-256(body))`;
    `ip` = the exact `CF-Connecting-IP` header value sent ("" if absent); empty body = SHA-256("") = `e3b0c442...b855`.
  - Body cap 64 KB on the shared routes, checked before any hashing: larger = `413 {"error":"payload too large"}`. `POST /api/admin/brokers/import` accepts 2 MB and `POST /api/admin/brokers/evidence` accepts 5 MB.
  - A request that carries `X-Internal-Auth` never falls back to CSRF: bad format, unknown kid, skew, route, method, path, query, body, IP or signature = `403 {"error":"forbidden"}` (constant-time compare; an unknown kid does the same HMAC work against a dummy key, so unknown kid and bad signature give byte-identical 403s, and the 413 never names a kid). Unsigned requests get the normal Origin + `X-CSRF-Token` checks, for direct traffic only.
  - Test vector (published, test-only key, **refused at load** if present in `INTERNAL_PROXY_KEYS`, as are keys under 32 bytes or equal to another secret: `AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=`, kid `k1`, ts `1800000000`, ip `203.0.113.9`, `POST /api/account/export?x=1`, body `{"a":1}`): `v1.k1.1800000000.-uCux05nB_YSHLfLwqUuzii9ePuZ2QyIxdgq1kQRCZQ`.
- Rotation: add the new key under a new kid on the API, then switch `INTERNAL_PROXY_ACTIVE_KID` on the landing Worker, wait > 60 s, then remove the old kid from both.
- Because the signature replaces CSRF, the landing Worker owns CSRF for these calls: it must sign only requests whose browser `Origin` (or `Sec-Fetch-Site: same-origin`) is its own origin.
- Browser calls straight to `accounts.droptexas.com` never use this header and keep the normal Origin + `X-CSRF-Token` checks.
- Response: pass status, body, `Content-Type`, `Set-Cookie`, `Location`, `Retry-After`, `Content-Disposition` through; `redirect: "manual"`.
- `Location` values on these routes: a same-origin path (`/start...`, `/account`), or `https://accounts.droptexas.com/oauth/{google|microsoft}/start?st=<token>` (only from `GET /api/auth/{p}/start`). Any other value becomes a 500. The accounts host (not proxied) also redirects to `https://droptexas.com/api/auth/complete?code=...`, `https://droptexas.com/start...`, `https://accounts.google.com/o/oauth2/v2/auth?...` and `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?...`.
- `Set-Cookie` on these routes: only `__Host-sid` (set by `/api/auth/complete` on login; cleared by `/api/auth/logout` and `/api/account/delete`) and `__Host-login` (set by `/api/auth/{p}/start`, `/api/auth/{p}/stepup`, `/api/account/identities/{p}/link`; cleared by `/api/auth/complete`). Both always `Path=/; HttpOnly; Secure; SameSite=Lax`, no `Domain`. `__Host-oauth` exists only on the accounts host.
- Revoke ids are lowercase hex only (`[0-9a-f]{16}`).

**`__Host-sid` is SameSite=Lax by design.** That is safe only because no GET changes account state. GET writes that do exist (audited):
- every session GET: `UPDATE sessions SET last_seen_at` (idle timer), idle/expiry `revoke`, and refresh-token reuse detection (revoke all + `session.reuse_detected` audit). Bookkeeping/defensive only; a forced top-level GET can at most keep an idle session alive.
- `reserve()` rate-limit rows on GET `/api/auth/complete`, `/oauth/{p}/start`, `/oauth/{p}/callback`.
- OAuth flow GETs: `/oauth/{p}/start` (single-use start token `oauth_states_used`), `/oauth/{p}/callback` (`oauth_states_used`, new `users`/`user_identities`, `last_login_at`, handoff row, audit), `/api/auth/complete` (claims the handoff; login creates a session and revokes any prior one; step-up sets `stepped_up_at`; link inserts `user_identities`; audit rows).
- Login CSRF on `/api/auth/complete` is blocked by: `__Host-login` (random, set by the apex start/stepup/link on this browser) whose SHA-256 is sealed into the start token, carried in `__Host-oauth` state, stored as `auth_handoffs.browser_hash`, and compared in constant time at complete (`browser_mismatch` otherwise); plus the OAuth `state` (sealed cookie, constant-time match, single use) and PKCE verifier at the callback; the handoff code is single-use, 60 s. Step-up/link additionally require the same session (`session_hash`).

### Tests and checks
```bash
cd worker
npm test                 # vitest with @cloudflare/vitest-pool-workers (local D1 + KV, migrations applied per run)
npm run check:sql        # fails on string-concatenated SQL (prepared statements only)
npm run check:origins    # fails if ALLOWED_ORIGIN has non-production origins
npm run check            # wrangler deploy --dry-run
```

## Broker deletion lists
- Broker-facing spec: [docs/broker-spec.md](docs/broker-spec.md)
- How data is compiled, packaged, delivered and retained: [docs/broker-hash-packaging.md](docs/broker-hash-packaging.md)
- Admin (API_TOKEN): `POST /admin/broker-delivery/brokers`, `POST /admin/broker-delivery/brokers/{id}/credentials` (token shown once), `POST /admin/broker-delivery/brokers/{id}/credentials/{kid}/revoke`. `GET /admin/broker-delivery/credential-keys` reports live credentials per key kid. Optional secret `BROKER_ADMIN_TOKEN` (unset): once set, it replaces `API_TOKEN` for `/admin/broker-delivery/*`. Status uploads are capped at 5 MB while streaming. Secret `BROKER_CRED_KEYS` + var `BROKER_CRED_ACTIVE_KID` (not set yet; set before deploy).
- Rotating `BROKER_CRED_KEYS` (same pattern as `INTERNAL_PROXY_KEYS`):
  1. Add the new kid to the JSON map, keeping the old one, and update the secret.
  2. Set `BROKER_CRED_ACTIVE_KID` to the new kid and deploy. New credentials and signed links use it; old credentials still verify.
  3. Each old credential is re-wrapped to the new kid the next time it authenticates (audited as `credential.rewrapped`).
  4. Check `GET /admin/broker-delivery/credential-keys` until `on_old_kids` is 0, or revoke and re-issue the stragglers.
  5. Remove the old kid from the map. Any credential still on it stops working.
- Signups: the daily `signup_finish` job sets `finished_at` once every list a signup is on is 90 days old (45-day window + extension); signups then follow the 24-month clock. A finished signup that is re-listed is unfinished again until 90 days after the new list. Issuing a credential with `BROKER_CRED_KEYS` unset/invalid or `BROKER_CRED_ACTIVE_KID` not in the map returns `503 {"error":"broker_cred_misconfigured"}` (logged without key material). Texas broker requests stay at 3 years.
- A failed list save is loud: a counts-only `list.save_failed` audit row, a `scheduled_job` error log for `broker_lists`, and the requests are listed again next run. Broker data ages from the finish point (status received, or list issue + 90 days), and download/credential audit history is dropped 24 months after each event.
- **Live feed:** `GET /broker/v1/feed` (same credential as `GET /broker/v1/lists`) returns `{feed:"live", delivery:"https-pull", cadence:"monthly", lists:[manifests]}`. Lists are downloaded over HTTPS. They are not emailed. How-to for people and for agents, plus the synthetic kit: [docs/broker-live-feed/README.md](docs/broker-live-feed/README.md).

## Broker participation tracker

Public read: `GET /api/brokers/participation` (`Cache-Control: public, max-age=300, stale-while-revalidate=3600`). Status is derived only from `outreach_events` (migration `0015`). The consumer catalog table `brokers` is unchanged; SOS rows live in `registry_brokers`, keyed by `registration_id`.

`public_ok = 0` contact addresses are stored for the admin account and are omitted from every public response. The public serializer copies an allow-list only.

Admin routes (`/api/admin/brokers/*`) require a session for the admin account: `users.is_admin = 1` (set on the first `POST /admin/bootstrap` user) or `ADMIN_USER_ID` equal to that account's id. They send `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store`. Import: `POST /api/admin/brokers/import?dry_run=1` with `text/csv`, or JSON `{"dry_run":true,"csv":"..."}`. Formats: SOS registry (`registration_id`, `public_ok`, …), outreach tracker (`first_contact_date`, `status`, …), and a mail log (`registration_id,type,occurred_at,message_sha256,note`). A dry run does not write. Duplicate company names in the tracker are reported as `ambiguous_name` unless the row includes `registration_id`.

`outreach_events` is append-only (triggers reject UPDATE, DELETE, and REPLACE). Raw messages go to the private `OUTREACH_EVIDENCE` R2 binding (placeholder bucket, not created by this change). The inbound handler for `broker-<registration_id>@outreach.droptexas.com` is in the Worker `email()` export and is **not attached**. It does not touch apex mail. There is no third-party mail provider.

Full request and response shapes: [docs/broker-live-feed/AGENT.md](docs/broker-live-feed/AGENT.md).

## Adding a new opt-out service
Edit `src/services.js` and add an entry to `SERVICES`:
```js
{ id: 'lexisnexis', category: 'brokers', name: 'LexisNexis', url: 'https://...', reverifyMonths: 6, notes: '' }
```
`category` must match a `CATEGORIES` id (add a category there if needed). `reverifyMonths` sets the default next re-verification date (submitted date + N months; 12 for credit freezes). No other code changes are needed.

## Notes
- Re-verification dates auto-fill when "Date submitted" is set and stay editable.
- Overdue re-verifications are listed in red at the top and highlighted on cards.

## Texas broker requests tab (TDPSA)

The **Texas broker requests** tab lists every broker in the [Texas SOS data broker registry](https://texas-sos.appianportalsgov.com/data-broker-registry) (bundled export: `src/data/tx-brokers.json`, 445 brokers, exported 2026-10-21). For each broker it builds a Texas Data Privacy and Security Act deletion + opt-out email with **Copy email** and **Open in mail app** (mailto:) buttons. The dashboard never sends email; you send it, then mark it sent.

- Tracking per broker: date sent, 45-day deadline (auto), status (sent, extended +45, completed, no data, not completed (stored as `denied`), appealed +60, AG complaint), response notes. Overdue requests show in red with appeal / AG complaint guidance.
- Requests are per-user D1 rows (`optout_requests`, `kind = 'tx'`, cascade-deleted with the user) on the signed-in session (cookie; any session must pass TOTP when it is enrolled, same rule as above; CSRF on writes). `/txrequests` is not served. Nothing is cached in the browser; a 401/403 shows a "sign in" note, not "offline".
  - `GET /tx-requests` → `[{id, status, sentDate, deadline, notes, updatedAt}]` (max 5000, newest first).
  - `GET /tx-requests/:id` → one object, or `404`.
  - `PUT /tx-requests/:id` with `{status, sentDate?, deadline?, notes?}` → the stored object. `id` is `tx-` + 1–61 of `[a-z0-9-]` (else `400`). `status` is one of `not_sent, sent, extended, appealed, completed, no_data, denied, ag_complaint` (else `400`). Dates are `YYYY-MM-DD`; `notes` is capped at 2000 characters (stored as plain text, like opt-out notes). Writes have their own limiter, `tx` (60/hour per account; a full 445-broker pass is >= 445 PUTs, so it spans ~8 hourly windows, and the dashboard holds unsaved edits and retries after `Retry-After`; rejected requests count; `429` + `Retry-After`), and write an `audit_log` row. The dashboard calls these on the same origin as `/api/tx-requests[/:id]` (an alias to the routes above).
  - D1 mapping (same as `scripts/kv-mapping.mjs`): `not_sent→queued`, `sent→submitted`, `extended/appealed→pending`, `completed/no_data→confirmed` (`no_data` kept as `sub_status = no_record`), `denied/ag_complaint→denied`. The exact client status round-trips via `sub_status`.
- **Your identifiers** (name, aliases, addresses, phones, emails) are the encrypted D1 profile on the signed-in session at `/profile` (same-origin `/api/profile`). They are not in the site's code. `/settings/profile` is not served.
- **Refreshing the registry:** on the registry site click "Export to Excel", then use "Upload newer registry export" in the tab (XLSX or CSV). An uploaded list is kept in that browser only; to update the bundled list for all devices, replace `src/data/tx-brokers.json` and redeploy.

## Deploying updates

```bash
cd worker && npx wrangler deploy && cd ..
# production build: leave VITE_API_URL empty (same-origin /api/* on droptexas.com via the service binding)
npm run build && npx wrangler pages deploy dist --project-name <project> --branch main
```

Checklist categories now also include People-search sites, Search & apps, and Specialty reports (Innovis, LexisNexis Risk, ChexSystems, NCTUE freezes; 12-month re-verify). Add services in `src/services.js` as before.

## Social sign-in
Provider console setup for Google and Microsoft sign-in: see [docs/oauth-setup.md](docs/oauth-setup.md).

## Inactive accounts (24-month deletion)
- `last_active_at` is set whenever a session is created (password/MFA login, social sign-in, refresh), in the same D1 batch as the session INSERT, and a new sign-in clears any pending warning.
- A daily cron job (`inactiveAccounts`, alongside `purge` and `expireAudit`) sends **one** warning email to accounts inactive for `INACTIVE_WARN_DAYS`. The email text states the actual number of months and the days left, derived from the config.
- At `INACTIVE_DELETE_DAYS` the account is deleted, **but only if** a warning was recorded at least `INACTIVE_MIN_NOTICE_DAYS` earlier. Deleting the `users` row cascades to sessions, identities, handoffs, backup codes, profile, opt-out requests, confirmations and encrypted PII payloads. `audit_log` rows keep only the user id and expire on their own schedule.
- **Mailer stub**: the `[[send_email]] MAILER` binding and `MAIL_FROM` are commented out in `wrangler.toml`. Without them nobody is warned, so nobody is deleted.
- **Backlog**: each run warns at most 100 accounts (`LIMIT 100`). A larger backlog drains over the following daily runs, and each account still gets the full notice period after its own warning, so a backlog delays deletions and never shortens notice. A failed send is skipped (no address logged) and retried next run.
- **Deadline in the email**: deletion happens at the later of last activity + `INACTIVE_DELETE_DAYS` and warning + `INACTIVE_MIN_NOTICE_DAYS`. The email states that real per-account deadline (days left and a UTC date): about 29-30 days for an on-time warning, 14 days for a late one. Signing in at any point before deletion resets `last_active_at` and clears the warning, so the next run cannot delete the account.
- Social-only accounts still have a synthetic `<id>@users.invalid` placeholder. It is sealed like any other account address (`email_placeholder = 1`). The job skips those rows. Warning them needs the real identity email from `user_identities`, which is a separate change.
- The public privacy policy should state this 24-month inactivity deletion; that page lives in the landing site repo.

## Logging (Workers Logs)
- `worker/wrangler.toml` enables Workers Logs: `[observability] enabled = true`, `head_sampling_rate = 1` (every request is logged).
- **Only `worker/src/log.js` may log.** Everything else calls `log(event, fields)` / `logError(event, err, fields)`. `npm --prefix worker run check:logs` fails if `console.*` appears anywhere else in `worker/src`.
- Fields are allowlisted (`method`, `route`, `status`, `ms`, `surface`, `counts`, `deleted`, `warned`, `job`, `error`). Request bodies, headers, cookies, tokens, query strings, IPs, user agents and PII are never logged. Routes are normalized (`/optouts/:id`) so ids and user input never appear. Errors log only the error name (no message or stack). Free text is scrubbed of emails, long tokens and phone numbers as a second line of defense.
- One `request` line per response from every surface: `accounts` (sign-in host), `app`, `api`, including 403 origin rejects, OPTIONS preflights and 500s. Requests for `/records`, `/txrequests`, and `/settings` log `surface` `app` and status 404. Scheduled jobs log counts only (`purge`, `audit_expiry`, `inactive_accounts`). One `scheduled` handler (`runScheduled` in `worker/src/index.js`) runs all three independently; a failed job logs `scheduled_job` with its name and error class, and the others still run.
