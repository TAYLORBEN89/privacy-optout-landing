import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { SYNTHETIC_LIST_CSV, SYNTHETIC_LIST_SHA256, SYNTHETIC_MANIFEST_JSON } from '../worker/src/liveFeedKit.js';

const root = new URL('../', import.meta.url);

test('downloadable synthetic kit matches the bytes the Worker serves', () => {
  const csv = readFileSync(new URL('docs/broker-live-feed/synthetic-deletion-list.csv', root), 'utf8');
  const manifest = readFileSync(new URL('docs/broker-live-feed/manifest.json', root), 'utf8');
  assert.equal(csv, SYNTHETIC_LIST_CSV);
  assert.equal(manifest, SYNTHETIC_MANIFEST_JSON);
  assert.equal(createHash('sha256').update(csv).digest('hex'), SYNTHETIC_LIST_SHA256);
  assert.equal(JSON.parse(manifest).sha256, SYNTHETIC_LIST_SHA256);
  const banned = `${csv}\n${manifest}`.toLowerCase();
  assert.equal(banned.includes('non-compliant'), false);
  assert.equal(/we send|we delete/.test(banned), false);
});
