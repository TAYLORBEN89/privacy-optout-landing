/**
 * @vitest-environment happy-dom
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FOLLOW_UP,
  INITIAL_INVITATION,
  POLICY_FRAMING,
} from "../src/data/brokerFeed";
import { BrokersPage } from "../src/pages/BrokersPage";
import { ForBrokersPage } from "../src/pages/ForBrokersPage";
import { parseParticipation, type ParticipationSnapshot } from "../src/participationView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function snapshot(brokers: ParticipationSnapshot["brokers"]): ParticipationSnapshot {
  return {
    registry_source: "Texas SOS data broker registry",
    registry_url: "https://texas-sos.appianportalsgov.com/data-broker-registry",
    registry_date: "2026-11-04",
    methodology: "DROP Texas is a private voluntary program, not a government agency.",
    counts: {
      registered: 2,
      delivered: 1,
      bounced: 1,
      no_response: 0,
      declined: 0,
      joined: 1,
      not_contacted: 0,
    },
    brokers,
  };
}

const rows: ParticipationSnapshot["brokers"] = [
  {
    name: "Acme Privacy, Inc.",
    registration_id: "90000201",
    status: "Joined",
    first_contacted_at: "2026-11-01T00:00:00.000Z",
    last_followup_at: null,
    responded_at: "2026-11-20T00:00:00.000Z",
    public_privacy_email: "privacy@acme.example",
    request_url: "https://acme.example/privacy",
  },
  {
    name: "Northwind Data",
    registration_id: "90000202",
    status: "Undeliverable/Bounced",
    first_contacted_at: "2026-11-02T00:00:00.000Z",
    last_followup_at: "2026-11-16T00:00:00.000Z",
    responded_at: null,
  },
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("participation parser", () => {
  it("keeps factual fields and drops a non-public address", () => {
    const parsed = parseParticipation({
      ...snapshot(rows),
      brokers: [
        { ...rows[0], privacy_email: "hidden@acme.example", public_ok: 0, note: "joined by a person" },
        rows[1],
      ],
    });
    expect(parsed?.brokers[0]).toEqual(rows[0]);
    expect(JSON.stringify(parsed)).not.toContain("hidden@acme.example");
    expect(JSON.stringify(parsed)).not.toContain("public_ok");
    expect(parsed?.brokers[1]?.public_privacy_email).toBeUndefined();
    expect(parsed?.brokers[1]?.request_url).toBeUndefined();
  });

  it("omits a non-http request URL and keeps the rest of the row", () => {
    const parsed = parseParticipation({
      ...snapshot(rows),
      brokers: [
        { ...rows[0], request_url: "acme.example/privacy" },
        { ...rows[1], request_url: "https://user:pass@northwind.example/privacy" },
        { ...rows[1], name: "Example Co", registration_id: "90000203", request_url: "javascript:alert(1)" },
      ],
    });
    expect(parsed?.brokers).toHaveLength(3);
    expect(parsed?.brokers[0]?.name).toBe("Acme Privacy, Inc.");
    expect(parsed?.brokers[0]?.public_privacy_email).toBe("privacy@acme.example");
    expect(parsed?.brokers[0]?.request_url).toBeUndefined();
    expect(parsed?.brokers[1]?.request_url).toBeUndefined();
    expect(JSON.stringify(parsed)).not.toContain("javascript:");
  });

  it("rejects a payload that is missing a count", () => {
    const body = snapshot(rows) as unknown as { counts: Record<string, number> };
    delete body.counts.bounced;
    expect(parseParticipation(body)).toBeNull();
  });
});

describe("/brokers participation", () => {
  it("shows the framing, kit links, outreach template, and methodology before the feed returns", () => {
    vi.stubGlobal("fetch", () => new Promise(() => undefined));
    render(<BrokersPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Texas data broker registry" })).toBeTruthy();
    expect(document.querySelector(".participation-framing")?.textContent).toBe(POLICY_FRAMING);
    expect(screen.getByText("Loading participation records.")).toBeTruthy();
    expect(document.querySelector("[data-count]")).toBeNull();
    expect(screen.getByRole("link", { name: "how-to for data brokers" }).getAttribute("href")).toBe("/for-brokers");
    expect(screen.getByRole("link", { name: "Download the synthetic test file (CSV)" }).getAttribute("href")).toBe(
      "/api/brokers/live-feed/kit.csv",
    );
    expect(screen.getByRole("link", { name: "Download the synthetic manifest (JSON)" }).getAttribute("href")).toBe(
      "/api/brokers/live-feed/manifest.json",
    );
    expect(document.body.textContent).toContain("2 exempt, 3 deleted, 4 shared-identifier opt-out, 5 not found");
    expect(document.body.textContent).toContain("GET /broker/v1/feed");
    expect(document.body.textContent).toContain("monthly");
    expect(document.body.textContent).not.toContain("[Organizational mailing address]");
    expect(document.body.textContent).not.toContain("{{postal_address}}");
    expect(screen.getByRole("link", { name: "read the statutory gaps on The Texas Proposal" }).getAttribute("href")).toBe(
      "/texas-proposal",
    );
    expect(document.body.textContent).toContain("This assistance is not legal advice.");
    expect(document.body.textContent).toContain("does not set the status to Declined");
    expect(document.body.textContent).toContain("Our goal: One place. One form. One click.");
    expect(INITIAL_INVITATION).toContain("Subject: Making data removal actually work for Texas citizens — {{broker_name}}");
    expect(FOLLOW_UP).toContain("Subject: Follow-up: Making data removal actually work for Texas citizens — {{broker_name}}");
    expect(document.body.textContent).toContain(INITIAL_INVITATION);
    expect(document.body.textContent).toContain(FOLLOW_UP);
    expect(document.body.textContent).toContain("not a government agency");
    expect(document.body.textContent).toContain("up to two follow-ups");
    expect(document.body.textContent).toContain("not a legal compliance finding");
    expect(document.body.textContent).toContain("info@droptexas.com");
    expect(document.body.textContent).not.toContain(["help", "droptexas.com"].join("@"));
    expect(document.body.innerHTML).not.toContain("/api/admin/brokers");
  });

  it("shows live counters and omits a missing privacy email", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe("/api/brokers/participation");
      return jsonResponse({
        ...snapshot(rows),
        brokers: [{ ...rows[0], privacy_email: "hidden@acme.example" }, rows[1]],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<BrokersPage />);
    expect(await screen.findByText("Acme Privacy, Inc.")).toBeTruthy();
    expect(document.querySelector('[data-count="registered"]')?.textContent).toBe("2");
    expect(document.querySelector('[data-count="delivered"]')?.textContent).toBe("1");
    expect(document.querySelector('[data-count="bounced"]')?.textContent).toBe("1");
    expect(document.querySelector('[data-count="no_response"]')?.textContent).toBe("0");
    expect(document.querySelector('[data-count="declined"]')?.textContent).toBe("0");
    expect(document.querySelector('[data-count="joined"]')?.textContent).toBe("1");
    expect(document.querySelector('[data-count="not_contacted"]')?.textContent).toBe("0");
    expect(screen.getByText("Undeliverable or dead registry emails")).toBeTruthy();
    expect(screen.getByText(/registry date 2026-11-04/)).toBeTruthy();

    const acme = document.querySelector('[data-registration="90000201"]') as HTMLElement;
    const northwind = document.querySelector('[data-registration="90000202"]') as HTMLElement;
    expect(within(acme).getByText("privacy@acme.example")).toBeTruthy();
    expect(within(acme).getByText("https://acme.example/privacy")).toBeTruthy();
    expect(within(acme).getByText("2026-11-01")).toBeTruthy();
    expect(within(acme).getByText("Joined")).toBeTruthy();
    expect(northwind.textContent).not.toContain("privacy@");
    expect(northwind.textContent).not.toContain("http");
    expect(document.body.textContent).not.toContain("hidden@acme.example");
  });

  it("filters by search and status", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse(snapshot(rows)));
    render(<BrokersPage />);
    expect(await screen.findByText("Northwind Data")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search by company or registration number"), { target: { value: "90000202" } });
    expect(screen.queryByText("Acme Privacy, Inc.")).toBeNull();
    expect(screen.getByText("Northwind Data")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search by company or registration number"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "Joined" } });
    expect(screen.getByText("Acme Privacy, Inc.")).toBeTruthy();
    expect(screen.queryByText("Northwind Data")).toBeNull();
    fireEvent.change(screen.getByLabelText("Search by company or registration number"), { target: { value: "missing" } });
    expect(screen.getByText("No companies match that search.")).toBeTruthy();
  });

  it("shows an empty registry without inventing companies", async () => {
    vi.stubGlobal("fetch", async () =>
      jsonResponse({
        ...snapshot([]),
        counts: { registered: 0, delivered: 0, bounced: 0, no_response: 0, declined: 0, joined: 0, not_contacted: 0 },
      }),
    );
    render(<BrokersPage />);
    expect(await screen.findByText("No companies are in this registry extract yet.")).toBeTruthy();
    expect(document.querySelector('[data-count="registered"]')?.textContent).toBe("0");
    expect(document.querySelector(".participation-item")).toBeNull();
  });

  it("shows the error fallback and no counts when the feed fails", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ ok: false }, 503));
    render(<BrokersPage />);
    expect(await screen.findByText(/Participation records could not be loaded/)).toBeTruthy();
    expect(document.querySelector("[data-count]")).toBeNull();
    expect(document.querySelector(".participation-item")).toBeNull();
  });

  it("shows the error fallback when the payload is not the public shape", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse({ brokers: [{ name: "Nope" }] }));
    render(<BrokersPage />);
    expect(await screen.findByText(/Participation records could not be loaded/)).toBeTruthy();
    expect(screen.queryByText("Nope")).toBeNull();
  });

  it("avoids banned phrases on the participation and how-to pages", () => {
    vi.stubGlobal("fetch", () => new Promise(() => undefined));
    render(<BrokersPage />);
    const brokers = (document.body.textContent ?? "").toLowerCase();
    cleanup();
    render(<ForBrokersPage />);
    const both = `${brokers}\n${document.body.textContent ?? ""}`.toLowerCase();
    for (const banned of ["we delete", "we send", "we send for you", "non-compliant", "apple"]) {
      expect(both, banned).not.toContain(banned);
    }
    expect(brokers).toContain("gives individuals no direct enforcement remedy");
    expect(readFileSync("src/pages/BrokersPage.tsx", "utf8")).not.toContain("{{postal_address}}");
    expect(readFileSync("src/data/brokerFeed.ts", "utf8")).not.toContain("[Organizational mailing address]");
  });
});
