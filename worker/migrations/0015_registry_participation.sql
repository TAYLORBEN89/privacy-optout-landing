-- 0015: Texas SOS data-broker participation tracker.
-- The consumer opt-out catalog `brokers` (0001) is a different table and is not changed.
-- registry_brokers is the SOS registry, keyed by registration_id.
-- outreach_events is append-only: application code only inserts, and triggers reject UPDATE, DELETE,
-- and INSERT OR REPLACE of an existing id (D1 runs with recursive_triggers off, so a replace guard is required).
-- public_ok = 0 emails are stored for the admin account and must never be copied into a public response.
-- Not applied remotely by this change.

CREATE TABLE registry_brokers (
  registration_id     TEXT PRIMARY KEY,                 -- Texas SOS registration number, digits only
  name                TEXT NOT NULL,
  privacy_email       TEXT,                             -- registry contact; public only when public_ok = 1
  request_url         TEXT,
  registry_source     TEXT NOT NULL,
  registry_date       TEXT NOT NULL,                    -- YYYY-MM-DD
  public_ok           INTEGER NOT NULL DEFAULT 0 CHECK (public_ok IN (0, 1)),
  website             TEXT,
  email_type          TEXT,                             -- generic | personal_or_unclear, or NULL
  contact_confidence  TEXT,
  delivery_broker_id  TEXT REFERENCES delivery_brokers(broker_id), -- live-feed roster slug, when linked
  updated_at          INTEGER NOT NULL
);
CREATE INDEX registry_brokers_delivery ON registry_brokers(delivery_broker_id);

CREATE TABLE outreach_events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  registration_id  TEXT NOT NULL REFERENCES registry_brokers(registration_id),
  type             TEXT NOT NULL CHECK (type IN (
                     'sent', 'delivered', 'followup_1', 'followup_2', 'reply', 'bounce',
                     'opt_out', 'status_change', 'correction'
                   )),
  occurred_at      INTEGER NOT NULL,                    -- unix seconds UTC
  message_sha256   TEXT CHECK (message_sha256 IS NULL OR length(message_sha256) = 64),
  evidence_r2_key  TEXT,                                -- private bucket key; never returned by a public route
  actor            TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 32),
  note             TEXT
);
CREATE INDEX outreach_events_reg ON outreach_events(registration_id, occurred_at, id);

CREATE TRIGGER outreach_events_no_update BEFORE UPDATE ON outreach_events
BEGIN SELECT RAISE(ABORT, 'outreach_events is append-only'); END;
CREATE TRIGGER outreach_events_no_delete BEFORE DELETE ON outreach_events
BEGIN SELECT RAISE(ABORT, 'outreach_events is append-only'); END;
CREATE TRIGGER outreach_events_no_replace BEFORE INSERT ON outreach_events
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM outreach_events WHERE id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'outreach_events is append-only'); END;

-- The first account created by POST /admin/bootstrap is the admin account (is_admin = 1).
-- An existing account can be designated with the ADMIN_USER_ID var (the account id, not a name or email).
ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1));
