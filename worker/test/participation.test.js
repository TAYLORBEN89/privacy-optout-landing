import { env } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import worker from '../src/index.js';
import { sha256Hex, randomToken } from '../src/crypto.js';
import { insertUserRow } from './userFixture.js';
import { parseCsv, planImport, deriveParticipation, toPublicBroker, METHODOLOGY, LIVE_FEED_NOTICE } from '../src/participationModel.js';
import { SYNTHETIC_LIST_CSV, SYNTHETIC_LIST_SHA256, SYNTHETIC_MANIFEST_JSON } from '../src/liveFeedKit.js';
import { handleOutreachEmail, FORWARD_TO } from '../src/outreachEmail.js';
import { buildList, saveList } from '../src/hashEngine.js';
import { issueCredential } from '../src/brokerDelivery.js';

const ORIGIN = 'http://localhost:5173';
const BASE = 'https://api.test';
let n = 0;
const ip = () => `203.0.113.${(++n % 200) + 1}`;

const call = (path, { method = 'GET', body, headers = {}, token } = {}) => worker.fetch(new Request(BASE + path, {
  method, body, cf: { country: 'US' },
  headers: { Origin: ORIGIN, 'CF-Connecting-IP': ip(), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
}), env);

async function sessionFor(admin) {
  const id = crypto.randomUUID();
  await insertUserRow(env, { id, email: `acct-${id.slice(0, 8)}@example.test`, pwHash: 'x', totpEnabled: 0 });
  if (admin) await env.DB.prepare('UPDATE users SET is_admin = 1 WHERE id = ?1').bind(id).run();
  const token = randomToken(32);
  const csrf = randomToken(16);
  const t = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO sessions (id_hash, user_id, stage, mfa, csrf, created_at, last_seen_at, expires_at, auth_method, revoked)
     VALUES (?1, ?2, 'session', 1, ?3, ?4, ?4, ?5, 'password', 0)`,
  ).bind(await sha256Hex(token), id, csrf, t, t + 86400).run();
  return { id, cookie: `__Host-sid=${token}`, csrf };
}

const adminHeaders = (s, extra = {}) => ({ Cookie: s.cookie, 'X-CSRF-Token': s.csrf, ...extra });

const TX_HEADER = 'broker_name,registration_id,website,privacy_contact_email,privacy_request_url,mailing_address,phone,source_url,source_date,contact_confidence,email_type,public_ok';
const PRIVATE_EMAIL = 'casey.nguyen@staff.example';
const PUBLIC_EMAIL = 'privacy@acme.example';

function registryCsv() {
  return TX_HEADER + '\r\n'
    + '"Acme Privacy, Inc.",90000201,https://acme.example,' + PUBLIC_EMAIL + ',https://acme.example/privacy,"100 Congress Ave\r\nAustin, TX 78701",5125550100,https://texas-sos.appianportalsgov.com/data-broker-registry,2026-11-04,registry,generic,yes\r\n'
    + 'Hidden Staff LLC,90000202,https://hidden.example,' + PRIVATE_EMAIL + ',https://hidden.example/privacy,1 Main St,5125550199,https://texas-sos.appianportalsgov.com/data-broker-registry,2026-11-04,registry,personal_or_unclear,no\r\n';
}

describe('migration 0015', () => {
  it('creates the registry, the append-only event log, and the admin flag', async () => {
    const tables = (await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('registry_brokers', 'outreach_events')").all()).results.map((r) => r.name);
    expect(tables.sort()).toEqual(['outreach_events', 'registry_brokers']);
    const cols = (await env.DB.prepare('PRAGMA table_info(registry_brokers)').all()).results.map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['registration_id', 'privacy_email', 'public_ok', 'delivery_broker_id']));
    const triggers = (await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'outreach_events'").all()).results.map((r) => r.name);
    expect(triggers).toEqual(expect.arrayContaining(['outreach_events_no_update', 'outreach_events_no_delete', 'outreach_events_no_replace']));
    const admin = (await env.DB.prepare('PRAGMA table_info(users)').all()).results.find((c) => c.name === 'is_admin');
    expect(admin).toBeTruthy();
    // The consumer catalog is untouched.
    expect((await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'brokers'").first()).name).toBe('brokers');
  });
});

describe('CSV parser', () => {
  it('keeps quoted commas and newlines and accepts CRLF', () => {
    const rows = parseCsv(registryCsv());
    expect(rows).toHaveLength(3);
    expect(rows[1][0]).toBe('Acme Privacy, Inc.');
    expect(rows[1][1]).toBe('90000201');
    expect(rows[1][5]).toBe('100 Congress Ave\r\nAustin, TX 78701');
    expect(rows[2][3]).toBe(PRIVATE_EMAIL);
    expect(rows[1]).toHaveLength(rows[0].length);
  });
});

describe('admin auth and import', () => {
  it('requires the admin session, sets noindex, and dry-run does not write', async () => {
    const csv = registryCsv();
    const noSession = await call('/api/admin/brokers', { method: 'POST', body: csv, headers: { 'Content-Type': 'text/csv' } });
    expect(noSession.status).toBe(401);
    expect(noSession.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(noSession.headers.get('Cache-Control')).toBe('no-store');

    const user = await sessionFor(false);
    const forbidden = await call('/api/admin/brokers/import?dry_run=1', {
      method: 'POST', body: csv, headers: { 'Content-Type': 'text/csv', ...adminHeaders(user) },
    });
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');

    const noOrigin = await worker.fetch(new Request(BASE + '/api/admin/brokers/import?dry_run=1', {
      method: 'POST', body: csv, cf: { country: 'US' },
      headers: { 'Content-Type': 'text/csv', Cookie: user.cookie, 'X-CSRF-Token': user.csrf, 'CF-Connecting-IP': ip() },
    }), env);
    expect(noOrigin.status).toBe(403);
    expect(noOrigin.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');

    const admin = await sessionFor(true);
    const missingCsrf = await call('/api/admin/brokers/import?dry_run=1', {
      method: 'POST', body: csv, headers: { 'Content-Type': 'text/csv', Cookie: admin.cookie },
    });
    expect(missingCsrf.status).toBe(403);

    const before = (await env.DB.prepare('SELECT COUNT(*) AS n FROM registry_brokers').first()).n;
    const dry = await call('/api/admin/brokers/import?dry_run=1', {
      method: 'POST', body: csv, headers: { 'Content-Type': 'text/csv', ...adminHeaders(admin) },
    });
    expect(dry.status).toBe(200);
    expect(dry.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(dry.headers.get('Cache-Control')).toBe('no-store');
    const preview = await dry.json();
    expect(preview.dry_run).toBe(true);
    expect(preview.format).toBe('tx_brokers');
    expect(preview.summary).toMatchObject({ rows: 2, insert: 2, update: 0, errors: 0 });
    expect(JSON.stringify(preview)).not.toContain(PRIVATE_EMAIL);
    expect(JSON.stringify(preview)).not.toContain(PUBLIC_EMAIL);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM registry_brokers').first()).n).toBe(before);

    const applied = await call('/api/admin/brokers/import', {
      method: 'POST', body: JSON.stringify({ csv, dry_run: false }),
      headers: { 'Content-Type': 'application/json', ...adminHeaders(admin) },
    });
    expect(applied.status).toBe(200);
    expect((await applied.json()).summary.insert).toBe(2);
    const stored = await env.DB.prepare('SELECT name, privacy_email, request_url, public_ok FROM registry_brokers WHERE registration_id = ?1').bind('90000201').first();
    expect(stored.name).toBe('Acme Privacy, Inc.');
    expect(stored.privacy_email).toBe(PUBLIC_EMAIL);
    expect(stored.request_url).toBe('https://acme.example/privacy');
    expect(stored.public_ok).toBe(1);
    expect((await env.DB.prepare('SELECT public_ok FROM registry_brokers WHERE registration_id = ?1').bind('90000202').first()).public_ok).toBe(0);

    const again = await call('/api/admin/brokers/import?dry_run=true', {
      method: 'POST', body: csv, headers: { 'Content-Type': 'text/csv', ...adminHeaders(admin) },
    });
    expect((await again.json()).summary).toMatchObject({ insert: 0, update: 0, unchanged: 2 });
  });

  it('a non-admin designated by ADMIN_USER_ID is accepted, and another id is not', async () => {
    const user = await sessionFor(false);
    const ok = await worker.fetch(new Request(BASE + '/api/admin/brokers', {
      cf: { country: 'US' },
      headers: { Origin: ORIGIN, Cookie: user.cookie, 'CF-Connecting-IP': ip() },
    }), { ...env, ADMIN_USER_ID: user.id });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    const no = await worker.fetch(new Request(BASE + '/api/admin/brokers', {
      cf: { country: 'US' },
      headers: { Origin: ORIGIN, Cookie: user.cookie, 'CF-Connecting-IP': ip() },
    }), { ...env, ADMIN_USER_ID: '00000000-0000-4000-8000-000000000000' });
    expect(no.status).toBe(403);
  });
});

describe('public participation', () => {
  it('redacts public_ok=no emails and derives every public status, including a correction', async () => {
    const admin = await sessionFor(true);
    const header = { 'Content-Type': 'application/json', ...adminHeaders(admin) };
    const add = (registration_id, name, email, ok) => call('/api/admin/brokers/import', {
      method: 'POST', headers: header,
      body: JSON.stringify({ csv: `${TX_HEADER}\n${name},${registration_id},https://co.example,${email},https://co.example/privacy,1 Main,555,https://texas-sos.appianportalsgov.com/data-broker-registry,2026-11-04,registry,${ok === 'yes' ? 'generic' : 'personal_or_unclear'},${ok}\n` }),
    });
    for (const [id, email, ok] of [
      ['90000301', 'privacy@joined.example', 'yes'],
      ['90000302', 'privacy@declined.example', 'yes'],
      ['90000303', 'privacy@waiting.example', 'yes'],
      ['90000304', 'privacy@bounced.example', 'yes'],
      ['90000305', 'pat.private@waitingstaff.example', 'no'],
      ['90000306', PRIVATE_EMAIL, 'no'],
    ]) expect((await add(id, `Co ${id}`, email, ok)).status).toBe(200);

    const ev = (body) => call('/api/admin/brokers/events', { method: 'POST', headers: header, body: JSON.stringify(body) });
    expect((await ev({ registration_id: '90000301', type: 'sent', occurred_at: '2026-11-01T00:00:00Z' })).status).toBe(201);
    expect((await ev({ registration_id: '90000301', type: 'reply', occurred_at: '2026-11-20T00:00:00Z', note: 'joined' })).status).toBe(201);
    expect((await ev({ registration_id: '90000302', type: 'sent', occurred_at: '2026-11-01T00:00:00Z' })).status).toBe(201);
    expect((await ev({ registration_id: '90000302', type: 'reply', occurred_at: '2026-11-21T00:00:00Z', note: 'declined' })).status).toBe(201);
    expect((await ev({ registration_id: '90000303', type: 'sent', occurred_at: '2026-11-02T00:00:00Z' })).status).toBe(201);
    expect((await ev({ registration_id: '90000303', type: 'followup_1', occurred_at: '2026-11-09T00:00:00Z' })).status).toBe(201);
    expect((await ev({ registration_id: '90000304', type: 'sent', occurred_at: '2026-11-03T00:00:00Z' })).status).toBe(201);
    expect((await ev({ registration_id: '90000304', type: 'bounce', occurred_at: '2026-11-04T00:00:00Z' })).status).toBe(201);
    expect((await ev({ registration_id: '90000305', type: 'delivered', occurred_at: '2026-11-05T00:00:00Z' })).status).toBe(201);

    const badNote = await ev({ registration_id: '90000301', type: 'correction', occurred_at: '2026-12-01T00:00:00Z', note: 'free text note' });
    expect(badNote.status).toBe(400);

    const pub = await call('/api/brokers/participation');
    expect(pub.status).toBe(200);
    expect(pub.headers.get('Cache-Control')).toBe('public, max-age=300, stale-while-revalidate=3600');
    expect(pub.headers.get('X-Robots-Tag')).toBeNull();
    const text = await pub.text();
    const body = JSON.parse(text);
    expect(body.schema_version).toBe(1);
    expect(body.methodology).toBe(METHODOLOGY);
    expect(text).not.toContain(PRIVATE_EMAIL);
    expect(text).not.toContain('pat.private@waitingstaff.example');
    expect(text).not.toContain('outreach/');
    expect(text.toLowerCase()).not.toContain('non-compliant');
    expect(text.toLowerCase()).not.toMatch(/we send|we delete/);
    const byId = Object.fromEntries(body.brokers.map((b) => [b.registration_id, b]));
    expect(byId['90000301'].status).toBe('Joined');
    expect(byId['90000301'].public_privacy_email).toBe('privacy@joined.example');
    expect(byId['90000301'].responded_at).toBe('2026-11-20T00:00:00.000Z');
    expect(byId['90000302'].status).toBe('Declined');
    expect(byId['90000302'].responded_at).toBe('2026-11-21T00:00:00.000Z');
    expect(byId['90000303'].status).toBe('No response yet');
    expect(byId['90000303'].first_contacted_at).toBe('2026-11-02T00:00:00.000Z');
    expect(byId['90000303'].last_followup_at).toBe('2026-11-09T00:00:00.000Z');
    expect(byId['90000304'].status).toBe('Undeliverable/Bounced');
    expect(byId['90000305'].status).toBe('No response yet');
    expect(byId['90000305'].public_privacy_email).toBeUndefined();
    expect(byId['90000306'].status).toBe('Not yet contacted');
    expect(byId['90000306'].public_privacy_email).toBeUndefined();
    expect(text).toContain('privacy@joined.example');
    const c = body.counts;
    expect(c.joined + c.declined + c.no_response + c.bounced + c.not_contacted).toBe(c.registered);
    expect(c.delivered).toBeGreaterThanOrEqual(1);
    expect(Object.keys(byId['90000301']).sort()).toEqual([
      'first_contacted_at', 'last_followup_at', 'name', 'public_privacy_email', 'registration_id',
      'registry_date', 'registry_source', 'request_url', 'responded_at', 'status',
    ]);

    const fix = await ev({ registration_id: '90000301', type: 'correction', occurred_at: '2026-12-02T00:00:00Z', note: 'declined' });
    expect(fix.status).toBe(201);
    expect((await fix.json()).status).toBe('Declined');
    const after = await (await call('/api/brokers/participation')).json();
    expect(after.brokers.find((b) => b.registration_id === '90000301').status).toBe('Declined');
    const ids = (await env.DB.prepare('SELECT id FROM outreach_events WHERE registration_id = ?1').bind('90000301').all()).results.map((r) => r.id);
    expect(ids.length).toBeGreaterThan(1);
    await expect(env.DB.prepare('UPDATE outreach_events SET note = ?1 WHERE id = ?2').bind('joined', ids[0]).run()).rejects.toThrow(/append-only/);
    await expect(env.DB.prepare('DELETE FROM outreach_events WHERE id = ?1').bind(ids[0]).run()).rejects.toThrow(/append-only/);
    await expect(env.DB.prepare(
      'INSERT OR REPLACE INTO outreach_events (id, registration_id, type, occurred_at, actor) VALUES (?1, ?2, ?3, ?4, ?5)',
    ).bind(ids[0], '90000301', 'sent', 1700000000, 'admin').run()).rejects.toThrow(/append-only/);

    const detail = await call('/api/admin/brokers/90000305', { headers: { Cookie: admin.cookie } });
    expect(detail.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    const adminBody = await detail.json();
    expect(adminBody.broker.privacy_email).toBe('pat.private@waitingstaff.example');
    expect(adminBody.broker.public_ok).toBe(false);
    expect(JSON.stringify(adminBody)).not.toContain('evidence_r2_key":"outreach/');
  });
});

