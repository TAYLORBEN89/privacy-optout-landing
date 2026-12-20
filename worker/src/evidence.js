// Private R2 evidence for outreach replies. Keys are registration_id + time + SHA-256.
// Callers must not put the key or the bytes on a public response.

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256HexBytes(bytes) {
  return hex(await crypto.subtle.digest('SHA-256', bytes));
}

export class EvidenceError extends Error {
  constructor(code) { super(code); this.name = 'EvidenceError'; this.code = code; }
}

/** Read a stream up to `max` bytes. Returns null when the cap is exceeded. */
export async function readRawBytes(stream, max) {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader ? stream.getReader() : null;
  if (!reader) return null;
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const all = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.byteLength; }
  return all;
}

/**
 * Store one raw message. `registrationId` must already be digits.
 * Returns { sha256, key }. The key is for D1 only.
 */
export async function storeOutreachEvidence(env, { registrationId, bytes, at, sha256 }) {
  if (!env.OUTREACH_EVIDENCE) throw new EvidenceError('evidence_unavailable');
  if (!/^\d{4,12}$/.test(registrationId || '')) throw new EvidenceError('bad_registration_id');
  const sha = sha256 || await sha256HexBytes(bytes);
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new EvidenceError('bad_hash');
  const key = `outreach/${registrationId}/${at}-${sha}.eml`;
  await env.OUTREACH_EVIDENCE.put(key, bytes, { httpMetadata: { contentType: 'message/rfc822' } });
  return { sha256: sha, key };
}

export const textBytes = (s) => enc.encode(s);
