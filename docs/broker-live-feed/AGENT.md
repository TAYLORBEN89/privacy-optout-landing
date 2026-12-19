# Agent guide: participation tracker and live feed

Use this when wiring Landing pages `/brokers` and `/for-brokers`, or when operating the admin import. DROP Texas is a private voluntary program, not a government agency. Do not describe the program as a regulator, and do not claim that it transmits messages, removes records, or judges compliance. Do not put a person's name in public copy, fixtures, or API examples.

Code and tests live in the Worker. Do not deploy, do not run Wrangler against a remote account, do not apply remote migrations, do not change DNS, and do not send mail.

## Public participation response

`GET /api/brokers/participation`

No session. Cacheable.

`Cache-Control: public, max-age=300, stale-while-revalidate=3600`

`Content-Type: application/json; charset=utf-8`

```json
{
  "schema_version": 1,
  "program": "DROP Texas",
  "registry_source": "Texas SOS data broker registry",
  "registry_url": "https://texas-sos.appianportalsgov.com/data-broker-registry",
  "registry_date": "2026-11-04",
  "methodology": "DROP Texas is a private voluntary program, not a government agency. ...",
  "counts": {
    "registered": 2,
    "delivered": 0,
    "bounced": 0,
    "no_response": 1,
    "declined": 0,
    "joined": 0,
    "not_contacted": 1
  },
  "brokers": [
    {
      "name": "Acme Privacy, Inc.",
      "registration_id": "90000201",
      "registry_source": "https://texas-sos.appianportalsgov.com/data-broker-registry",
      "registry_date": "2026-11-04",
      "status": "Not yet contacted",
      "first_contacted_at": null,
      "last_followup_at": null,
      "responded_at": null,
      "public_privacy_email": "privacy@acme.example",
      "request_url": "https://acme.example/privacy"
    }
  ]
}
```

`public_privacy_email` is present only when `public_ok` is yes. Otherwise the key is absent. `counts.registered` equals the sum of `joined`, `declined`, `no_response`, `bounced`, and `not_contacted`. `delivered` counts brokers with at least one `delivered` event and can overlap those five.

Status strings are exactly: `Joined`, `Declined`, `No response yet`, `Undeliverable/Bounced`, `Not yet contacted`.

`responded_at` is set only when the status is `Joined` or `Declined`. A `reply` that does not carry one of those decisions is still stored for the admin account. An `opt_out` event means outreach mail should stop and does not change the status. `request_url` is present only when the stored value is `http:` or `https:`, has no userinfo, and contains no `@`.

Timestamps are ISO-8601 UTC (`2026-11-01T00:00:00.000Z`) or null. `registry_date` is `YYYY-MM-DD`.

The serializer copies only those fields. It does not return `public_ok`, staff addresses, notes, message hashes, or R2 keys.

Landing: fetch this JSON server-side or from the browser (allowlisted origin) and render `/brokers`. Link the methodology. Point corrections to help@droptexas.com.

## Live feed

Public description (no session, same cache header as participation):

`GET /api/brokers/live-feed`

Authenticated pull (bearer credential, `Cache-Control: no-store`):

`GET /broker/v1/feed`

```json
{
  "feed": "live",
  "delivery": "https-pull",
  "cadence": "monthly",
  "lists": []
}
```

Each list object matches `GET /broker/v1/lists`: `list_id`, `broker_id`, `list_type`, `version`, `created_at`, `response_due`, `row_count`, `file_name`, `sha256`, `hash`, `status_codes`, `response_window_days`.

Download and status routes are unchanged:

- `GET /broker/v1/lists/{list_id}/manifest`
- `GET /broker/v1/lists/{list_id}/file` (`X-Content-SHA256` is the manifest `sha256`)
- `POST /broker/v1/lists/{list_id}/link`
- `POST /broker/v1/lists/{list_id}/status?version={n}` body CSV `Id,Status`

Hashing and status codes: [broker-spec.md](../broker-spec.md). Lists contain hashes and opaque ids only.

### Synthetic kit