describe('tracker and mail-log imports', () => {
  it('maps outreach dates to events and refuses an ambiguous name', async () => {
    const admin = await sessionFor(true);
    const h = { 'Content-Type': 'text/csv', ...adminHeaders(admin) };
    const seeded = registryCsv()
      + 'Twin Co,90000401,https://twin.example,privacy@twin.example,https://twin.example/p,1 Main,555,https://texas-sos.appianportalsgov.com/data-broker-registry,2026-11-04,registry,generic,yes\n'
      + 'Twin Co,90000402,https://twin.example,privacy@twin2.example,https://twin.example/p,1 Main,555,https://texas-sos.appianportalsgov.com/data-broker-registry,2026-11-04,registry,generic,yes\n';
    expect((await call('/api/admin/brokers/import', { method: 'POST', headers: { 'Content-Type': 'application/json', ...adminHeaders(admin) }, body: JSON.stringify({ csv: seeded }) })).status).toBe(200);
    const tracker = 'broker_name,email_used,first_contact_date,followup_1_date,followup_2_date,response_date,response_summary,status,evidence_link,notes\r\n'
      + '"Acme Privacy, Inc.",leak-tracker@staff.example,2026-11-02,2026-11-09,,2026-11-20,joined,joined,,SENTINEL-NOTE-DO-NOT-STORE\r\n'
      + 'Twin Co,,,,,,,not_contacted,,\r\n';
    const dry = await call('/api/admin/brokers/import?dry_run=1', { method: 'POST', body: tracker, headers: h });
    const preview = await dry.json();
    expect(preview.format).toBe('outreach_tracker');
    expect(preview.dry_run).toBe(true);
    expect(preview.errors.some((e) => e.code === 'ambiguous_name')).toBe(true);
    expect(JSON.stringify(preview)).not.toContain('leak-tracker@staff.example');
    expect(JSON.stringify(preview)).not.toContain('SENTINEL-NOTE-DO-NOT-STORE');
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM outreach_events WHERE registration_id = '90000201'").first()).n).toBe(0);

    const applied = await call('/api/admin/brokers/import', { method: 'POST', body: tracker, headers: h });
    expect((await applied.json()).summary.events_insert).toBeGreaterThan(0);
    const pub = await (await call('/api/brokers/participation')).text();
    expect(pub).not.toContain('leak-tracker@staff.example');
    expect(pub).not.toContain('SENTINEL-NOTE-DO-NOT-STORE');
    const acme = JSON.parse(pub).brokers.find((b) => b.registration_id === '90000201');
    expect(acme.status).toBe('Joined');
    expect(acme.first_contacted_at).toBe('2026-11-02T00:00:00.000Z');
    expect(acme.last_followup_at).toBe('2026-11-09T00:00:00.000Z');
    expect(acme.responded_at).toBe('2026-11-20T00:00:00.000Z');

    const mail = 'registration_id,type,occurred_at,message_sha256,note\n90000201,delivered,2026-12-01T00:00:00Z,,\n90000201,correction,2026-12-02T00:00:00Z,,no_response\n';
    const mailRes = await call('/api/admin/brokers/import', { method: 'POST', body: mail, headers: h });
    const mailBody = await mailRes.json();
    expect(mailBody.format).toBe('mail_log');
    expect(mailBody.summary.errors).toBe(0);
    const later = await (await call('/api/brokers/participation')).json();
    expect(later.brokers.find((b) => b.registration_id === '90000201').status).toBe('No response yet');
  });
});

