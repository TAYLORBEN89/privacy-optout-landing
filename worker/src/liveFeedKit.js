// Synthetic deletion-list kit. Fictional values only. The same bytes are copied to
// docs/broker-live-feed/ for download, and served at GET /api/brokers/live-feed/kit.csv
// and GET /api/brokers/live-feed/manifest.json.
// Email hashes: SHA-256 over the standardized address, UTF-8, standard Base64.
//   jane.doe+tx@example.com          -> 7unXmzUnRdnshdyh+VVjfB/qr7kWSxUmH/beD4FXAJA=
//   alex.rivera+tx@example.test      -> 87sSaD9xhwsu1e2fOsSuPpdMEvjXxgaffQs81pBUT+s=

export const SYNTHETIC_LIST_CSV =
  'Id,Hash\n' +
  'KIT-EMAIL-001,7unXmzUnRdnshdyh+VVjfB/qr7kWSxUmH/beD4FXAJA=\n' +
  'KIT-EMAIL-002,87sSaD9xhwsu1e2fOsSuPpdMEvjXxgaffQs81pBUT+s=\n';

export const SYNTHETIC_LIST_SHA256 = 'eca97393d3deabd5a29b94908433ac0902cd5d24606d37ae7d44b6bb1f033064';

export const SYNTHETIC_MANIFEST = {
  synthetic: true,
  list_id: 'synthetic-example-email-v1',
  broker_id: 'synthetic-example',
  list_type: 'email',
  version: 1,
  created_at: 1767225600,
  response_due: 1771113600,
  row_count: 2,
  file_name: 'droptx_synthetic-example-email-v1_20260101.csv',
  sha256: SYNTHETIC_LIST_SHA256,
  hash: 'SHA-256/UTF-8/Base64',
  status_codes: { 2: 'exempt', 3: 'deleted', 4: 'opted_out', 5: 'not_found' },
  examples: [
    {
      id: 'KIT-EMAIL-001',
      field: 'email',
      raw: ' Jane.Doe+TX@Example.COM ',
      standardized: 'jane.doe+tx@example.com',
      sha256_base64: '7unXmzUnRdnshdyh+VVjfB/qr7kWSxUmH/beD4FXAJA=',
    },
    {
      id: 'KIT-EMAIL-002',
      field: 'email',
      raw: 'alex.rivera+tx@example.test',
      standardized: 'alex.rivera+tx@example.test',
      sha256_base64: '87sSaD9xhwsu1e2fOsSuPpdMEvjXxgaffQs81pBUT+s=',
    },
  ],
  note: 'Fictional values only. This is a practice deletion list, not a live list of consumers.',
};

export const SYNTHETIC_MANIFEST_JSON = JSON.stringify(SYNTHETIC_MANIFEST, null, 2) + '\n';