| File | Path | Route |
| --- | --- | --- |
| CSV | `docs/broker-live-feed/synthetic-deletion-list.csv` | `GET /api/brokers/live-feed/kit.csv` |
| Manifest | `docs/broker-live-feed/manifest.json` | `GET /api/brokers/live-feed/manifest.json` |

The Worker serves the bytes exported from `worker/src/liveFeedKit.js`. `scripts/live-feed-kit.test.mjs` fails if the docs copies drift.

Verification steps:

1. SHA-256 the CSV file bytes. Expect `eca97393d3deabd5a29b94908433ac0902cd5d24606d37ae7d44b6bb1f033064`. The kit response sets the same value on `X-Content-SHA256`.
2. Header must be `Id,Hash`. LF endings. Rows sorted by `Id`.
3. Recompute `examples[].sha256_base64` from `examples[].standardized` (SHA-256, UTF-8, standard Base64).
4. A status practice file is `Id,Status` with codes 2, 3, 4, or 5. Do not upload it to a live list id. The kit is not a list in D1.

Landing `/for-brokers` can offer both downloads and link `GET /api/brokers/live-feed` for the endpoint list.

### Turning the feed on for one registry row

1. Log a join: `POST /api/admin/brokers/events` `{"registration_id":"90000901","type":"status_change","occurred_at":"2026-11-20T00:00:00Z","note":"joined"}`.
2. Link the feed id (this upserts `delivery_brokers` and sets `registry_brokers.delivery_broker_id`):

```json
POST /api/admin/brokers/delivery
{"registration_id":"90000901","broker_id":"feed-co","list_types":"email,phone,ndz","enabled":true}
```

`broker_id` defaults to `tx` plus the registration id. `enabled: false` links the row without including it in the monthly job. `{"registration_id":"90000901","broker_id":null}` clears the link and leaves the delivery row in place.

3. Issue a credential with the existing token route `POST /admin/broker-delivery/brokers/feed-co/credentials`. The secret is returned once. That route stays on `API_TOKEN` / `BROKER_ADMIN_TOKEN`, not the session gate.
4. The broker calls `GET /broker/v1/feed`.

## Admin routes

Session cookie `__Host-sid`, header `X-CSRF-Token`, and an allowlisted `Origin` on POST. The account must have `users.is_admin = 1` (the bootstrap user) or match `ADMIN_USER_ID` (the account id, not a name or email).

Every admin response, including 401 and 403, sends:

- `X-Robots-Tag: noindex, nofollow`
- `Cache-Control: no-store`

| Method | Path | Body |
| --- | --- | --- |
| GET | `/api/admin/brokers` | Admin fields, including `privacy_email` and `public_ok`, plus derived status and `live_feed` |
| GET | `/api/admin/brokers/{registration_id}` | That broker plus `events[]` (`message_sha256`, `evidence_r2_key`, `actor`, `note`) |
| POST | `/api/admin/brokers/events` | `{registration_id, type, occurred_at, message_sha256?, note?}` |
| POST | `/api/admin/brokers/evidence?registration_id=&type=reply\|bounce` | Raw `.eml` (`message/rfc822`). Response is `{ok, registration_id, type, message_sha256, duplicate, id}` and does not include the R2 key |
| POST | `/api/admin/brokers/import` | CSV or `{"csv","dry_run"}` |
| POST | `/api/admin/brokers/delivery` | Link or unlink the live feed |

Event `type` is one of `sent`, `delivered`, `followup_1`, `followup_2`, `reply`, `bounce`, `opt_out`, `status_change`, `correction`.

`note` is empty, or one of `joined`, `declined`, `no_response`, `bounced`, `not_contacted`, `inbound`. `status_change` and `correction` require a status note. Free text is rejected so a person's name is not stored in the log. `actor` is always `admin`, `import`, or `email-routing`.

`occurred_at` is unix seconds, `YYYY-MM-DD` (UTC midnight), or an ISO-8601 timestamp, from 2020 through one day ahead of the server clock.

A second identical event (same registration id, type, time, hash, and note) returns the existing id and `duplicate: true`.

### Dry-run import