describe('evidence and email routing', () => {
  it('stores a raw message privately and the public response has neither the key nor the body', async () => {
    const admin = await sessionFor(true);
    expect((await call('/api/admin/brokers/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...adminHeaders(admin) },
      body: JSON.stringify({ csv: registryCsv() }),
    })).status).toBe(200);
    const eml = 'From: privacy@acme.example\r\nSubject: Re: participation\r\n\r\nSynthetic evidence fixture.\r\n';
    const res = await call('/api/admin/brokers/evidence?registration_id=90000201&type=reply', {
      method: 'POST', body: eml,
      headers: { 'Content-Type': 'message/rfc822', ...adminHeaders(admin) },
    });
    expect(res.status).toBe(201);
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    const saved = await res.json();
    expect(saved.message_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.evidence_r2_key).toBeUndefined();
    const detail = await (await call('/api/admin/brokers/90000201', { headers: { Cookie: admin.cookie } })).json();
    const ev = detail.events.find((e) => e.message_sha256 === saved.message_sha256);
    expect(ev.evidence_r2_key).toMatch(/^outreach\/90000201\/\d+-[0-9a-f]{64}\.eml$/);
    const obj = await env.OUTREACH_EVIDENCE.get(ev.evidence_r2_key);
    expect(new TextDecoder().decode(await obj.arrayBuffer())).toBe(eml);
    const pub = await (await call('/api/brokers/participation')).text();
    expect(pub).not.toContain(ev.evidence_r2_key);
    expect(pub).not.toContain('Synthetic evidence fixture');
    expect(pub).not.toContain(saved.message_sha256);
  });

  it('captures a reply, a bounce, and ignores a bad recipient without throwing', async () => {
    await env.DB.prepare(
      `INSERT INTO registry_brokers (registration_id, name, privacy_email, request_url, registry_source, registry_date, public_ok, updated_at)
       VALUES ('90000202', 'Hidden Staff LLC', ?1, 'https://hidden.example/privacy', ?2, '2026-11-04', 0, 1767225600),
              ('90000303', 'Co 90000303', 'privacy@waiting.example', 'https://co.example/privacy', ?2, '2026-11-04', 1, 1767225600)`,
    ).bind(PRIVATE_EMAIL, 'https://texas-sos.appianportalsgov.com/data-broker-registry').run();
    const raw = (text) => new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); } });
    const msg = (to, extra = {}) => ({
      to, from: extra.from || 'privacy@acme.example',
      headers: new Headers(extra.headers || { subject: 'Re: participation' }),
      raw: raw(extra.body || 'Synthetic inbound fixture.\r\n'),
      rejected: null, forwarded: null,
      setReject(reason) { this.rejected = reason; },
      async forward(addr) { this.forwarded = addr; },
    });

    const reply = msg('Broker-90000202@outreach.droptexas.com');
    const out = await handleOutreachEmail(reply, env);
    expect(out).toMatchObject({ ok: true, type: 'reply' });
    expect(reply.forwarded).toBe(FORWARD_TO);
    expect(reply.rejected).toBeNull();
    const row = await env.DB.prepare("SELECT type, note, evidence_r2_key FROM outreach_events WHERE registration_id = '90000202' ORDER BY id DESC LIMIT 1").first();
    expect(row.type).toBe('reply');
    expect(row.note).toBe('inbound');
    expect(row.evidence_r2_key).toMatch(/^outreach\/90000202\//);
    const pub = await (await call('/api/brokers/participation')).text();
    expect(pub).not.toContain(row.evidence_r2_key);
    const inbound = JSON.parse(pub).brokers.find((b) => b.registration_id === '90000202');
    expect(inbound.status).toBe('No response yet');
    expect(inbound.responded_at).toBeNull();

    const again = msg('broker-90000202@outreach.droptexas.com', { body: 'Synthetic inbound fixture.\r\n' });
    expect((await handleOutreachEmail(again, env)).duplicate).toBe(true);
    expect(again.forwarded).toBe(FORWARD_TO);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM outreach_events WHERE registration_id = '90000202' AND type = 'reply'").first()).n).toBe(1);

    const bounce = msg('broker-90000303@outreach.droptexas.com', {
      from: 'mailer-daemon@example.test', headers: { subject: 'Undeliverable: participation' }, body: 'bounce fixture\r\n',
    });
    expect((await handleOutreachEmail(bounce, env)).type).toBe('bounce');
    expect(bounce.forwarded).toBe(FORWARD_TO);

    const unknown = msg('broker-99999999@outreach.droptexas.com');
    expect((await handleOutreachEmail(unknown, env)).code).toBe('rejected');
    expect(unknown.rejected).toBe('unknown recipient');
    expect(unknown.forwarded).toBeNull();
    const bad = msg('not-a-broker@outreach.droptexas.com');
    expect((await worker.email(bad, env, {})), 'worker.email must not throw').toBeUndefined();
    expect(bad.rejected).toBe('unknown recipient');
    const apex = msg('broker-90000201@droptexas.com');
    expect((await handleOutreachEmail(apex, env)).code).toBe('rejected');
    expect(apex.forwarded).toBeNull();
  });
});

