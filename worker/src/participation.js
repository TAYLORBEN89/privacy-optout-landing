// Public participation read, admin import / event log, and the live-feed link.
// Every D1 query is a literal prepared statement. Public JSON is built by toPublicBroker (allow-list).
import { json, loadSession, audit, allowedOrigins, corsHeaders } from './app.js';
import { timingSafeEqual } from './crypto.js';
import { reserve, clientIp, retryHeaders } from './ratelimit.js';
import { log } from './log.js';
import {
  METHODOLOGY, LIVE_FEED_NOTICE, REGISTRY_LABEL, REGISTRY_URL,
  deriveParticipation, participationBody, planImport, httpImportResult, validateEvent, actorOf,
  deliveryBrokerIdOk,
} from './participationModel.js';
import { SYNTHETIC_LIST_CSV, SYNTHETIC_LIST_SHA256, SYNTHETIC_MANIFEST_JSON } from './liveFeedKit.js';
import { readRawBytes, storeOutreachEvidence } from './evidence.js';

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const now = () => Math.floor(Date.now() / 1000);
const REG_ID = /^\d{4,12}$/;
const LIST_TYPES = ['email', 'phone', 'ndz'];
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const EVIDENCE_MAX_BYTES = 5 * 1024 * 1024;

const ROBOTS = { 'X-Robots-Tag': 'noindex, nofollow' };
const adminJson = (ctx, body, status = 200, extra = {}) => json(ctx, body, status, { ...ROBOTS, ...extra });

export function isOutreachPath(path) {
  return path === '/api/brokers/participation'
    || path === '/api/brokers/live-feed'
    || path === '/api/brokers/live-feed/kit.csv'
    || path === '/api/brokers/live-feed/manifest.json'
    || path === '/api/admin/brokers'
    || path.startsWith('/api/admin/brokers/');
}

function publicJson(env, origin, body, extra = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(env, origin),
      ...extra,
    },
  });
}

async function limited(env, req, scope) {
  const rl = await reserve(env, scope, clientIp(req));
  return rl.limited ? rl : null;
}

async function requireAdmin(ctx) {
  const cur = await loadSession(ctx);
  if (!cur) return { error: adminJson(ctx, { error: 'unauthorized' }, 401) };
  if (!cur.session.mfa) {
    const password = (cur.session.auth_method || 'password') === 'password';
    const enrolled = password || (await ctx.env.DB.prepare('SELECT totp_enabled FROM users WHERE id = ?1').bind(cur.session.user_id).first())?.totp_enabled;
    if (enrolled) return { error: adminJson(ctx, { error: 'mfa required', code: 'mfa_required' }, 403) };
  }
  const row = await ctx.env.DB.prepare('SELECT is_admin FROM users WHERE id = ?1').bind(cur.session.user_id).first();
  const want = String(ctx.env.ADMIN_USER_ID || '');
  const byId = !!want && timingSafeEqual(want, cur.session.user_id);
  if (!(row?.is_admin === 1 || byId)) return { error: adminJson(ctx, { error: 'forbidden' }, 403) };
  if (STATE_CHANGING.has(ctx.req.method) && !ctx.internal
    && !timingSafeEqual(ctx.req.headers.get('X-CSRF-Token') || '', cur.session.csrf || '')) {
    return { error: adminJson(ctx, { error: 'forbidden' }, 403) };
  }
  return { cur };
}

function groupEvents(events) {
  const map = new Map();
  for (const e of events) {
    const list = map.get(e.registration_id) || [];
    list.push(e);
    map.set(e.registration_id, list);
  }
  return map;
}

async function loadBrokers(env) {
  const rows = (await env.DB.prepare(
    `SELECT registration_id, name, privacy_email, request_url, registry_source, registry_date, public_ok, website, email_type, contact_confidence, delivery_broker_id
     FROM registry_brokers ORDER BY registration_id LIMIT 5000`,
  ).all()).results;
  return rows.map((r) => ({ ...r, public_ok: r.public_ok === 1 ? 1 : 0 }));
}

async function loadEvents(env) {
  return (await env.DB.prepare(
    'SELECT id, registration_id, type, occurred_at, message_sha256, note FROM outreach_events ORDER BY occurred_at, id LIMIT 20000',
  ).all()).results;
}

export async function publicParticipation(ctx) {
  const brokers = await loadBrokers(ctx.env);
  const events = groupEvents(await loadEvents(ctx.env));
  return publicJson(ctx.env, ctx.origin, participationBody(brokers, events));
}

