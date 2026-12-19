import { useEffect, useMemo, useState } from "react";
import { BROKER_PROFILES, BROKER_SOURCES_READ } from "../data/brokerProfiles";
import {
  FEED_SPEC,
  FOLLOW_UP,
  INITIAL_INVITATION,
  INTEGRATION_SUPPORT,
  KIT_CSV_PATH,
  KIT_MANIFEST_PATH,
  KIT_SHA256,
  METHODOLOGY_NOTE,
  OUTREACH_FROM,
  OUTREACH_REPLY_TO,
  POLICY_FRAMING,
  PUBLIC_FEED_PATH,
} from "../data/brokerFeed";
import { DISCLAIMER } from "../copy";
import { AppLink } from "../router";
import {
  COUNT_KEYS,
  PARTICIPATION_STATUSES,
  filterBrokerRows,
  formatUtcDate,
  loadParticipation,
  type CountKey,
  type ParticipationSnapshot,
  type ParticipationStatus,
} from "../participationView";

const COUNT_LABELS: Record<CountKey, string> = {
  registered: "Registered",
  delivered: "Delivered",
  bounced: "Undeliverable/Bounced",
  no_response: "No response yet",
  declined: "Declined",
  joined: "Joined",
  not_contacted: "Not yet contacted",
};

const COUNT_HINTS: Partial<Record<CountKey, string>> = {
  bounced: "Undeliverable or dead registry emails",
};

type ViewState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: ParticipationSnapshot };

