// S-05 and S-06: `research_read` follows the calling run's network setting, and every fetch
// connects to the address that was checked, never to a second lookup of the name.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { ServiceKey, SpaceRef, ToolCallContext } from "@polvo/kernel";
import { RunNetwork, type RunNetworkService } from "@polvo/kernel/harness";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { resolvePublicUrl } from "../src/clients/guard.js";
import { createWebClient, pinnedFetch } from "../src/clients/http.js";
import type { Store } from "../src/store/db.js";
import {
  READ_NETWORK_REFUSED,
  READ_QUERY_REFUSED,
  READ_UNTRUSTED_REFUSED,
  readRefusal,
  type ToolDeps,
} from "../src/tools.js";

const space: SpaceRef = { id: "s1", schemaName: "space_x", slug: "s", timezone: "UTC" };
const STORED = "https://news.example/a?id=7";

function depsWith(stored: string[]): ToolDeps {
  const store: Store = {
    run: (_space, fn) =>
      fn({
        sql: (_q: string, params?: unknown[]) =>
          Promise.resolve(stored.includes(String(params?.[0])) ? [{ hit: 1 }] : []),
      } as never),
    tx: () => Promise.reject(new Error("unused")),
  };
  return { store } as unknown as ToolDeps;
}

function ctxWith(o: { run?: boolean; network?: "on" | "off" | null; profile?: "standard" | "untrusted"; provided?: boolean }) {
  const runNetwork: RunNetworkService = {
    network: () => o.network ?? null,
    profile: () => o.profile ?? "standard",
  };
  const services = {
    maybe: <T>(key: ServiceKey<T>): T | undefined =>
      o.provided !== false && key.id === RunNetwork.id ? (runNetwork as T) : undefined,
  };
  return {
    space,
    services,
    ...(o.run ? { run: { runId: "r1", sessionId: "s", agentId: "a", checkoutPath: null } } : {}),
  } as unknown as ToolCallContext;
}

describe("research_read refusals (S-05)", () => {
  const deps = depsWith([STORED, "https://news.example/plain"]);

  it("refuses a query string or fragment unless the pipeline stored that URL", async () => {
    expect(await readRefusal(deps, "https://evil.example/x?d=secret", ctxWith({}))).toBe(READ_QUERY_REFUSED);
    expect(await readRefusal(deps, "https://evil.example/x#secret", ctxWith({}))).toBe(READ_QUERY_REFUSED);
    expect(await readRefusal(deps, STORED, ctxWith({}))).toBeNull();
    expect(await readRefusal(deps, "https://news.example/other", ctxWith({}))).toBeNull();
  });

  it("from a run with network off, reads only stored URLs", async () => {
    const off = ctxWith({ run: true, network: "off" });
    expect(await readRefusal(deps, "https://evil.example/path-carrying-data", off)).toBe(READ_NETWORK_REFUSED);
    expect(await readRefusal(deps, "https://news.example/plain", off)).toBeNull();
    expect(await readRefusal(deps, "https://evil.example/x", ctxWith({ run: true, network: "on" }))).toBeNull();
  });

  it("fails closed when the run's network is unknown, and never serves an untrusted run", async () => {
    expect(await readRefusal(deps, "https://x.example/a", ctxWith({ run: true, provided: false }))).toBe(READ_NETWORK_REFUSED);
    expect(await readRefusal(deps, "https://x.example/a", ctxWith({ run: true, network: null }))).toBe(READ_NETWORK_REFUSED);
    expect(await readRefusal(deps, STORED, ctxWith({ run: true, network: "on", profile: "untrusted" }))).toBe(READ_UNTRUSTED_REFUSED);
  });
});

describe("pinned connections (S-06)", () => {
  let server: Server;
  let port: number;
  const seen: { host: string | undefined; url: string | undefined }[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      seen.push({ host: req.headers.host, url: req.url });
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("pinned body");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("connects to the vetted address whatever the name resolves to now", async () => {
    // The name does not resolve at all; the connection still reaches the given address.
    const res = await pinnedFetch(new URL(`http://rebind.invalid:${port}/p?q=1`), "127.0.0.1", {
      headers: { "User-Agent": "t" },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("pinned body");
    expect(seen.at(-1)).toEqual({ host: `rebind.invalid:${port}`, url: "/p?q=1" });
  });

  it("vets once and hands back the address it checked", async () => {
    let calls = 0;
    const flip = (): Promise<string[]> => Promise.resolve(++calls === 1 ? ["93.184.216.34"] : ["127.0.0.1"]);
    const vetted = await resolvePublicUrl("https://flip.example/a", flip);
    expect(vetted.address).toBe("93.184.216.34");
    expect(calls).toBe(1);
    await expect(resolvePublicUrl("https://flip.example/a", flip)).rejects.toThrow(/non-public/);
  });

  it("the web client never fetches a private address, at any hop", async () => {
    const client = createWebClient({ lookup: () => Promise.resolve(["10.0.0.1"]) });
    await expect(
      client.get("https://inside.example/", { signal: AbortSignal.timeout(5000), maxBytes: 1000 }),
    ).rejects.toThrow(/non-public/);
  });
});