Preview, then write. The preview lists field names, not email addresses.

```http
POST /api/admin/brokers/import?dry_run=1
Content-Type: text/csv

broker_name,registration_id,...
```

`dry_run=1`, `true`, or `yes` are the same. JSON works too:

```json
POST /api/admin/brokers/import
Content-Type: application/json

{"dry_run": true, "csv": "<file text>"}
```

Omit `dry_run` only when the preview is acceptable. Re-running a file is idempotent: unchanged brokers and identical events are skipped.

```json
{
  "dry_run": true,
  "format": "tx_brokers",
  "summary": {
    "rows": 2,
    "insert": 2,
    "update": 0,
    "unchanged": 0,
    "events_insert": 0,
    "events_skip": 0,
    "errors": 0
  },
  "changes": [
    {"registration_id": "90000201", "action": "insert", "fields": ["name", "public_ok"], "row": 2}
  ],
  "changes_truncated": false,
  "errors": []
}
```

`POST /api/admin/brokers/import` accepts a body up to 2 MB. `POST /api/admin/brokers/evidence` accepts a body up to 5 MB. Other signed routes stay at 64 KB. A full SOS export is about 135 KB.

Three formats, chosen from the header:

1. **SOS registry** (`tx_brokers`). Header includes `broker_name`, `registration_id`, and `public_ok`. Also read: `website`, `privacy_contact_email`, `privacy_request_url`, `source_url`, `source_date`, `contact_confidence`, `email_type`. `mailing_address` and `phone` are accepted and not stored. Quoted commas and newlines (CRLF) stay inside the field they belong to. `public_ok` must be `yes` or `no`. Anything else rejects that row (it is not treated as public). Whitespace inside a URL is removed.
2. **Outreach tracker** (`outreach_tracker`). Header includes `broker_name`, `first_contact_date`, and `status`. Dates become `sent`, `followup_1`, `followup_2`, and `reply`. `status` `joined` or `declined` adds a `status_change`. `bounced` / `undeliverable` adds a `bounce`. `opt_out` adds an `opt_out`. `email_used`, `evidence_link`, `notes`, and any other free-text summary are ignored. Match the company to a registry row by exact name. If two rows share that name, the row errors with `ambiguous_name` unless it also has `registration_id`.
3. **Mail log** (`mail_log`). Header `registration_id,type,occurred_at,message_sha256,note`. Use this for dates copied by hand from the program mailbox. The broker must already exist.

Error `code` values include `bad_header`, `bad_row`, `bad_registration_id`, `duplicate_registration_id`, `bad_public_ok`, `bad_email`, `bad_date`, `bad_name`, `bad_url`, `bad_status`, `bad_type`, `bad_note`, `bad_hash`, `unknown_broker`, `ambiguous_name`.

## Inbound mail

`worker/src/outreachEmail.js`, invoked from `email()` in `worker/src/index.js`.

- Recipient must be `broker-<digits>@outreach.droptexas.com` (4 to 12 digits).
- Unknown or malformed recipients are rejected with `unknown recipient`. Nothing is written and nothing is forwarded. The apex domain is ignored.
- A known broker: SHA-256 the raw bytes, store `outreach/<registration_id>/<unix>-<sha256>.eml` in R2 binding `OUTREACH_EVIDENCE`, append `reply` (note `inbound`) or `bounce`.
- Bounce if the sender is `mailer-daemon` or `postmaster`, the content type is a delivery report, or the subject says undeliverable.
- Forward a copy to `info@droptexas.com` with the platform forward. No third-party SMTP API.
- The same message hash is not logged twice. The forward still happens.
- The handler catches its own errors. The Email Routing route is not attached in Wrangler, and the R2 bucket is a placeholder. Do not create either from this change.

## Checks

```bash
npm test
npm --prefix worker run check:origins
npm --prefix worker run check:logs
npm --prefix worker run check:sql
```

Worker tests cover the migration, `public_ok = no` redaction, all five statuses, corrections, append-only triggers, admin auth, robots header, dry-run CSV including a quoted newline, the live feed, and the email handler.