describe('live feed', () => {
  it('links a joined broker to the HTTPS pull feed and serves the synthetic kit', async () => {
    const admin = await sessionFor(true);
    const h = { 'Content-Type': 'application/json', ...adminHeaders(admin) };
    const csv = `${TX_HEADER}\nFeed Co,90000901,https://feed.example,privacy@feed.example,https://feed.example/privacy,1 Main,555,https://texas-sos.appianportalsgov.com/data-broker-registry,2026-11-04,registry,generic,yes\n`;
    expect((await call('/api/admin/brokers/import', { method: 'POST', headers: h, body: JSON.stringify({ csv }) })).status).toBe(200);
    const link = await call('/api/admin/brokers/delivery', {
      method: 'POST', headers: h,
      body: JSON.stringify({ registration_id: '90000901', broker_id: 'feed-co', list_types: 'email' }),
    });
    expect(link.status).toBe(200);
    expect((await link.json()).live_feed).toMatchObject({ broker_id: 'feed-co', enabled: true });
    const cred = await issueCredential(env, 'feed-co');
    const built = await buildList({
      brokerId: 'feed-co', listType: 'email', version: 1, createdAt: 1767225600,
      records: [{ request_ref: 'feed-r1', email: 'alex.rivera+tx@example.test' }], idGen: () => 'KITFEED01',
    });
    await saveList(env, built);
    const unauth = await call('/broker/v1/feed');
    expect(unauth.status).toBe(401);
    const feed = await call('/broker/v1/feed', { token: cred.token });
    expect(feed.headers.get('Cache-Control')).toBe('no-store');
    const body = await feed.json();
    expect(body.feed).toBe('live');
    expect(body.delivery).toBe('https-pull');
    expect(body.cadence).toBe('monthly');
    expect(body.lists.map((l) => l.list_id)).toEqual(['feed-co-email-v1']);
    expect(body.lists[0].sha256).toBe(built.manifest.sha256);
    const lists = await (await call('/broker/v1/lists', { token: cred.token })).json();
    expect(lists.lists.map((l) => l.list_id)).toEqual(['feed-co-email-v1']);

    const info = await call('/api/brokers/live-feed');
    expect(info.headers.get('Cache-Control')).toBe('public, max-age=300, stale-while-revalidate=3600');
    const infoBody = await info.json();
    expect(infoBody.notice).toBe(LIVE_FEED_NOTICE);
    expect(infoBody.endpoints.feed).toBe('GET /broker/v1/feed');
    expect(infoBody.kit.csv).toBe('/api/brokers/live-feed/kit.csv');
    const kit = await call('/api/brokers/live-feed/kit.csv');
    expect(kit.headers.get('X-Content-SHA256')).toBe(SYNTHETIC_LIST_SHA256);
    expect(await kit.text()).toBe(SYNTHETIC_LIST_CSV);
    const man = await call('/api/brokers/live-feed/manifest.json');
    expect(await man.text()).toBe(SYNTHETIC_MANIFEST_JSON);
    expect(JSON.parse(SYNTHETIC_MANIFEST_JSON).sha256).toBe(SYNTHETIC_LIST_SHA256);
  });
});

