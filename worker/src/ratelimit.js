// Fixed-window rate limiting backed by D1 (strongly consistent: every read and write goes to the primary).
// The previous KV limiter was eventually consistent and could miss repeated failures (pen test 2026-11-01, #1).
// Row key: sha256(`${scope}|${id}`) — ids (IP + account) are hashed, never stored raw. Old windows are
// removed by the daily cron (purge -> purgeRateLimits).
import { sha256Hex } from './crypto.js';

export const LIMITS = {
  login: { max: 5, windowSec: 900 },    // 5 failures / 15 min per IP+account (password, TOTP/backup code, step-up, bootstrap); backup-code regen counts every call
  optout: { max: 30, windowSec: 3600 }, // 30 writes / hour per user
  // Texas broker request edits (PUT /tx-requests/:id) have their own bucket: a full pass over the 445-broker registry
  // is ~445 status changes plus some notes. Owner decision 2026-11-02: 60/hour per account (was 1000). Each broker's
  // edits are debounced (800 ms) into one PUT, so a full 445-broker pass is >= 445 PUTs: ~7.4 hours at 60/hour.
  // Nothing is lost on 429: the client keeps edits pending and retries after Retry-After (src/txSaver.js).
  tx: { max: 60, windowSec: 3600 },
  oauth_start: { max: 30, windowSec: 600 }, // OAuth flow starts / 10 min per IP
  oauth_cb: { max: 30, windowSec: 600 },    // OAuth callbacks / 10 min per IP
  handoff: { max: 30, windowSec: 600 },     // handoff code redemptions / 10 min per IP
  broker: { max: 120, windowSec: 600 },     // broker delivery API + its admin routes: 120 requests / 10 min per IP
  participation: { max: 120, windowSec: 600 }, // public participation + live-feed kit reads
  registry: { max: 120, windowSec: 600 },      // admin registry import, events, evidence
};

const nowSec = () => Math.floor(Date.now() / 1000);
const win = (scope, at) => {
  const w = LIMITS[scope].windowSec;
  const start = Math.floor(at / w) * w;
  return { start, end: start + w };
};
const key = (scope, id) => sha256Hex(`${scope}|${id}`);

// Returns 0 when allowed, otherwise the seconds until the window resets (use as Retry-After).
export async function isLimited(env, scope, id, at = nowSec()) {
  const { start, end } = win(scope, at);
  const row = await env.DB.prepare('SELECT count FROM rate_limits WHERE key = ?1 AND window_start = ?2')
    .bind(await key(scope, id), start).first();
  return row && row.count >= LIMITS[scope].max ? Math.max(1, end - at) : 0;
}

// Atomically increments the counter for the current window and returns the new count.
export async function hit(env, scope, id, at = nowSec()) {
  const { start, end } = win(scope, at);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count, expires_at) VALUES (?1, ?2, 1, ?3)
     ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1 RETURNING count`,
  ).bind(await key(scope, id), start, end).first();
  return row.count;
}

// Reserve-then-verify (race-safe): every attempt is counted FIRST with the atomic UPSERT, and the decision uses the
// count that statement returned, so N parallel requests can never all see "under the limit". If the returned count
// exceeds the limit the caller returns 429 without verifying anything. At most `max` attempts per window can reach a
// verifier. Credential scopes call refund() after a SUCCESSFUL verification, so only failures stay counted and a
// legitimate user is not locked out by their own successful logins (a refund only returns that request's own slot).
export async function reserve(env, scope, id, at = nowSec()) {
  const { start, end } = win(scope, at);
  const k = await key(scope, id);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count, expires_at) VALUES (?1, ?2, 1, ?3)
     ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1 RETURNING count`,
  ).bind(k, start, end).first();
  return { limited: row.count > LIMITS[scope].max ? Math.max(1, end - at) : 0, key: k, start };
}

export async function refund(env, r) {
  await env.DB.prepare('UPDATE rate_limits SET count = MAX(count - 1, 0) WHERE key = ?1 AND window_start = ?2').bind(r.key, r.start).run();
}

export const purgeRateLimitsStmt = (env, at) => env.DB.prepare('DELETE FROM rate_limits WHERE expires_at < ?1').bind(at);

// Retry-After header for 429 responses (bodies stay the per-scope uniform messages).
export const retryHeaders = (secs, extra = {}) => ({ 'Retry-After': String(secs), ...extra });

// Signed landing-proxy call (X-Internal-Auth verified): the client IP is ONLY the signed ip field; request.cf and every
// other edge header are ignored. Unsigned direct traffic: CF-Connecting-IP, which Cloudflare's edge sets (request.cf
// present). A service-binding call without valid auth has no edge IP, so all such calls share one bucket.
const signedIp = new WeakMap();
export const trustSignedIp = (req, ip) => { signedIp.set(req, ip); };
export const clientIp = (req) => {
  if (signedIp.has(req)) return signedIp.get(req) || 'unknown';
  if (req.cf) return req.headers.get('CF-Connecting-IP') || 'unknown';
  return 'service-binding';
};
