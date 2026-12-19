/**
 * @vitest-environment happy-dom
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { TEXAS_PROPOSAL_MISSION } from "../src/copy";
import { Header } from "../src/Header";
import { HomePage } from "../src/pages/HomePage";
import { TexasProposalPage } from "../src/pages/TexasProposalPage";
import { canonicalFor, pageByPath } from "../shared/seo";

afterEach(() => {
  cleanup();
});

describe("Texas Proposal page", () => {
  it("opens with the mission and puts hashing second", () => {
    render(<TexasProposalPage />);
    const article = screen.getByRole("article");
    const sections = [...article.querySelectorAll("section")];
    expect(sections[0]?.className).toContain("proposal-mission");
    expect(sections[0]?.textContent).toContain(TEXAS_PROPOSAL_MISSION);
    expect(sections[1]?.querySelector("h2")?.textContent).toBe("How the hash system works");
    expect(screen.getByRole("heading", { level: 1, name: "The Texas Proposal" })).toBeTruthy();
  });

  it("shows the X banner after the mission with WebP, JPG fallback and fixed size", () => {
    render(<TexasProposalPage />);
    const picture = document.querySelector("picture.proposal-banner");
    expect(picture).toBeTruthy();
    expect(picture?.previousElementSibling?.className).toContain("proposal-mission");
    const source = picture?.querySelector('source[type="image/webp"]');
    expect(source?.getAttribute("srcset")).toMatch(/750w.*1500w/);
    const img = picture?.querySelector("img");
    expect(img?.getAttribute("width")).toBe("1500");
    expect(img?.getAttribute("height")).toBe("500");
    expect(img?.getAttribute("srcset")).toMatch(/750w.*1500w/);
    expect(img?.getAttribute("alt")).toMatch(/droptexas\.com/);
  });

  it("uses the pull quote once, inside the mission", () => {
    render(<TexasProposalPage />);
    const text = document.body.textContent ?? "";
    const quote = "a right you can't enforce isn't a right at all";
    expect(text.toLowerCase().split(quote).length - 1).toBe(1);
    expect(text.split("We mean to change that.").length - 1).toBe(1);
    expect(screen.getByText("a right you can't enforce isn't a right at all").tagName).toBe("Q");
    expect(TEXAS_PROPOSAL_MISSION).not.toMatch(/impossible/i);
    expect(text).toContain("Our goal: one free request that reaches every registered data broker, for 100% of Texans.");
  });

  it("keeps the private-enterprise disclaimer and the source links", () => {
    render(<TexasProposalPage />);
    expect(screen.getByText(/private enterprise/)).toBeTruthy();
    expect(screen.getByText(/not affiliated with the State of Texas/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "technical guide" }).getAttribute("href")).toContain(
      "privacy.ca.gov/drop-for-data-brokers/technical-specifications/working-with-data",
    );
    expect(screen.getByRole("link", { name: "data broker regulation" }).getAttribute("href")).toContain(
      "cppa.ca.gov/regulations/pdf/data_broker_drop_reg.pdf",
    );
    expect(screen.getByRole("link", { name: "Business and Commerce Code chapter 541" }).getAttribute("href")).toContain(
      "BC.541.htm",
    );
    expect(screen.getByRole("link", { name: "Business and Commerce Code chapter 510" }).getAttribute("href")).toContain(
      "BC.510.htm",
    );
    expect(document.body.textContent).toContain("help@droptexas.com");
  });

  it("states what Texas law leaves out inside the rights section", () => {
    render(<TexasProposalPage />);
    const section = screen.getByRole("heading", { level: 2, name: "The right, and the practical burden" }).closest("section");
    expect(section?.querySelector("h3")?.textContent).toBe("What Texas law leaves out");
    const text = section?.textContent ?? "";
    expect(text).toContain(
      "Texas law sets the headline rights and the 45-day clock, but leaves the mechanics and enforcement largely out of consumers' hands:",
    );
    expect(text).toContain("No technical standard (§541.055):");
    expect(text).toContain("No authorized agents for deletion (§541.055(e)):");
    expect(text).toContain("No private right of action (§541.156):");
    expect(text).toContain("Individuals cannot sue or collect fines directly when a broker ignores a request.");
    expect(text).toContain("up to $7,500 per violation paid to the state");
    expect(text).toContain("capped at $10,000 per 12 months, paid to the state");
  });
});

describe("Header and hero links", () => {
  it("header has only the brand and the account icon: no Texas Proposal link, no Menu button", () => {
    render(<Header signedIn={false} csrf={null} onSignedOut={() => undefined} />);
    expect(screen.queryByRole("link", { name: "Texas Proposal" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
    expect(document.querySelector(".proposal-menu-panel")).toBeNull();
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/signin?return_to=%2Faccount");
    expect(document.querySelector("a.account-button")).toBeTruthy();
  });

  it("homepage hero uses the decorative hills picture with high fetch priority", () => {
    render(<HomePage getStartedHref="/start" />);
    const hero = document.querySelector("section.hero.hero--hills") as HTMLElement;
    const picture = hero.querySelector("picture.hero-bg");
    expect(picture?.getAttribute("aria-hidden")).toBe("true");
    expect(picture?.querySelectorAll('source[type="image/webp"]').length).toBe(2);
    const img = picture?.querySelector("img");
    expect(img?.getAttribute("alt")).toBe("");
    expect(img?.getAttribute("width")).toBe("1744");
    expect(img?.getAttribute("height")).toBe("1136");
    expect(img?.getAttribute("fetchpriority")).toBe("high");
    expect(within(hero).getByRole("link", { name: /Start my opt-out/i })).toBeTruthy();
  });

  it("homepage hero links to /texas-proposal below the primary CTA", () => {
    render(<HomePage getStartedHref="/start" />);
    const hero = document.querySelector("section.hero") as HTMLElement;
    const link = within(hero).getByRole("link", { name: "Read the Texas Proposal" });
    expect(link.getAttribute("href")).toBe("/texas-proposal");
    expect(link.className).not.toContain("cta");
    const css = readFileSync("src/styles.css", "utf8");
    expect(css).toContain(".hero-proposal-link:focus-visible");
  });
});

describe("Texas Proposal SEO", () => {
  it("is indexable with a canonical on droptexas.com", () => {
    const page = pageByPath("/texas-proposal");
    expect(page?.indexable).toBe(true);
    expect(page?.title).toContain("Texas Proposal");
    expect(canonicalFor("/texas-proposal")).toBe("https://droptexas.com/texas-proposal");
  });
});
