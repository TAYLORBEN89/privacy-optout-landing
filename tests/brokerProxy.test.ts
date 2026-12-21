import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  EVIDENCE_MAX_PROXY_BODY_BYTES,
  IMPORT_MAX_PROXY_BODY_BYTES,
  MAX_PROXY_BODY_BYTES,
  filterPublicBrokerResponse,
  proxyBodyLimit,
} from "../worker/apiProxy";
import { handleRequest } from "../worker/handle";
import { testSigner } from "./helpers/proxyKeys";

const OWN = "https://droptexas.com";
const SID = "__Host-sid=abc123";

async function call(
  path: string,
  init: RequestInit = {},
  upstreamInit: { status?: number; headers?: HeadersInit; body?: string } = {},
) {
  let upstream: Request | null = null;
  const response = await handleRequest(new Request(`${OWN}${path}`, init), {
    fetchAsset: async () => new Response("asset"),
    forwardApi: async (request) => {
      upstream = request;
      return new Response(upstreamInit.body ?? "{}", {
        status: upstreamInit.status ?? 200,
        headers: upstreamInit.headers ?? { "content-type": "application/json" },
      });
    },
    proxySigner: testSigner,
  });
  return { response, upstream: upstream as Request | null };
}

const publicReads: Array<[string, string]> = [
  ["GET", "/api/brokers/participation"],
  ["GET", "/api/brokers/live-feed"],
  ["GET", "/api/brokers/live-feed/kit.csv"],
  ["GET", "/api/brokers/live-feed/manifest.json"],
];

describe("public broker reads", () => {
  it("forwards each read without a session and signs it", async () => {
    for (const [method, path] of publicReads) {
      const { response, upstream } = await call(path, { method, headers: { origin: "https://evil.example" } });
      expect(response.status, path).toBe(200);
      expect(upstream?.method, path).toBe("GET");
      expect(upstream?.headers.get("cookie"), path).toBeNull();
      expect(upstream?.headers.get("x-internal-auth"), path).toMatch(/^v1\.k1\./);
      expect(upstream?.headers.get("origin"), path).toBe("https://droptexas.com");
      expect(response.headers.get("x-robots-tag"), path).toBeNull();
    }
  });

  it("passes a public cache header and the kit checksum, and drops Set-Cookie", async () => {
    const participation = await call("/api/brokers/participation", {}, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=300, stale-while-revalidate=3600",
        "set-cookie": "__Host-sid=nope; Path=/; HttpOnly; Secure",
        "x-robots-tag": "noindex",
      },
    });
    expect(participation.response.headers.get("cache-control")).toBe("public, max-age=300, stale-while-revalidate=3600");
    expect(participation.response.headers.get("set-cookie")).toBeNull();
    expect(participation.response.headers.get("x-robots-tag")).toBeNull();

    const kit = await call("/api/brokers/live-feed/kit.csv", {}, {
      body: "Id,Hash\n",
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="synthetic-deletion-list.csv"',
        "cache-control": "public, max-age=3600",
        "x-content-sha256": "eca97393d3deabd5a29b94908433ac0902cd5d24606d37ae7d44b6bb1f033064",
        "x-content-type-options": "nosniff",
      },
    });
    expect(kit.response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(kit.response.headers.get("content-disposition")).toContain("synthetic-deletion-list.csv");
    expect(kit.response.headers.get("x-content-sha256")).toBe("eca97393d3deabd5a29b94908433ac0902cd5d24606d37ae7d44b6bb1f033064");
    expect(kit.response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await kit.response.text()).toBe("Id,Hash\n");
  });

  it("stores a public read when the cache header is not a public max-age", () => {
    const response = filterPublicBrokerResponse(
      new Response("{}", { headers: { "cache-control": "public, max-age=300, private", "x-content-sha256": "not-a-hash" } }),
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-sha256")).toBeNull();
  });

  it("404s other methods and unknown broker paths without forwarding", async () => {
    for (const [method, path] of [
      ["POST", "/api/brokers/participation"],
      ["PUT", "/api/brokers/live-feed"],
      ["GET", "/api/brokers/live-feed/kit.csv.bak"],
      ["GET", "/api/brokers/participation/extra"],
    ] as const) {
      const { response, upstream } = await call(path, { method });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(upstream, `${method} ${path}`).toBeNull();
    }
  });
});

