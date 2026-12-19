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
  "DROP Texas is a private voluntary program, not a government agency. Company names and registration numbers come from the Texas Secretary of State data broker registry. An initial message and up to two follow-ups are logged. Statuses reflect voluntary participation only, not a legal compliance finding. A request to stop outreach mail does not set the status to Declined, and the earlier status stays. The reply date is shown only when the status is Joined or Declined. Email info@droptexas.com to ask for a correction.";

export const OUTREACH_FROM = "DROP Texas <info@droptexas.com>";
export const OUTREACH_REPLY_TO = "broker-{{registration_id}}@outreach.droptexas.com";

export const INITIAL_INVITATION = `Subject: Making data removal actually work for Texas citizens — {{broker_name}}

Hello {{broker_name}} team,

Texas law gives residents the right to request deletion and opt out of data sales, and the state lists hundreds of registered data brokers — yet there is no single standard for submitting requests. In practice, Texans have to track down hundreds of different forms one by one, which makes a real right nearly impossible to use.

DROP Texas is an independent, nongovernment project built to fix that. We are not fighting for people to use our platform — we are fighting for citizens' right to request removal of their information. Our goal is simple: One place. One form. One click.

We've built a free, working hash-matching feed (modeled on California's DROP specification, with a plain-English guide, AI-agent spec, and free integration support) so brokers can receive monthly opt-out and deletion lists without handling raw consumer lists in transit. You can see how it works at https://droptexas.com/brokers.

Right now, we just have one question: is {{broker_name}} (Texas SOS Registration #{{registration_id}}) interested in helping make one-click removal possible for Texas citizens?

Just reply YES (with the best contact on your team) or NO. We publish factual participation statuses (Joined, Declined, or No response yet) at https://droptexas.com/brokers as a public record for Texans and legislators — voluntary participation only, not a legal compliance finding. Email info@droptexas.com anytime to update your record.

DROP Texas
info@droptexas.com
Reply STOP to opt out of future outreach emails.`;

export const FOLLOW_UP = `Subject: Follow-up: Making data removal actually work for Texas citizens — {{broker_name}}

Hello {{broker_name}} team,

Following up on our {{first_contact_date}} note for {{broker_name}} (Texas SOS Registration #{{registration_id}}). Is your team interested in helping make one-click deletion and opt-out requests possible for Texas citizens through DROP Texas's free hash-matching feed?

Just reply YES (with a technical or privacy contact) or NO. If another team handles privacy or engineering integrations, please forward this note to them.

The downloadable synthetic test file, plain-English guide, and AI-agent specification are live at https://droptexas.com/brokers, and our team offers free integration support to help you connect (integration with the DROP Texas format only; this assistance is not legal advice).

Factual participation statuses (Joined, Declined, or No response yet, with dates) are published at https://droptexas.com/brokers as a public record for Texans and legislators. "No response yet" is not a finding of refusal or legal noncompliance. Email info@droptexas.com anytime to update or correct your record.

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