export function publicLiveFeed(ctx) {
  return publicJson(ctx.env, ctx.origin, {
    schema_version: 1,
    feed: 'live',
    delivery: 'https-pull',
    cadence: 'monthly',
    program: 'DROP Texas',
    notice: LIVE_FEED_NOTICE,
    methodology: METHODOLOGY,
    format: {
      csv_header: 'Id,Hash',
      hash: 'SHA-256/UTF-8/Base64',
      file_name: 'droptx_<broker_id>-<list_type>-v<version>_<YYYYMMDD>.csv',
      manifest: ['list_id', 'broker_id', 'list_type', 'version', 'created_at', 'response_due', 'row_count', 'file_name', 'sha256'],
      status_header: 'Id,Status',
      status_codes: { 2: 'exempt', 3: 'deleted', 4: 'opted_out', 5: 'not_found' },
    },
    endpoints: {
      lists: 'GET /broker/v1/lists',
      feed: 'GET /broker/v1/feed',
      manifest: 'GET /broker/v1/lists/{list_id}/manifest',
      file: 'GET /broker/v1/lists/{list_id}/file',
      link: 'POST /broker/v1/lists/{list_id}/link',
      status: 'POST /broker/v1/lists/{list_id}/status?version={n}',
    },
    kit: {
      csv: '/api/brokers/live-feed/kit.csv',
      manifest: '/api/brokers/live-feed/manifest.json',
    },
    auth: 'Bearer credential issued to the broker organization',
    registry_source: REGISTRY_LABEL,
    registry_url: REGISTRY_URL,
  });
}

export function kitCsvResponse(env, origin) {
  return new Response(SYNTHETIC_LIST_CSV, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="synthetic-deletion-list.csv"',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'X-Content-SHA256': SYNTHETIC_LIST_SHA256,
      ...corsHeaders(env, origin),
    },
  });
}

export function kitManifestResponse(env, origin) {
  return new Response(SYNTHETIC_MANIFEST_JSON, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="manifest.json"',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(env, origin),
    },
  });
}

function adminBroker(row, derived, enabledById) {
  return {
    registration_id: row.registration_id,
    name: row.name,
    public_ok: row.public_ok === 1,
    privacy_email: row.privacy_email || null,
    request_url: row.request_url || null,
    registry_source: row.registry_source,
    registry_date: row.registry_date,
    website: row.website || null,
    email_type: row.email_type || null,
    status: derived.status,
    first_contacted_at: derived.first_contacted_at ? new Date(derived.first_contacted_at * 1000).toISOString() : null,
    last_followup_at: derived.last_followup_at ? new Date(derived.last_followup_at * 1000).toISOString() : null,
    responded_at: derived.responded_at ? new Date(derived.responded_at * 1000).toISOString() : null,
    live_feed: row.delivery_broker_id ? {
      broker_id: row.delivery_broker_id,
      enabled: enabledById.get(row.delivery_broker_id) === 1,
    } : null,
  };
}

async function enabledMap(env) {
  const rows = (await env.DB.prepare('SELECT broker_id, enabled FROM delivery_brokers ORDER BY broker_id LIMIT 5000').all()).results;
  return new Map(rows.map((r) => [r.broker_id, r.enabled]));
}

async function adminList(ctx) {
  const brokers = await loadBrokers(ctx.env);
  const grouped = groupEvents(await loadEvents(ctx.env));
  const enabled = await enabledMap(ctx.env);
  return adminJson(ctx, {
    brokers: brokers.map((row) => adminBroker(row, deriveParticipation(grouped.get(row.registration_id) || []), enabled)),
  });
}

async function adminOne(ctx, registrationId) {
  if (!REG_ID.test(registrationId)) return adminJson(ctx, { error: 'bad request' }, 400);
  const row = (await loadBrokers(ctx.env)).find((b) => b.registration_id === registrationId);
  if (!row) return adminJson(ctx, { error: 'not found' }, 404);
  const events = (await ctx.env.DB.prepare(
    `SELECT id, registration_id, type, occurred_at, message_sha256, evidence_r2_key, actor, note
     FROM outreach_events WHERE registration_id = ?1 ORDER BY occurred_at, id`,
  ).bind(registrationId).all()).results;
  const enabled = await enabledMap(ctx.env);
  return adminJson(ctx, {
    broker: adminBroker(row, deriveParticipation(events), enabled),
    events: events.map((e) => ({
      id: e.id,
      type: e.type,
      occurred_at: new Date(e.occurred_at * 1000).toISOString(),
      message_sha256: e.message_sha256 || null,
      evidence_r2_key: e.evidence_r2_key || null,
      actor: e.actor,
      note: e.note || null,
    })),
  });
}