describe('public request_url', () => {
  const derived = { status: 'Not yet contacted', status_key: 'not_contacted', first_contacted_at: null, last_followup_at: null, responded_at: null, delivered: false };
  const row = (request_url, public_ok = 0) => ({
    name: 'Hidden Staff LLC', registration_id: '90000307', registry_source: 'Texas SOS data broker registry',
    registry_date: '2026-11-04', public_ok, privacy_email: 'casey.nguyen@staff.example', request_url,
  });

  it('omits an email request value on a public_ok=no row, and any non-http or userinfo URL', async () => {
    const hidden = toPublicBroker(row('casey.nguyen@staff.example'), derived);
    expect(hidden.request_url).toBeUndefined();
    expect(hidden.public_privacy_email).toBeUndefined();
    expect(JSON.stringify(hidden)).not.toContain('casey.nguyen@staff.example');
    expect(JSON.stringify(hidden)).not.toContain('@');
    for (const bad of [
      'mailto:privacy@acme.example',
      'javascript:alert(1)',
      'example.com/privacy',
      'http://user:pass@example.com/privacy',
      'https://user@example.com/privacy',
      'https://example.com/path?e=a@b.com',
    ]) {
      expect(toPublicBroker(row(bad, 1), derived).request_url, bad).toBeUndefined();
    }
    expect(toPublicBroker(row('https://hidden.example/privacy', 0), derived).request_url).toBe('https://hidden.example/privacy');
    expect(toPublicBroker(row('http://hidden.example/privacy', 1), derived).request_url).toBe('http://hidden.example/privacy');

    await env.DB.prepare(
      `INSERT INTO registry_brokers (registration_id, name, privacy_email, request_url, registry_source, registry_date, public_ok, updated_at)
       VALUES ('90000307', 'Hidden Staff LLC', 'casey.nguyen@staff.example', 'casey.nguyen@staff.example', 'Texas SOS data broker registry', '2026-11-04', 0, 1767225600)`,
    ).run();
    const text = await (await call('/api/brokers/participation')).text();
    expect(text).not.toContain('casey.nguyen@staff.example');
    expect(text).not.toContain('mailto:');
    const listed = JSON.parse(text).brokers.find((b) => b.registration_id === '90000307');
    expect(listed.request_url).toBeUndefined();
    expect(listed.public_privacy_email).toBeUndefined();
  });
});

