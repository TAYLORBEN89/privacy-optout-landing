// Pure participation model: CSV parsing, status derivation, import planning, public serializer.
// No D1, no bindings. Public status comes only from outreach events.

export const REGISTRY_URL = 'https://texas-sos.appianportalsgov.com/data-broker-registry';
export const REGISTRY_LABEL = 'Texas SOS data broker registry';
export const METHODOLOGY =
  'DROP Texas is a private voluntary program, not a government agency. Each status is derived only from logged outreach events: an initial message and up to two follow-ups, plus any reply. A broker can ask for a correction by emailing info@droptexas.com. Corrections are logged with a date. Company names and registration numbers come from the Texas Secretary of State data broker registry.';
export const LIVE_FEED_NOTICE =
  'DROP Texas is a private voluntary program, not a government agency. The live feed is an HTTPS download of hash-only deletion lists. Lists are not emailed. A broker checks the file checksum, then compares the hashes with hashes of its own records.';

export const EVENT_TYPES = ['sent', 'delivered', 'followup_1', 'followup_2', 'reply', 'bounce', 'opt_out', 'status_change', 'correction'];
export const PUBLIC_STATUS = {
  joined: 'Joined',
  declined: 'Declined',
  no_response: 'No response yet',
  bounced: 'Undeliverable/Bounced',
  not_contacted: 'Not yet contacted',
};
const CONTACT = new Set(['sent', 'delivered', 'followup_1', 'followup_2']);
const DISPOSITION = new Set(['joined', 'declined', 'no_response', 'bounced', 'not_contacted']);
const NOTE_OK = new Set([...DISPOSITION, 'inbound']);
const ACTORS = new Set(['admin', 'import', 'email-routing']);
const REG_ID = /^\d{4,12}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SHA = /^[0-9a-f]{64}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BROKER_ID = /^[a-z0-9][a-z0-9_-]{1,39}$/;
const EARLIEST = 1577836800; // 2020-01-01 UTC

export const cleanName = (v) => String(v || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
const cell = (v) => String(v ?? '').trim();

/** RFC 4180 reader. Keeps quoted commas, doubled quotes, and newlines inside quotes. Accepts CRLF and a leading BOM. */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; continue; }
        quoted = false;
        continue;
      }
      field += c;
      continue;
    }
    if (c === '"' && field === '') { quoted = true; continue; }
    if (c === ',') { row.push(field); field = ''; continue; }
    if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      continue;
    }
    field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  if (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop();
  return rows;
}

export function detectFormat(header) {
  const set = new Set((header || []).map((h) => cell(h).toLowerCase()));
  if (set.has('registration_id') && set.has('public_ok') && set.has('broker_name')) return 'tx_brokers';
  if (set.has('broker_name') && set.has('first_contact_date') && set.has('status')) return 'outreach_tracker';
  if (set.has('registration_id') && set.has('type') && set.has('occurred_at')) return 'mail_log';
  return null;
}

export function parseTime(v, now = Math.floor(Date.now() / 1000)) {
  const s = cell(v);
  if (!s) return null;
  let sec = null;
  if (/^\d{10}$/.test(s)) sec = Number(s);
  else if (DAY.test(s)) sec = Math.floor(Date.parse(`${s}T00:00:00Z`) / 1000);
  else if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const t = Date.parse(s);
    sec = Number.isNaN(t) ? null : Math.floor(t / 1000);
  }
  if (sec == null || sec < EARLIEST || sec > now + 86400) return null;
  return sec;
}

function disposition(note) {
  const n = cell(note).toLowerCase();
  return DISPOSITION.has(n) ? n : null;
}

/**
 * Walk events in (occurred_at, id) order.
 * Contact events move Not yet contacted / Undeliverable to No response yet and do not override Joined or Declined.
 * A later bounce does not override Joined or Declined.
 * A reply sets Joined or Declined only when its note is that decision. Any other reply is kept for the admin log.
 * opt_out means outreach mail should stop. It does not change the participation status.
 * status_change and correction set the label. responded_at is set only while the label is Joined or Declined.
 * A correction is just a later event, so the latest explicit label wins.
 */