export async function appendOutreachEvent(env, ev) {
  const dup = await env.DB.prepare(
    `SELECT id FROM outreach_events
     WHERE registration_id = ?1 AND type = ?2 AND occurred_at = ?3
       AND IFNULL(message_sha256, '') = ?4 AND IFNULL(note, '') = ?5 LIMIT 1`,
  ).bind(ev.registration_id, ev.type, ev.occurred_at, ev.message_sha256 || '', ev.note || '').first();
  if (dup) return { duplicate: true, id: dup.id };
  const r = await env.DB.prepare(
    `INSERT INTO outreach_events (registration_id, type, occurred_at, message_sha256, evidence_r2_key, actor, note)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
  ).bind(ev.registration_id, ev.type, ev.occurred_at, ev.message_sha256, ev.evidence_r2_key || null, actorOf(ev.actor), ev.note).run();
  return { duplicate: false, id: r.meta.last_row_id };
}

async function postEvent(ctx, cur) {
  const rl = await limited(ctx.env, ctx.req, 'registry');
  if (rl) return adminJson(ctx, { error: 'rate limited' }, 429, retryHeaders(rl.limited));
  let body = null;
  try { body = await ctx.req.json(); } catch { body = null; }
  if (!body || typeof body !== 'object') return adminJson(ctx, { error: 'bad request' }, 400);
  const checked = validateEvent(body, now());
  if (typeof checked === 'string') return adminJson(ctx, { error: 'bad request', code: checked }, 400);
  const exists = await ctx.env.DB.prepare('SELECT 1 FROM registry_brokers WHERE registration_id = ?1').bind(checked.registration_id).first();
  if (!exists) return adminJson(ctx, { error: 'not found' }, 404);
  const saved = await appendOutreachEvent(ctx.env, { ...checked, actor: 'admin', evidence_r2_key: null });
  const events = (await ctx.env.DB.prepare(
    'SELECT id, registration_id, type, occurred_at, note FROM outreach_events WHERE registration_id = ?1 ORDER BY occurred_at, id',
  ).bind(checked.registration_id).all()).results;
  await audit(ctx, cur.session.user_id, 'outreach.event', checked.registration_id);
  const derived = deriveParticipation(events);
  return adminJson(ctx, {
    ok: true, id: saved.id, duplicate: saved.duplicate, type: checked.type, status: derived.status,
  }, saved.duplicate ? 200 : 201);
}

function wantsDryRun(url, body) {
  const q = (url.searchParams.get('dry_run') || '').toLowerCase();
  if (q === '1' || q === 'true' || q === 'yes') return true;
  return !!(body && body.dry_run === true);
}

async function applyPlan(env, plan, at) {
  const brokerStmts = plan.writes.brokers.map((b) => env.DB.prepare(
    `INSERT INTO registry_brokers (
       registration_id, name, privacy_email, request_url, registry_source, registry_date,
       public_ok, website, email_type, contact_confidence, updated_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
     ON CONFLICT(registration_id) DO UPDATE SET
       name = excluded.name, privacy_email = excluded.privacy_email, request_url = excluded.request_url,
       registry_source = excluded.registry_source, registry_date = excluded.registry_date,
       public_ok = excluded.public_ok, website = excluded.website, email_type = excluded.email_type,
       contact_confidence = excluded.contact_confidence, updated_at = excluded.updated_at`,
  ).bind(
    b.registration_id, b.name, b.privacy_email, b.request_url, b.registry_source, b.registry_date,
    b.public_ok, b.website, b.email_type, b.contact_confidence, at,
  ));
  const eventStmts = plan.writes.events.map((e) => env.DB.prepare(
    `INSERT INTO outreach_events (registration_id, type, occurred_at, message_sha256, evidence_r2_key, actor, note)
     VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6)`,
  ).bind(e.registration_id, e.type, e.occurred_at, e.message_sha256, actorOf(e.actor), e.note));
  const stmts = [...brokerStmts, ...eventStmts];
  for (let i = 0; i < stmts.length; i += 40) await env.DB.batch(stmts.slice(i, i + 40));
}

async function postImport(ctx, cur) {
  const rl = await limited(ctx.env, ctx.req, 'registry');
  if (rl) return adminJson(ctx, { error: 'rate limited' }, 429, retryHeaders(rl.limited));
  const url = new URL(ctx.req.url);
  const type = (ctx.req.headers.get('Content-Type') || '').toLowerCase();
  let csv = '';
  let dryHint = false;
  if (type.includes('application/json')) {
    let body = null;
    try { body = await ctx.req.json(); } catch { body = null; }
    if (!body || typeof body.csv !== 'string') return adminJson(ctx, { error: 'bad request', code: 'bad_header' }, 400);
    if (body.csv.length > IMPORT_MAX_BYTES) return adminJson(ctx, { error: 'payload too large' }, 413);
    csv = body.csv;
    dryHint = body.dry_run === true;
  } else {
    const text = await readRawBytes(ctx.req.body, IMPORT_MAX_BYTES);
    if (text == null) return adminJson(ctx, { error: 'payload too large' }, 413);
    csv = new TextDecoder().decode(text);
  }
  const dryRun = wantsDryRun(url, { dry_run: dryHint });
  const at = now();
  const brokers = await loadBrokers(ctx.env);
  const events = await loadEvents(ctx.env);
  const plan = planImport(csv, { brokers, events }, at);
  if (!dryRun && (plan.writes.brokers.length || plan.writes.events.length)) await applyPlan(ctx.env, plan, at);
  log('outreach_import', {
    kind: dryRun ? 'dry_run' : 'apply',
    counts: {
      rows: plan.summary.rows, insert: plan.summary.insert, update: plan.summary.update,
      events_insert: plan.summary.events_insert, errors: plan.summary.errors,
    },
  });
  await audit(ctx, cur.session.user_id, dryRun ? 'outreach.import_dry_run' : 'outreach.import', plan.format || 'unknown');
  return adminJson(ctx, httpImportResult(plan, dryRun));
}

async function postEvidence(ctx, cur) {
  const rl = await limited(ctx.env, ctx.req, 'registry');
  if (rl) return adminJson(ctx, { error: 'rate limited' }, 429, retryHeaders(rl.limited));
  const url = new URL(ctx.req.url);
  const registration_id = url.searchParams.get('registration_id') || '';
  const type = (url.searchParams.get('type') || '').toLowerCase();
  if (!REG_ID.test(registration_id) || (type !== 'reply' && type !== 'bounce')) return adminJson(ctx, { error: 'bad request' }, 400);
  const exists = await ctx.env.DB.prepare('SELECT 1 FROM registry_brokers WHERE registration_id = ?1').bind(registration_id).first();
  if (!exists) return adminJson(ctx, { error: 'not found' }, 404);
  const bytes = await readRawBytes(ctx.req.body, EVIDENCE_MAX_BYTES);
  if (bytes == null) return adminJson(ctx, { error: 'payload too large' }, 413);
  if (!bytes.byteLength) return adminJson(ctx, { error: 'bad request' }, 400);
  const at = now();
  let stored;
  try { stored = await storeOutreachEvidence(ctx.env, { registrationId: registration_id, bytes, at }); }
  catch (e) {
    if (e?.code === 'evidence_unavailable') return adminJson(ctx, { error: 'unavailable' }, 503);
    throw e;
  }
  const dup = await ctx.env.DB.prepare(
    'SELECT id FROM outreach_events WHERE registration_id = ?1 AND message_sha256 = ?2 LIMIT 1',
  ).bind(registration_id, stored.sha256).first();
  let id = dup?.id;
  if (!dup) {
    const note = type === 'reply' ? 'inbound' : null;
    const saved = await appendOutreachEvent(ctx.env, {
      registration_id, type, occurred_at: at, message_sha256: stored.sha256, evidence_r2_key: stored.key, actor: 'admin', note,
    });
    id = saved.id;
  }
  await audit(ctx, cur.session.user_id, 'outreach.evidence', registration_id);
  return adminJson(ctx, { ok: true, registration_id, type, message_sha256: stored.sha256, duplicate: !!dup, id }, dup ? 200 : 201);
}

async function postDelivery(ctx, cur) {
  const rl = await limited(ctx.env, ctx.req, 'registry');
  if (rl) return adminJson(ctx, { error: 'rate limited' }, 429, retryHeaders(rl.limited));
  let body = null;
  try { body = await ctx.req.json(); } catch { body = null; }
  const registration_id = body?.registration_id || '';
  if (!REG_ID.test(registration_id)) return adminJson(ctx, { error: 'bad request', code: 'bad_registration_id' }, 400);
  const row = await ctx.env.DB.prepare('SELECT registration_id FROM registry_brokers WHERE registration_id = ?1').bind(registration_id).first();
  if (!row) return adminJson(ctx, { error: 'not found' }, 404);
  if (body.broker_id == null) {
    await ctx.env.DB.prepare('UPDATE registry_brokers SET delivery_broker_id = NULL, updated_at = ?1 WHERE registration_id = ?2').bind(now(), registration_id).run();
    await audit(ctx, cur.session.user_id, 'outreach.delivery_unlink', registration_id);
    return adminJson(ctx, { registration_id, live_feed: null });
  }
  const broker_id = String(body.broker_id || '').trim() || `tx${registration_id}`;
  if (!deliveryBrokerIdOk(broker_id)) return adminJson(ctx, { error: 'bad request', code: 'bad_broker_id' }, 400);
  const types = String(body.list_types || 'email,phone,ndz').split(',').map((s) => s.trim()).filter(Boolean);
  if (!types.length || types.some((t) => !LIST_TYPES.includes(t))) return adminJson(ctx, { error: 'bad request', code: 'bad_list_type' }, 400);
  const enabled = body.enabled === false ? 0 : 1;
  const at = now();
  await ctx.env.DB.prepare(
    `INSERT INTO delivery_brokers (broker_id, list_types, enabled, created_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(broker_id) DO UPDATE SET list_types = excluded.list_types, enabled = excluded.enabled`,
  ).bind(broker_id, types.join(','), enabled, at).run();
  await ctx.env.DB.prepare(
    'UPDATE registry_brokers SET delivery_broker_id = ?1, updated_at = ?2 WHERE registration_id = ?3',
  ).bind(broker_id, at, registration_id).run();
  await audit(ctx, cur.session.user_id, 'outreach.delivery_link', registration_id);
  return adminJson(ctx, { registration_id, live_feed: { broker_id, enabled: enabled === 1, list_types: types } });
}

export async function handleOutreachApi(ctx) {
  const url = new URL(ctx.req.url);
  const path = url.pathname.replace(/\/+$/, '');
  const m = ctx.req.method;
  if (path.startsWith('/api/brokers/')) {
    if (m !== 'GET') return json(ctx, { error: 'not found' }, 404);
    const rl = await limited(ctx.env, ctx.req, 'participation');
    if (rl) return json(ctx, { error: 'rate limited' }, 429, retryHeaders(rl.limited));
    if (path === '/api/brokers/participation') return publicParticipation(ctx);
    if (path === '/api/brokers/live-feed') return publicLiveFeed(ctx);
    if (path === '/api/brokers/live-feed/kit.csv') return kitCsvResponse(ctx.env, ctx.origin);
    if (path === '/api/brokers/live-feed/manifest.json') return kitManifestResponse(ctx.env, ctx.origin);
    return json(ctx, { error: 'not found' }, 404);
  }
  if (!path.startsWith('/api/admin/brokers')) return adminJson(ctx, { error: 'not found' }, 404);

  const origin = ctx.req.headers.get('Origin');
  if (STATE_CHANGING.has(m) && !(origin && allowedOrigins(ctx.env).includes(origin))) return adminJson(ctx, { error: 'forbidden' }, 403);
  const gate = await requireAdmin(ctx);
  if (gate.error) return gate.error;
  const rl = m === 'GET' ? await limited(ctx.env, ctx.req, 'registry') : null;
  if (rl) return adminJson(ctx, { error: 'rate limited' }, 429, retryHeaders(rl.limited));

  if (m === 'GET' && path === '/api/admin/brokers') return adminList(ctx);
  if (m === 'POST' && path === '/api/admin/brokers/events') return postEvent(ctx, gate.cur);
  if (m === 'POST' && path === '/api/admin/brokers/import') return postImport(ctx, gate.cur);
  if (m === 'POST' && path === '/api/admin/brokers/evidence') return postEvidence(ctx, gate.cur);
  if (m === 'POST' && path === '/api/admin/brokers/delivery') return postDelivery(ctx, gate.cur);
  const one = path.match(/^\/api\/admin\/brokers\/(\d{4,12})$/);
  if (m === 'GET' && one) return adminOne(ctx, one[1]);
  return adminJson(ctx, { error: 'not found' }, 404);
}

export { METHODOLOGY };
