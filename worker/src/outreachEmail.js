// Inbound Email Routing for broker-<registration_id>@outreach.droptexas.com.
// Stores the raw message in private R2, appends a reply or bounce event, and forwards a copy
// to the program mailbox. This file is not a third-party mail API. Apex mail is not handled here.
// The handler never throws: a bad recipient is rejected and nothing is written.
import { log, logError } from './log.js';
import { readRawBytes, sha256HexBytes, storeOutreachEvidence } from './evidence.js';
import { appendOutreachEvent } from './participation.js';

export const OUTREACH_DOMAIN = 'outreach.droptexas.com';
export const FORWARD_TO = 'info@droptexas.com';
const MAX_BYTES = 5 * 1024 * 1024;

export function registrationFromRecipient(to) {
  const raw = String(to || '').trim().toLowerCase();
  const m = raw.match(/<?([a-z0-9._+-]+)@([a-z0-9.-]+)>?$/);
  if (!m || m[2] !== OUTREACH_DOMAIN) return null;
  const id = m[1].match(/^broker-(\d{4,12})$/);
  return id ? id[1] : null;
}

export function inboundEventType(message) {
  const from = String(message?.from || '').toLowerCase();
  const subject = String(message?.headers?.get?.('subject') || '').toLowerCase();
  const ct = String(message?.headers?.get?.('content-type') || '').toLowerCase();
  if (from.includes('mailer-daemon') || from.includes('postmaster@')) return 'bounce';
  if (ct.includes('multipart/report') || ct.includes('delivery-status')) return 'bounce';
  if (/undeliverable|delivery status notification|mail delivery failed|failure notice/.test(subject)) return 'bounce';
  return 'reply';
}

function reject(message) {
  try { if (message && typeof message.setReject === 'function') message.setReject('unknown recipient'); } catch { /* ignore */ }
}

export async function handleOutreachEmail(message, env) {
  try {
    const id = registrationFromRecipient(message?.to);
    if (!id) { reject(message); log('outreach_email', { kind: 'rejected' }); return { ok: false, code: 'rejected' }; }
    const broker = await env.DB.prepare('SELECT registration_id FROM registry_brokers WHERE registration_id = ?1').bind(id).first();
    if (!broker) { reject(message); log('outreach_email', { kind: 'rejected' }); return { ok: false, code: 'rejected' }; }
    const bytes = await readRawBytes(message.raw, MAX_BYTES);
    if (!bytes || !bytes.byteLength) { reject(message); log('outreach_email', { kind: 'rejected' }); return { ok: false, code: 'rejected' }; }
    const type = inboundEventType(message);
    const at = Math.floor(Date.now() / 1000);
    const sha = await sha256HexBytes(bytes);
    const dup = await env.DB.prepare(
      'SELECT id FROM outreach_events WHERE registration_id = ?1 AND message_sha256 = ?2 LIMIT 1',
    ).bind(id, sha).first();
    if (!dup) {
      const stored = await storeOutreachEvidence(env, { registrationId: id, bytes, at, sha256: sha });
      await appendOutreachEvent(env, {
        registration_id: id, type, occurred_at: at, message_sha256: sha,
        evidence_r2_key: stored.key, actor: 'email-routing', note: type === 'reply' ? 'inbound' : null,
      });
    }
    try {
      if (typeof message.forward === 'function') await message.forward(FORWARD_TO);
    } catch (e) {
      logError('outreach_email', e, { kind: 'forward' });
    }
    log('outreach_email', { kind: dup ? 'duplicate' : type });
    return { ok: true, type: dup ? 'duplicate' : type, duplicate: !!dup };
  } catch (e) {
    logError('outreach_email', e, { kind: 'email' });
    reject(message);
    return { ok: false, code: 'rejected' };
  }
}