describe('status derivation', () => {
  it('lets a later contact clear a bounce and a later correction restore a label', () => {
    const sent = { id: 1, type: 'sent', occurred_at: 100 };
    const bounce = { id: 2, type: 'bounce', occurred_at: 200 };
    const delivered = { id: 3, type: 'delivered', occurred_at: 300 };
    expect(deriveParticipation([]).status).toBe('Not yet contacted');
    expect(deriveParticipation([sent]).status).toBe('No response yet');
    expect(deriveParticipation([sent, bounce]).status).toBe('Undeliverable/Bounced');
    expect(deriveParticipation([sent, bounce, delivered]).status).toBe('No response yet');
    expect(deriveParticipation([sent, bounce, delivered]).delivered).toBe(true);
    const joined = { id: 4, type: 'reply', occurred_at: 400, note: 'joined' };
    const fix = { id: 5, type: 'correction', occurred_at: 500, note: 'declined' };
    expect(deriveParticipation([sent, joined]).status).toBe('Joined');
    expect(deriveParticipation([sent, joined, bounce]).status).toBe('Joined');
    expect(deriveParticipation([sent, joined, fix]).status).toBe('Declined');
    const withdrawn = deriveParticipation([sent, joined, fix, { id: 6, type: 'correction', occurred_at: 600, note: 'not_contacted' }]);
    expect(withdrawn.status).toBe('Not yet contacted');
    expect(withdrawn.responded_at).toBeNull();
  });

  it('keeps the prior status when outreach mail is stopped', () => {
    const sent = { id: 1, type: 'sent', occurred_at: 100 };
    const stop = { id: 2, type: 'opt_out', occurred_at: 200 };
    const waiting = deriveParticipation([sent, stop]);
    expect(waiting.status).toBe('No response yet');
    expect(waiting.responded_at).toBeNull();
    const joined = { id: 2, type: 'reply', occurred_at: 150, note: 'joined' };
    expect(deriveParticipation([sent, joined, { id: 3, type: 'opt_out', occurred_at: 250 }]).status).toBe('Joined');
    expect(deriveParticipation([stop]).status).toBe('Not yet contacted');
  });

  it('sets responded_at only for a Joined or Declined decision', () => {
    const sent = { id: 1, type: 'sent', occurred_at: 100 };
    const inbound = deriveParticipation([sent, { id: 2, type: 'reply', occurred_at: 200, note: 'inbound' }]);
    expect(inbound.status).toBe('No response yet');
    expect(inbound.responded_at).toBeNull();
    const undecided = deriveParticipation([sent, { id: 2, type: 'reply', occurred_at: 200, note: null }]);
    expect(undecided.status).toBe('No response yet');
    expect(undecided.responded_at).toBeNull();
    const joined = deriveParticipation([sent, { id: 2, type: 'reply', occurred_at: 300, note: 'joined' }]);
    expect(joined.status).toBe('Joined');
    expect(joined.responded_at).toBe(300);
    const declined = deriveParticipation([sent, { id: 2, type: 'status_change', occurred_at: 400, note: 'declined' }]);
    expect(declined.status).toBe('Declined');
    expect(declined.responded_at).toBe(400);
  });

  it('plans a registry file without dropping a quoted field', () => {
    const plan = planImport(registryCsv(), { brokers: [], events: [] }, 1767225600);
    expect(plan.summary).toMatchObject({ rows: 2, insert: 2, errors: 0 });
    expect(plan.writes.brokers.find((b) => b.registration_id === '90000202').public_ok).toBe(0);
    expect(plan.writes.brokers.find((b) => b.registration_id === '90000201').name).toBe('Acme Privacy, Inc.');
  });
});