export function deriveParticipation(events) {
  const sorted = [...(events || [])].sort((a, b) => (a.occurred_at - b.occurred_at) || ((a.id || 0) - (b.id || 0)));
  let status = 'not_contacted';
  let first = null;
  let follow = null;
  let responded = null;
  let delivered = false;
  for (const e of sorted) {
    const t = e.occurred_at;
    if (e.type === 'delivered') delivered = true;
    if (CONTACT.has(e.type)) {
      if (first == null || t < first) first = t;
      if (status === 'not_contacted' || status === 'bounced') status = 'no_response';
    }
    if (e.type === 'followup_1' || e.type === 'followup_2') {
      if (follow == null || t > follow) follow = t;
    }
    if (e.type === 'bounce' && status !== 'joined' && status !== 'declined') status = 'bounced';
    if (e.type === 'reply') {
      const d = disposition(e.note);
      if (d === 'joined' || d === 'declined') {
        status = d;
        if (responded == null || t < responded) responded = t;
      } else if (status === 'not_contacted' || status === 'bounced') status = 'no_response';
    }
    // opt_out is recorded and does not change status or responded_at.
    if (e.type === 'status_change' || e.type === 'correction') {
      const d = disposition(e.note);
      if (!d) continue;
      status = d;
      if (d === 'joined' || d === 'declined') {
        if (responded == null || t < responded) responded = t;
      } else responded = null;
    }
  }
  if (status !== 'joined' && status !== 'declined') responded = null;
  return {
    status: PUBLIC_STATUS[status],
    status_key: status,
    first_contacted_at: first,
    last_followup_at: follow,
    responded_at: responded,
    delivered,
  };
}