function accessedLabel(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function ParticipationRecord({ state }: { state: ViewState }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<ParticipationStatus | "all">("all");
  const rows = state.status === "ready" ? state.data.brokers : [];
  const shown = useMemo(() => filterBrokerRows(rows, query, status), [rows, query, status]);

  return (
    <section className="panel participation-record" aria-labelledby="participation-record-title" aria-busy={state.status === "loading"}>
      <h2 id="participation-record-title">Participation counts</h2>
      <p>
        Texas law sets no single request standard and gives individuals no direct enforcement remedy (<AppLink href="/texas-proposal">read the statutory gaps on The Texas Proposal</AppLink>), which is why this tracker documents whether registered brokers will voluntarily adopt one free, standardized feed.
      </p>
      {state.status === "loading" ? <p className="participation-fallback">Loading participation records.</p> : null}
      {state.status === "error" ? (
        <p className="participation-fallback">
          Participation records could not be loaded. Counts and the company table appear when the feed responds. Email
          help@droptexas.com if this page stays empty.
        </p>
      ) : null}
      {state.status === "ready" ? (
        <>
          <ul className="participation-counts">
            {COUNT_KEYS.map((key) => (
              <li key={key}>
                <span className="participation-count" data-count={key}>
                  {state.data.counts[key]}
                </span>
                <span className="participation-count-label">{COUNT_LABELS[key]}</span>
                {COUNT_HINTS[key] ? <span className="participation-count-hint">{COUNT_HINTS[key]}</span> : null}
              </li>
            ))}
          </ul>
          <p className="participation-registry">
            Source:{" "}
            <a href={state.data.registry_url} target="_blank" rel="noopener noreferrer">
              {state.data.registry_source}
            </a>
            {state.data.registry_date ? ` (registry date ${state.data.registry_date})` : ""}.
          </p>
        </>
      ) : null}

      <h2 id="participation-table-title">Companies on the registry</h2>
      <div className="participation-controls">
        <label>
          Search by company or registration number
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            type="search"
            autoComplete="off"
          />
        </label>
        <label>
          Status
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value as ParticipationStatus | "all")}
          >
            <option value="all">All statuses</option>
            {PARTICIPATION_STATUSES.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
      </div>
      {state.status === "ready" && rows.length === 0 ? (
        <p className="participation-fallback">No companies are in this registry extract yet.</p>
      ) : null}
      {state.status === "ready" && rows.length > 0 && shown.length === 0 ? (
        <p className="participation-fallback">No companies match that search.</p>
      ) : null}
      {state.status === "ready" && shown.length > 0 ? (
        <ul className="participation-list">
          {shown.map((row) => (
            <li key={row.registration_id} className="participation-item" data-registration={row.registration_id}>
              <h3>{row.name}</h3>
              <dl className="participation-fields">
                <div>
                  <dt>Registration</dt>
                  <dd>{row.registration_id}</dd>
                </div>
                <div>
                  <dt>Status</dt>
                  <dd>{row.status}</dd>
                </div>
                <div>
                  <dt>First contacted</dt>
                  <dd>{formatUtcDate(row.first_contacted_at)}</dd>
                </div>
                <div>
                  <dt>Latest follow-up</dt>
                  <dd>{formatUtcDate(row.last_followup_at)}</dd>
                </div>
                <div>
                  <dt>Reply</dt>
                  <dd>{formatUtcDate(row.responded_at)}</dd>
                </div>
                {row.public_privacy_email ? (
                  <div>
                    <dt>Privacy email</dt>
                    <dd>
                      <a href={`mailto:${row.public_privacy_email}`}>{row.public_privacy_email}</a>
                    </dd>
                  </div>
                ) : null}
                {row.request_url ? (
                  <div>
                    <dt>Request page</dt>
                    <dd>
                      <a href={row.request_url} target="_blank" rel="noopener noreferrer">
                        {row.request_url}
                      </a>
                    </dd>
                  </div>
                ) : null}
              </dl>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function BrokersPage() {
  const [state, setState] = useState<ViewState>({ status: "loading" });

  useEffect(() => {
    let live = true;
    loadParticipation().then(
      (data) => {
        if (live) setState({ status: "ready", data });
      },
      () => {
        if (live) setState({ status: "error" });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className="brokers-page">
      <article className="panel brokers-intro">
        <h1>Texas data broker registry</h1>
        <p className="participation-framing">{POLICY_FRAMING}</p>
        <p>
          The <a href="/for-brokers">how-to for data brokers</a> uses the same kit and the same steps.
        </p>
      </article>

      <ParticipationRecord state={state} />

      <article className="panel" aria-labelledby="hash-system-title">
        <h2 id="hash-system-title">Hash-matching system and live feed</h2>
        <p>
          A broker that joins downloads hash-only lists over HTTPS and compares them with hashes of its own records.
          Matching, deletion, and opt-out handling stay in that broker's own systems. Lists are not emailed. The kit
          below is fictional. It is not a list of real people, and no consumer data is exchanged during testing.
        </p>
        <ol className="plain-steps">
          <li>
            <h3>Download the synthetic kit</h3>
            <p>
              <a href={KIT_CSV_PATH}>Download the synthetic test file (CSV)</a>
              {" · "}
              <a href={KIT_MANIFEST_PATH}>Download the synthetic manifest (JSON)</a>
              {" · "}
              <a href={PUBLIC_FEED_PATH}>Public description of the live feed (JSON)</a>
            </p>
          </li>
          <li>
            <h3>Check the file</h3>
            <p>
              Hash the CSV bytes (UTF-8, including the final newline) with SHA-256. Compare the hex digest to sha256
              in the manifest and to the X-Content-SHA256 response header. The expected digest is {KIT_SHA256}.
            </p>
          </li>
          <li>
            <h3>Rebuild one example</h3>
            <p>
              Standardize the email (trim, lowercase, keep + and .), then SHA-256 the UTF-8 bytes and Base64-encode
              the digest. KIT-EMAIL-001 is the published vector for jane.doe+tx@example.com. The header is Id,Hash.
              Rows are sorted by Id. The line ending is LF.
            </p>
          </li>
          <li>
            <h3>Pull the live feed after joining</h3>
            <p>
              GET /broker/v1/feed with Authorization: Bearer and the credential issued to the organization. The
              cadence is monthly. Delivery is an HTTPS pull. A new list version is published on the 1st of each
              month, and statuses are due within 45 days. The broker downloads each list, checks the checksum, and
              handles any deletion or opt-out match in its own systems.
            </p>
          </li>
          <li>
            <h3>Upload statuses</h3>
            <p>
              Upload an Id,Status CSV by the manifest deadline. Codes: 2 exempt, 3 deleted, 4 shared-identifier
              opt-out, 5 not found.
            </p>
          </li>
        </ol>
        <pre className="feed-spec">{FEED_SPEC}</pre>
        <h3>Free integration support</h3>
        <p>{INTEGRATION_SUPPORT}</p>
      </article>

      <article className="panel" aria-labelledby="outreach-title">
        <h2 id="outreach-title">Outreach message</h2>
        <p>
          This is the message template for the initial invitation and one follow-up. This page does not send it.
          From: {OUTREACH_FROM}. Reply-To: {OUTREACH_REPLY_TO}.
        </p>
        <h3>Initial invitation</h3>
        <pre className="outreach-email">{INITIAL_INVITATION}</pre>
        <h3>Follow-up</h3>
        <pre className="outreach-email">{FOLLOW_UP}</pre>
        <h2 id="methodology-title">How statuses are decided</h2>
        <p>{METHODOLOGY_NOTE}</p>
        {state.status === "ready" ? <p>{state.data.methodology}</p> : null}
      </article>

      <article className="panel brokers-intro">
        <h2>Company privacy notices</h2>
        <p>
          The Texas data broker registry is kept by the Texas Secretary of State. This page does not replace it. The
          cards below cover the nine names in the carousel on the DROP Texas home page, using each company's own
          privacy notice.
        </p>
        <p>
          Each card lists categories taken from that organization’s own privacy notice. DMAchoice and Catalog Choice
          are mail-preference services. Their notices describe information people give them to opt out, not a
          marketing profile of the general public.
        </p>
        <p>
          This is a plain summary of those notices. It is not a complete record of what any company holds about you,
          and it is not legal advice.
        </p>
        <h2>Where to open the Texas data broker registry</h2>
        <p>
          The Secretary of State describes registration on its{" "}
          <a href="https://www.sos.texas.gov/statdoc/data-brokers.shtml" target="_blank" rel="noopener noreferrer">
            data brokers page
          </a>
          , and the searchable registry is the{" "}
          <a href="https://texas-sos.appianportalsgov.com/data-broker-registry" target="_blank" rel="noopener noreferrer">
            Registry of Registered Data Brokers
          </a>
          .
        </p>
      </article>
      <ul className="broker-grid">
        {BROKER_PROFILES.map((broker) => (
          <li key={broker.name} className="broker-card panel" data-broker={broker.name}>
            <h2>{broker.name}</h2>
            {broker.limited ? <p className="broker-limited">Limited public information</p> : null}
            <p className="broker-scope">{broker.scope}</p>
            <ul>
              {broker.categories.map((category) => (
                <li key={category}>{category}</li>
              ))}
            </ul>
            {broker.note ? <p className="broker-note">{broker.note}</p> : null}
            <a href={broker.source.url} target="_blank" rel="noopener noreferrer">
              {broker.source.name}
            </a>
            <p className="broker-accessed">Accessed {accessedLabel(BROKER_SOURCES_READ)}.</p>
          </li>
        ))}
      </ul>
      <p className="independence">{DISCLAIMER}</p>
    </div>
  );
}
