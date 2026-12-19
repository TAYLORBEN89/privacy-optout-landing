import { PARTICIPATION_PATH } from "./data/brokerFeed";

/** Public participation JSON. Field names match docs/broker-live-feed/AGENT.md. */

export const PARTICIPATION_STATUSES = [
  "Joined",
  "Declined",
  "No response yet",
  "Undeliverable/Bounced",
  "Not yet contacted",
] as const;

export type ParticipationStatus = (typeof PARTICIPATION_STATUSES)[number];

export const COUNT_KEYS = [
  "registered",
  "delivered",
  "bounced",
  "no_response",
  "declined",
  "joined",
  "not_contacted",
] as const;

export type CountKey = (typeof COUNT_KEYS)[number];

export interface PublicBrokerRow {
  name: string;
  registration_id: string;
  status: ParticipationStatus;
  first_contacted_at: string | null;
  last_followup_at: string | null;
  responded_at: string | null;
  public_privacy_email?: string;
  request_url?: string;
}

export interface ParticipationSnapshot {
  registry_source: string;
  registry_url: string;
  registry_date: string | null;
  methodology: string;
  counts: Record<CountKey, number>;
  brokers: PublicBrokerRow[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanLine(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text || text.length > max) return null;
  return text;
}

function isoOrNull(value: unknown): string | null | undefined {
  if (value == null) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return undefined;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return undefined;
  return new Date(time).toISOString();
}

function publicEmail(value: unknown): string | undefined | null {
  if (value == null) return undefined;
  if (typeof value !== "string") return null;
  const email = value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || /[\r\n]/.test(email) || email.length > 254) return null;
  return email;
}

function httpUrl(value: unknown): string | undefined | null {
  if (value == null || value === "") return undefined;
  if (typeof value !== "string" || value.length > 2000 || value.includes("@")) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

function parseRow(value: unknown): PublicBrokerRow | null {
  if (!isRecord(value)) return null;
  const name = cleanLine(value.name, 200);
  const registration_id = typeof value.registration_id === "string" ? value.registration_id.trim() : "";
  if (!name || !/^\d{4,12}$/.test(registration_id)) return null;
  if (!PARTICIPATION_STATUSES.includes(value.status as ParticipationStatus)) return null;
  const first_contacted_at = isoOrNull(value.first_contacted_at);
  const last_followup_at = isoOrNull(value.last_followup_at);
  const responded_at = isoOrNull(value.responded_at);
  if (first_contacted_at === undefined || last_followup_at === undefined || responded_at === undefined) return null;
  const email = publicEmail(value.public_privacy_email);
  // A non-http request URL is left off that row. One bad registry link must not blank the table.
  const request_url = httpUrl(value.request_url) ?? undefined;
  if (email === null) return null;
  const row: PublicBrokerRow = {
    name,
    registration_id,
    status: value.status as ParticipationStatus,
    first_contacted_at,
    last_followup_at,
    responded_at,
  };
  if (email) row.public_privacy_email = email;
  if (request_url) row.request_url = request_url;
  return row;
}

/** Allow-list parser. Unknown fields, including a non-public address, are dropped. */
export function parseParticipation(value: unknown): ParticipationSnapshot | null {
  if (!isRecord(value) || !Array.isArray(value.brokers) || !isRecord(value.counts)) return null;
  const registry_source = cleanLine(value.registry_source, 200);
  const registry_url = httpUrl(value.registry_url);
  const methodology = cleanLine(value.methodology, 2000);
  if (!registry_source || !registry_url || !methodology) return null;
  let registry_date: string | null = null;
  if (value.registry_date != null) {
    if (typeof value.registry_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.registry_date)) return null;
    registry_date = value.registry_date;
  }
  const counts = {} as Record<CountKey, number>;
  for (const key of COUNT_KEYS) {
    const count = value.counts[key];
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) return null;
    counts[key] = count;
  }
  const brokers: PublicBrokerRow[] = [];
  for (const item of value.brokers) {
    const row = parseRow(item);
    if (!row) return null;
    brokers.push(row);
  }
  return { registry_source, registry_url, registry_date, methodology, counts, brokers };
}

export function filterBrokerRows(
  rows: readonly PublicBrokerRow[],
  query: string,
  status: ParticipationStatus | "all",
): PublicBrokerRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (status !== "all" && row.status !== status) return false;
    if (!q) return true;
    return row.name.toLowerCase().includes(q) || row.registration_id.includes(q);
  });
}

export function formatUtcDate(iso: string | null): string {
  if (!iso) return "—";
  return iso.slice(0, 10);
}

export async function loadParticipation(fetchImpl: typeof fetch = fetch): Promise<ParticipationSnapshot> {
  let response: Response;
  try {
    response = await fetchImpl(PARTICIPATION_PATH, { headers: { accept: "application/json" } });
  } catch {
    throw new Error("participation_unavailable");
  }
  if (!response.ok) throw new Error("participation_unavailable");
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("participation_unavailable");
  }
  const parsed = parseParticipation(body);
  if (!parsed) throw new Error("participation_unavailable");
  return parsed;
}