describe("admin broker routes", () => {
  it("returns 401 and does not forward when the session cookie is missing or malformed", async () => {
    for (const headers of <Record<string, string>[]>[{}, { cookie: "__Host-sid=a b" }, { cookie: "other=1" }]) {
      const { response, upstream } = await call("/api/admin/brokers", { headers });
      expect(response.status, JSON.stringify(headers)).toBe(401);
      expect(upstream).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(await response.json()).toEqual({ ok: false, errors: {}, form: { code: "unauthorized", message: "Sign in required." } });
    }
  });

  it("forwards session-gated reads and writes, and forces no-store plus noindex, nofollow", async () => {
    const routes: Array<[string, string]> = [
      ["GET", "/api/admin/brokers"],
      ["GET", "/api/admin/brokers/90000201"],
      ["POST", "/api/admin/brokers/events"],
      ["POST", "/api/admin/brokers/import?dry_run=1"],
      ["POST", "/api/admin/brokers/evidence?registration_id=90000201&type=reply"],
      ["POST", "/api/admin/brokers/delivery"],
    ];
    for (const [method, path] of routes) {
      const { response, upstream } = await call(
        path,
        {
          method,
          headers: { origin: OWN, cookie: `${SID}; theme=dark`, "content-type": "application/json" },
          body: method === "GET" ? undefined : "{}",
        },
        { headers: { "content-type": "application/json", "cache-control": "public, max-age=300", "x-robots-tag": "noindex" } },
      );
      expect(response.status, path).toBe(200);
      expect(upstream?.headers.get("cookie"), path).toBe(SID);
      expect(upstream?.headers.get("x-internal-auth"), path).toMatch(/^v1\.k1\./);
      expect(upstream?.headers.get("x-csrf-token"), path).toBeNull();
      expect(new URL(upstream!.url).search, path).toBe(new URL(path, OWN).search);
      expect(response.headers.get("cache-control"), path).toBe("no-store");
      expect(response.headers.get("x-robots-tag"), path).toBe("noindex, nofollow");
    }
  });

  it("keeps the landing CSRF check on admin writes", async () => {
    const { response, upstream } = await call("/api/admin/brokers/events", {
      method: "POST",
      headers: { cookie: SID, origin: "https://evil.example" },
      body: "{}",
    });
    expect(response.status).toBe(403);
    expect(upstream).toBeNull();
  });

  it("404s admin paths that are not in the contract", async () => {
    for (const [method, path] of [
      ["GET", "/api/admin/brokers/events"],
      ["GET", "/api/admin/brokers/12"],
      ["GET", "/api/admin/brokers/1234567890123"],
      ["POST", "/api/admin/brokers"],
      ["POST", "/api/admin/brokers/90000201"],
      ["DELETE", "/api/admin/brokers/90000201"],
    ] as const) {
      const { response, upstream } = await call(path, { method, headers: { origin: OWN, cookie: SID } });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(upstream, `${method} ${path}`).toBeNull();
    }
  });

  it("caps events and delivery at 64 KB, import at 2 MB, and evidence at 5 MB", async () => {
    expect(proxyBodyLimit("POST", "/api/admin/brokers/events")).toBe(MAX_PROXY_BODY_BYTES);
    expect(proxyBodyLimit("POST", "/api/admin/brokers/delivery")).toBe(MAX_PROXY_BODY_BYTES);
    expect(proxyBodyLimit("POST", "/api/admin/brokers/import")).toBe(IMPORT_MAX_PROXY_BODY_BYTES);
    expect(proxyBodyLimit("POST", "/api/admin/brokers/evidence")).toBe(EVIDENCE_MAX_PROXY_BODY_BYTES);
    expect(proxyBodyLimit("POST", "/api/optouts/signup")).toBe(MAX_PROXY_BODY_BYTES);

    const headers = { origin: OWN, cookie: SID, "content-type": "application/json" };
    const overDefault = new Uint8Array(MAX_PROXY_BODY_BYTES + 1);
    const events = await call("/api/admin/brokers/events", { method: "POST", headers, body: overDefault });
    expect(events.response.status).toBe(413);
    expect(events.upstream).toBeNull();

    const imported = await call("/api/admin/brokers/import", { method: "POST", headers, body: overDefault });
    expect(imported.response.status).toBe(200);
    expect(imported.upstream).not.toBeNull();
    expect((await imported.upstream!.arrayBuffer()).byteLength).toBe(MAX_PROXY_BODY_BYTES + 1);

    const importTooBig = await call("/api/admin/brokers/import", {
      method: "POST",
      headers,
      body: new Uint8Array(IMPORT_MAX_PROXY_BODY_BYTES + 1),
    });
    expect(importTooBig.response.status).toBe(413);
    expect(importTooBig.upstream).toBeNull();

    const evidence = await call("/api/admin/brokers/evidence", { method: "POST", headers, body: overDefault });
    expect(evidence.response.status).toBe(200);
    expect(evidence.upstream).not.toBeNull();

    const evidenceTooBig = await call("/api/admin/brokers/evidence", {
      method: "POST",
      headers,
      body: new Uint8Array(EVIDENCE_MAX_PROXY_BODY_BYTES + 1),
    });
    expect(evidenceTooBig.response.status).toBe(413);
    expect(evidenceTooBig.upstream).toBeNull();
  });
});

function sourceFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  const found: string[] = [];
  for (const name of readdirSync(path)) {
    if (name === "node_modules" || name === "dist") continue;
    found.push(...sourceFiles(join(path, name)));
  }
  return found;
}

describe("public pages", () => {
  it("does not link /api/admin/brokers from the site", () => {
    const hits = ["src", "public", "index.html"].flatMap(sourceFiles).filter((file) => {
      return readFileSync(file, "utf8").includes("/api/admin/brokers");
    });
    expect(hits).toEqual([]);
  });
});
