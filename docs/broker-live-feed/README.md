# Broker participation and the live deletion-list feed

DROP Texas is a private voluntary program. It is not a government agency. This note is for the public Broker Participation page (`/brokers`) and the broker how-to page (`/for-brokers`). Landing can link the files in this folder; the same bytes are also served by the API.

## What a visitor sees

`GET /api/brokers/participation` returns one row per company on the Texas Secretary of State data broker registry.

Each row shows the company name, registration number, registry source and date, a status, the dates of the first message and the latest follow-up, the decision date when the status is Joined or Declined, an `http` or `https` request URL when the registry lists one, and a company privacy address **only when that address is a generic company address** (`public_ok = yes`). A personal or unclear address is stored for the program operator and is left off the public response. A request value that is not an `http` or `https` URL, or that contains `@`, is left off too. The page does not show staff names, message text, or file locations.

Status is computed only from the event log:

| Status | Meaning |
| --- | --- |
| Not yet contacted | No outreach event yet |
| No response yet | A message or follow-up was logged, and no join or decline has been logged |
| Undeliverable/Bounced | The latest delivery outcome is a bounce, and no join or decline has been logged |
| Joined | A logged reply, status change, or correction says `joined` |
| Declined | A logged reply, status change, or correction says `declined` |

`responded_at` is set only for Joined and Declined. A reply that does not record one of those decisions stays in the admin log and does not fill `responded_at`. An `opt_out` event means outreach mail should stop. It does not change the participation status.

An initial message and up to two follow-ups are logged by hand. A later correction replaces the label and keeps the earlier events. A broker can ask for a correction by emailing help@droptexas.com.

The response is cacheable: `Cache-Control: public, max-age=300, stale-while-revalidate=3600`.

## The live feed

Brokers that join can download hash-only deletion lists over HTTPS. Lists are not emailed.

1. The operator links the registry row to a feed id: `POST /api/admin/brokers/delivery` with `{registration_id, broker_id}`.
2. The operator issues a credential on the existing route `POST /admin/broker-delivery/brokers/{broker_id}/credentials` (the token is shown once).
3. The broker calls `GET /broker/v1/feed` with `Authorization: Bearer <token>`.

The feed returns the same manifests as `GET /broker/v1/lists`, plus `feed: "live"`, `delivery: "https-pull"`, and `cadence: "monthly"`. A new list version is published on the 1st of each month. The broker has 45 days to return statuses. The file format, hashing rules, and status codes are in [broker-spec.md](../broker-spec.md).

Other broker calls, unchanged:

- `GET /broker/v1/lists/{list_id}/manifest`
- `GET /broker/v1/lists/{list_id}/file`
- `POST /broker/v1/lists/{list_id}/link`
- `POST /broker/v1/lists/{list_id}/status?version={n}` with a CSV `Id,Status`

## Check the synthetic kit before using a live list

The kit is fictional. It is not a list of real people.

1. Download [synthetic-deletion-list.csv](synthetic-deletion-list.csv) (or `GET /api/brokers/live-feed/kit.csv`).
2. Download [manifest.json](manifest.json) (or `GET /api/brokers/live-feed/manifest.json`).
3. Hash the CSV bytes (UTF-8, including the final newline) with SHA-256 and compare the hex digest to `sha256` in the manifest and to the `X-Content-SHA256` response header.

```bash
openssl dgst -sha256 docs/broker-live-feed/synthetic-deletion-list.csv
```

The expected digest is `eca97393d3deabd5a29b94908433ac0902cd5d24606d37ae7d44b6bb1f033064`.

4. Rebuild each hash from the `examples` in the manifest. Standardize the email (trim, lowercase, keep `+` and `.`), then SHA-256 the UTF-8 bytes and Base64-encode the digest. `KIT-EMAIL-001` is the published vector for `jane.doe+tx@example.com`.
5. Confirm the header is exactly `Id,Hash`, rows are sorted by `Id`, and the line ending is LF.

Returning statuses is the same shape as a live list: a CSV with the header `Id,Status` and codes 2 (exempt), 3 (deleted), 4 (opted out), or 5 (not found). The kit is not loaded as a live list, so a status file for these ids is a local format check only. A credentialed broker uploads statuses for a list id from `GET /broker/v1/feed`.

## Operator notes

Import and event logging are admin-only. See [AGENT.md](AGENT.md) for the exact routes, the dry-run import, and the three CSV shapes.

Inbound replies to `broker-<registration_id>@outreach.droptexas.com` are handled by the Worker `email()` export. That route is not attached. It stores the raw message in a private bucket, logs a `reply` or `bounce`, and forwards a copy to info@droptexas.com. It does not accept mail for the apex domain.
