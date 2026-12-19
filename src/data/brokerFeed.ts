/** Shared copy for /brokers and /for-brokers. Shapes match docs/broker-live-feed. */

export const POLICY_FRAMING =
  "We are not fighting for people to use our platform, we are fighting for citizens' right to request removal of their information. Our goal: One place. One form. One click.";

export const KIT_CSV_PATH = "/api/brokers/live-feed/kit.csv";
export const KIT_MANIFEST_PATH = "/api/brokers/live-feed/manifest.json";
export const PUBLIC_FEED_PATH = "/api/brokers/live-feed";
export const PARTICIPATION_PATH = "/api/brokers/participation";

/** Published digest of the synthetic CSV bytes, including the final newline. */
export const KIT_SHA256 = "eca97393d3deabd5a29b94908433ac0902cd5d24606d37ae7d44b6bb1f033064";

export const INTEGRATION_SUPPORT =
  "The DROP Texas team offers free integration support to help a broker connect to the DROP Texas format. That assistance covers the DROP Texas format only. Each broker remains responsible for its own internal systems and legal compliance. This assistance is not legal advice.";

export const METHODOLOGY_NOTE =
  "DROP Texas is a private voluntary program, not a government agency. Company names and registration numbers come from the Texas Secretary of State data broker registry. An initial message and up to two follow-ups are logged. Statuses reflect voluntary participation only, not a legal compliance finding. A request to stop outreach mail does not set the status to Declined, and the earlier status stays. The reply date is shown only when the status is Joined or Declined. Email help@droptexas.com to ask for a correction.";

export const OUTREACH_FROM = "DROP Texas <info@droptexas.com>";
export const OUTREACH_REPLY_TO = "broker-{{registration_id}}@outreach.droptexas.com";

export const INITIAL_INVITATION = `Subject: Free one-click hash opt-out system for {{broker_name}} (DROP Texas)

Hello {{broker_name}} team,

DROP Texas, an independent nongovernment project, invites {{broker_name}} (Texas SOS Registration #{{registration_id}}) to adopt our free, working hash-matching system supporting Texans' deletion and sale/targeted-advertising opt-out rights under the Texas Data Privacy and Security Act (TDPSA).

We are not fighting for people to use our platform, we are fighting for citizens' right to request removal of their information. Our goal: One place. One form. One click.

The system is ready to test today, with both a plain-English guide for engineers and a structured step-by-step specification built for AI coding agents. Our team also offers free integration support to help your team connect to the specification (assistance covers integration with the DROP Texas format only; each broker remains responsible for its own internal systems and legal compliance).

How to get started:
1. Reply **JOIN** (with a technical contact) or **DECLINE** to this email.
2. Download the synthetic test file, human guide, and AI-agent spec at https://droptexas.com/brokers (or https://droptexas.com/for-brokers).
3. Test local SHA-256 matching against the synthetic file — no consumer data is exchanged during testing.
4. Once onboarded, retrieve monthly hashed lists with broker-specific credentials and process applicable deletion or opt-out matches within your own systems.
5. Upload an \`Id,Status\` CSV by the manifest deadline (\`2\` exempt; \`3\` deleted; \`4\` shared-identifier opt-out; \`5\` not found).

To maintain a transparent public record for Texas citizens and legislators, https://droptexas.com/brokers publishes factual participation statuses (**Joined**, **Declined**, **No response yet**, or **Undeliverable/Bounced**) along with contact dates. These statuses reflect voluntary participation only, not a legal compliance finding. Email help@droptexas.com at any time to update or correct your record.

DROP Texas
info@droptexas.com
Reply STOP to opt out of future outreach emails.`;

export const FOLLOW_UP = `Subject: Follow-up: Free hash opt-out system for {{broker_name}} (DROP Texas)

Hello {{broker_name}} team,

Following up on our {{first_contact_date}} invitation for {{broker_name}} (Texas SOS Registration #{{registration_id}}) to test DROP Texas's free hash-matching opt-out system supporting Texans' TDPSA deletion and opt-out rights.

Please reply **JOIN** with a technical contact (or **DECLINE**). If another team handles privacy or engineering integrations, please forward this note to them.

The downloadable synthetic test file, plain-English guide, and AI-agent specification are live at https://droptexas.com/brokers, and our team offers free integration support to help you connect. Brokers run matching and handle applicable deletions or opt-outs within their own systems.

Factual participation statuses (**Joined**, **Declined**, or **No response yet**, with dates) are published at https://droptexas.com/brokers as a public record for Texans and legislators. "No response yet" is not a finding of refusal or legal noncompliance. Email help@droptexas.com to update or correct your record.

DROP Texas
info@droptexas.com
Reply STOP to opt out of future outreach emails.`;

export const FEED_SPEC = `Public description: GET /api/brokers/live-feed
Synthetic CSV: GET /api/brokers/live-feed/kit.csv
Synthetic manifest: GET /api/brokers/live-feed/manifest.json
Authenticated pull: GET /broker/v1/feed
Authorization: Bearer <credential issued to the broker organization>
cadence: monthly
delivery: https-pull
Also: GET /broker/v1/lists/{list_id}/manifest
Also: GET /broker/v1/lists/{list_id}/file
Also: POST /broker/v1/lists/{list_id}/link
Status upload: POST /broker/v1/lists/{list_id}/status?version={n}
List file header: Id,Hash
Hash: SHA-256, UTF-8, Base64
Status header: Id,Status
2 exempt
3 deleted
4 shared-identifier opt-out (opted_out)
5 not found
Kit CSV SHA-256: ${KIT_SHA256}
Example: KIT-EMAIL-001 is jane.doe+tx@example.com
A new list version is published on the 1st of each month. Return statuses within 45 days.
Lists are downloaded over HTTPS. They are not emailed.`;