/** Public request links are http(s) only, with no userinfo and no "@" anywhere in the string. */
export function publicRequestUrl(value) {
  const s = String(value ?? '').trim();
  if (!s || s.includes('@')) return null;
  let url;
  try { url = new URL(s); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  return s;
}

const iso = (sec) => (Number.isInteger(sec) ? new Date(sec * 1000).toISOString() : null);

/** Allow-list serializer. privacy_email is copied only when public_ok is 1. No other row fields are copied. */
export function toPublicBroker(row, derived) {
  const out = {
    name: row.name,
    registration_id: row.registration_id,
    registry_source: row.registry_source,
    registry_date: row.registry_date,
    status: derived.status,
    first_contacted_at: iso(derived.first_contacted_at),
    last_followup_at: iso(derived.last_followup_at),
    responded_at: iso(derived.responded_at),
  };
  if (row.public_ok === 1 && row.privacy_email) out.public_privacy_email = row.privacy_email;
  const requestUrl = publicRequestUrl(row.request_url);
  if (requestUrl) out.request_url = requestUrl;
  return out;
}

export function emptyCounts() {
  return { registered: 0, delivered: 0, bounced: 0, no_response: 0, declined: 0, joined: 0, not_contacted: 0 };
}

export function participationBody(brokers, eventsById) {
  const counts = emptyCounts();
  const out = [];
  let latest = null;
  for (const row of brokers) {
    const derived = deriveParticipation(eventsById.get(row.registration_id) || []);
    counts.registered++;
    counts[derived.status_key]++;
    if (derived.delivered) counts.delivered++;
    if (row.registry_date && (latest == null || row.registry_date > latest)) latest = row.registry_date;
    out.push(toPublicBroker(row, derived));
  }
  return {
    schema_version: 1,
    program: 'DROP Texas',
    registry_source: REGISTRY_LABEL,
    registry_url: REGISTRY_URL,
    registry_date: latest,
    methodology: METHODOLOGY,
    counts,
    brokers: out,
  };
}

export function validateEvent({ type, note, occurred_at, message_sha256, registration_id }, now) {
  if (!REG_ID.test(registration_id || '')) return 'bad_registration_id';
  if (!EVENT_TYPES.includes(type)) return 'bad_type';
  const when = typeof occurred_at === 'number' ? (occurred_at >= EARLIEST && occurred_at <= now + 86400 ? occurred_at : null) : parseTime(occurred_at, now);
  if (when == null) return 'bad_date';
  let sha = cell(message_sha256).toLowerCase();
  if (!sha) sha = null;
  else if (!SHA.test(sha)) return 'bad_hash';
  const n = cell(note).toLowerCase();
  if (n && !NOTE_OK.has(n)) return 'bad_note';
  if ((type === 'status_change' || type === 'correction') && !DISPOSITION.has(n)) return 'bad_note';
  if ((type === 'sent' || type === 'delivered' || type === 'followup_1' || type === 'followup_2' || type === 'bounce' || type === 'opt_out') && n) return 'bad_note';
  if (type === 'reply' && n && n !== 'inbound' && n !== 'joined' && n !== 'declined') return 'bad_note';
  return { type, note: n || null, occurred_at: when, message_sha256: sha, registration_id };
}

export function actorOf(name) {
  return ACTORS.has(name) ? name : 'admin';
}

export function deliveryBrokerIdOk(id) {
  return BROKER_ID.test(id || '');
}

function objOf(header, row) {
  const o = {};
  header.forEach((h, i) => { o[cell(h).toLowerCase()] = row[i] == null ? '' : row[i]; });
  return o;
}

function blankPlan(format, errors = []) {
  return {
    format,
    summary: { rows: 0, insert: 0, update: 0, unchanged: 0, events_insert: 0, events_skip: 0, errors: errors.length },
    changes: [],
    errors,
    writes: { brokers: [], events: [] },
  };
}

const TRACKER_STATUS = {
  '': null,
  not_contacted: null,
  no_response: null,
  contacted: null,
  sent: null,
  joined: 'joined',
  declined: 'declined',
  bounced: 'bounce',
  undeliverable: 'bounce',
  opt_out: 'opt_out',
  opted_out: 'opt_out',
};

function pushChange(plan, change) {
  if (plan.changes.length < 1000) plan.changes.push(change);
  else plan.changes_truncated = true;
}

function sameBroker(prev, next) {
  const fields = ['name', 'privacy_email', 'request_url', 'registry_source', 'registry_date', 'public_ok', 'website', 'email_type', 'contact_confidence'];
  const changed = [];
  for (const f of fields) if ((prev[f] ?? null) !== (next[f] ?? null)) changed.push(f);
  return changed;
}

function eventKey(e) {
  return `${e.registration_id}\u0001${e.type}\u0001${e.occurred_at}\u0001${e.message_sha256 || ''}\u0001${e.note || ''}`;
}

/**
 * Plan a CSV import. `state.brokers` and `state.events` are current rows.
 * The plan's writes carry emails for the apply step. Callers that answer HTTP must not return `writes`.
 */
export function planImport(text, state = {}, now = Math.floor(Date.now() / 1000)) {
  const rows = parseCsv(text);
  if (!rows.length) return blankPlan(null, [{ row: 1, code: 'bad_header' }]);
  const format = detectFormat(rows[0]);
  if (!format) return blankPlan(null, [{ row: 1, code: 'bad_header' }]);
  const plan = blankPlan(format);
  plan.summary.rows = rows.length - 1;
  const brokers = new Map((state.brokers || []).map((b) => [b.registration_id, { ...b, public_ok: b.public_ok === 1 || b.public_ok === true ? 1 : 0 }]));
  const byName = new Map();
  for (const b of brokers.values()) {
    const k = cleanName(b.name);
    const list = byName.get(k) || [];
    list.push(b);
    byName.set(k, list);
  }
  const seenEvents = new Set((state.events || []).map(eventKey));
  const seenIds = new Set();

  const addEvent = (ev, row) => {
    const key = eventKey(ev);
    if (seenEvents.has(key)) { plan.summary.events_skip++; return; }
    seenEvents.add(key);
    plan.writes.events.push(ev);
    plan.summary.events_insert++;
    pushChange(plan, { registration_id: ev.registration_id, action: 'event', type: ev.type, occurred_at: ev.occurred_at, row });
  };

  for (let i = 1; i < rows.length; i++) {
    const rowNum = i + 1;
    const raw = rows[i];
    if (raw.length === 1 && raw[0] === '') continue;
    if (raw.length !== rows[0].length) { plan.errors.push({ row: rowNum, code: 'bad_row' }); continue; }
    const o = objOf(rows[0], raw);
    if (format === 'tx_brokers') planTxRow(plan, o, rowNum, brokers, seenIds, now);
    else if (format === 'outreach_tracker') planTrackerRow(plan, o, rowNum, brokers, byName, addEvent, now);
    else planMailRow(plan, o, rowNum, brokers, addEvent, now);
  }
  plan.summary.errors = plan.errors.length;
  return plan;
}

function planTxRow(plan, o, rowNum, brokers, seenIds, now) {
  const registration_id = cell(o.registration_id);
  if (!REG_ID.test(registration_id)) { plan.errors.push({ row: rowNum, code: 'bad_registration_id' }); return; }
  if (seenIds.has(registration_id)) { plan.errors.push({ row: rowNum, registration_id, code: 'duplicate_registration_id' }); return; }
  seenIds.add(registration_id);
  const name = cleanName(o.broker_name);
  if (!name) { plan.errors.push({ row: rowNum, registration_id, code: 'bad_name' }); return; }
  const flag = cell(o.public_ok).toLowerCase();
  if (flag !== 'yes' && flag !== 'no') { plan.errors.push({ row: rowNum, registration_id, code: 'bad_public_ok' }); return; }
  const registry_date = cell(o.source_date);
  if (!DAY.test(registry_date)) { plan.errors.push({ row: rowNum, registration_id, code: 'bad_date' }); return; }
  let privacy_email = cell(o.privacy_contact_email).toLowerCase();
  if (privacy_email && (!EMAIL.test(privacy_email) || privacy_email.length > 254)) {
    plan.errors.push({ row: rowNum, registration_id, code: 'bad_email' }); return;
  }
  if (!privacy_email) privacy_email = null;
  const request_url = clipUrl(o.privacy_request_url);
  const website = clipUrl(o.website);
  if (request_url === false || website === false) { plan.errors.push({ row: rowNum, registration_id, code: 'bad_url' }); return; }
  const email_type = cell(o.email_type);
  const contact = cell(o.contact_confidence);
  const next = {
    registration_id,
    name,
    privacy_email,
    request_url,
    registry_source: cell(o.source_url) || REGISTRY_URL,
    registry_date,
    public_ok: flag === 'yes' ? 1 : 0,
    website,
    email_type: email_type === 'generic' || email_type === 'personal_or_unclear' ? email_type : null,
    contact_confidence: /^[a-z_]{1,32}$/.test(contact) ? contact : null,
    updated_at: now,
  };
  if (next.registry_source.length > 500) { plan.errors.push({ row: rowNum, registration_id, code: 'bad_url' }); return; }
  const prev = brokers.get(registration_id);
  if (!prev) {
    plan.summary.insert++;
    plan.writes.brokers.push(next);
    brokers.set(registration_id, next);
    pushChange(plan, { registration_id, action: 'insert', fields: Object.keys(next).filter((k) => k !== 'updated_at' && next[k] != null), row: rowNum });
    return;
  }
  const changed = sameBroker(prev, next);
  if (!changed.length) { plan.summary.unchanged++; return; }
  plan.summary.update++;
  plan.writes.brokers.push({ ...next, delivery_broker_id: prev.delivery_broker_id || null });
  brokers.set(registration_id, { ...prev, ...next });
  pushChange(plan, { registration_id, action: 'update', fields: changed, row: rowNum });
}

function clipUrl(v) {
  // Registry exports sometimes contain a space or line break inside a URL. Drop that whitespace
  // so the row still imports; reject only values that are too long.
  const s = cell(v).replace(/\s+/g, '');
  if (!s) return null;
  if (s.length > 500) return false;
  return s;
}

function planTrackerRow(plan, o, rowNum, brokers, byName, addEvent, now) {
  let broker = null;
  const explicit = cell(o.registration_id);
  if (explicit) {
    if (!REG_ID.test(explicit)) { plan.errors.push({ row: rowNum, code: 'bad_registration_id' }); return; }
    broker = brokers.get(explicit) || null;
    if (!broker) { plan.errors.push({ row: rowNum, registration_id: explicit, code: 'unknown_broker' }); return; }
  } else {
    const matches = byName.get(cleanName(o.broker_name)) || [];
    if (matches.length > 1) { plan.errors.push({ row: rowNum, code: 'ambiguous_name' }); return; }
    if (matches.length === 0) { plan.errors.push({ row: rowNum, code: 'unknown_broker' }); return; }
    broker = matches[0];
  }
  const statusKey = cell(o.status).toLowerCase().replace(/[\s-]+/g, '_');
  if (!Object.prototype.hasOwnProperty.call(TRACKER_STATUS, statusKey)) {
    plan.errors.push({ row: rowNum, registration_id: broker.registration_id, code: 'bad_status' }); return;
  }
  const dates = [
    ['sent', o.first_contact_date, null],
    ['followup_1', o.followup_1_date, null],
    ['followup_2', o.followup_2_date, null],
    ['reply', o.response_date, null],
  ];
  let last = null;
  const staged = [];
  for (const [type, raw, note] of dates) {
    if (!cell(raw)) continue;
    const occurred_at = parseTime(raw, now);
    if (occurred_at == null) { plan.errors.push({ row: rowNum, registration_id: broker.registration_id, code: 'bad_date' }); return; }
    last = occurred_at;
    staged.push({ registration_id: broker.registration_id, type, occurred_at, message_sha256: null, note, actor: 'import' });
  }
  const summary = cell(o.response_summary).toLowerCase();
  if (summary === 'joined' || summary === 'declined') {
    const reply = staged.find((e) => e.type === 'reply');
    if (reply) reply.note = summary;
  }
  const mapped = TRACKER_STATUS[statusKey];
  if (mapped === 'joined' || mapped === 'declined') {
    if (last == null) { plan.errors.push({ row: rowNum, registration_id: broker.registration_id, code: 'bad_date' }); return; }
    staged.push({ registration_id: broker.registration_id, type: 'status_change', occurred_at: last, message_sha256: null, note: mapped, actor: 'import' });
  } else if (mapped === 'bounce' || mapped === 'opt_out') {
    if (last == null) { plan.errors.push({ row: rowNum, registration_id: broker.registration_id, code: 'bad_date' }); return; }
    staged.push({ registration_id: broker.registration_id, type: mapped, occurred_at: last, message_sha256: null, note: null, actor: 'import' });
  }
  if (!staged.length) { plan.summary.unchanged++; return; }
  for (const ev of staged) addEvent(ev, rowNum);
}

function planMailRow(plan, o, rowNum, brokers, addEvent, now) {
  const checked = validateEvent({
    registration_id: cell(o.registration_id),
    type: cell(o.type).toLowerCase(),
    occurred_at: o.occurred_at,
    message_sha256: o.message_sha256,
    note: o.note,
  }, now);
  if (typeof checked === 'string') { plan.errors.push({ row: rowNum, code: checked }); return; }
  if (!brokers.has(checked.registration_id)) {
    plan.errors.push({ row: rowNum, registration_id: checked.registration_id, code: 'unknown_broker' }); return;
  }
  addEvent({ ...checked, actor: 'import' }, rowNum);
}

export function httpImportResult(plan, dryRun) {
  return {
    dry_run: !!dryRun,
    format: plan.format,
    summary: plan.summary,
    changes: plan.changes,
    changes_truncated: plan.changes_truncated === true,
    errors: plan.errors,
  };
}
