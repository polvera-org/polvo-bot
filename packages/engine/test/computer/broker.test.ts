// The credential broker (agent's computer design 4.2-4.4, G7), with a fake lend and fake tokens
// made at runtime. Every test ends by checking that no token reached a log line or an audit row.
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SpaceRef } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";

import {
  BROKER_AUDIT_ACTION,
  BROKER_PATH,
  createCredentialBroker,
  repoOfPath,
  writeBrokerTokenFile,
} from "../../src/computer/index.js";
import type { BrokerGrant, CredentialBroker } from "../../src/computer/index.js";
import type { AuditRow } from "../../src/audit/index.js";
import type { LentToken } from "../../src/secrets/index.js";
import { ScopeRegistry, createToolProxy } from "../../src/tools/index.js";
import type { ToolProxyDeps } from "../../src/tools/index.js";

const SPACE_A = { id: "space-a", schemaName: "space_a" } as SpaceRef;
const SPACE_B = { id: "space-b", schemaName: "space_b" } as SpaceRef;
const FAKE_A = `fake-gh-a-${randomBytes(8).toString("hex")}`;
const FAKE_B = `fake-gh-b-${randomBytes(8).toString("hex")}`;
const FAKES: Record<string, Record<string, string>> = {
  [SPACE_A.id]: { "cred-a": FAKE_A, "cred-a-web": FAKE_A, "cred-a-basic": FAKE_A },
  [SPACE_B.id]: { "cred-b": FAKE_B },
};
/** A credential's `allowedHosts` (none: any), as the store reads it. */
const HOSTS: Record<string, string[]> = { "cred-a-web": ["github.com"] };
/** `basic` credentials: the store refuses them for the broker. */
const BASIC = new Set(["cred-a-basic"]);
const coded = (code: string) => Object.assign(new Error(code), { code });

const log = createMemoryLogger();
const audits: { space: string; row: AuditRow }[] = [];
let failLend = false;

const lend = async (
  space: Pick<SpaceRef, "id">,
  id: string,
  host: string,
  fn: (l: LentToken) => Promise<void>,
): Promise<void> => {
  // Like the store: only the space's own rows exist.
  const token = FAKES[space.id]?.[id];
  if (!token || failLend) throw new Error(`no credential ${id} (${token ?? "none"})`);
  if (BASIC.has(id)) throw coded("wrong_type");
  if (HOSTS[id] && !HOSTS[id].includes(host)) throw coded("host_not_allowed");
  await fn({ username: "x-access-token", token });
};

function makeBroker(maxLendsPerRun?: number, bodyTimeoutMs?: number): CredentialBroker {
  return createCredentialBroker({
    lend,
    audit: {
      record: (space, row) => {
        audits.push({ space: space.id, row });
        return Promise.resolve();
      },
    },
    redactor: {
      redactError: (err) =>
        String(err instanceof Error ? err.message : err)
          .replaceAll(FAKE_A, "[REDACTED]")
          .replaceAll(FAKE_B, "[REDACTED]"),
    },
    log,
    ...(maxLendsPerRun ? { maxLendsPerRun } : {}),
    ...(bodyTimeoutMs ? { bodyTimeoutMs } : {}),
  });
}

const grantA = (o: Partial<BrokerGrant> = {}): BrokerGrant => ({
  space: SPACE_A,
  runId: "run-a",
  agentId: "agent-a",
  computer: { box: true, credential: true },
  untrusted: false,
  repos: [{ repo: "Polvera/Polvo", credentialId: "cred-a" }],
  defaultCredentialId: null,
  ...o,
});
const grantB = (o: Partial<BrokerGrant> = {}): BrokerGrant => ({
  space: SPACE_B,
  runId: "run-b",
  agentId: "agent-b",
  computer: { box: true, credential: true },
  untrusted: false,
  repos: [{ repo: "other/repo", credentialId: "cred-b" }],
  defaultCredentialId: "cred-b",
  ...o,
});

let server: Server;
let base: string;
let broker: CredentialBroker;

function ask(
  token: string | null,
  body: string,
  o: { method?: string; url?: string } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      `${o.url ?? base}${BROKER_PATH}`,
      {
        method: o.method ?? "POST",
        headers: {
          "content-type": "text/plain",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let out = "";
        res.on("data", (c: Buffer) => (out += c.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: out }));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

const git = (path?: string, host = "github.com") =>
  `protocol=https\nhost=${host}\n${path !== undefined ? `path=${path}\n` : ""}\n`;

beforeAll(async () => {
  server = createServer((req, res) => void broker.handle(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
afterEach(() => {
  failLend = false;
  // The token never reaches a log line or an audit row, whatever the test did.
  const seen = log.text() + JSON.stringify(audits);
  expect(seen).not.toContain(FAKE_A);
  expect(seen).not.toContain(FAKE_B);
});

describe("credential broker", () => {
  it("lends the folder's token in git's credential format, and audits the first lend", async () => {
    broker = makeBroker();
    const issued = broker.issue(grantA())!;
    expect(issued.token).toMatch(/^[0-9a-f]{64}$/);
    audits.length = 0;
    const first = await ask(issued.token, git("polvera/polvo.git"));
    expect(first).toEqual({
      status: 200,
      body: `username=x-access-token\npassword=${FAKE_A}\n`,
    });
    expect((await ask(issued.token, git("/Polvera/Polvo"))).status).toBe(200);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.space).toBe(SPACE_A.id);
    expect(audits[0]!.row).toMatchObject({
      action: BROKER_AUDIT_ACTION,
      actor: { kind: "agent", ref: "agent-a" },
      target: "run-a",
      detail: { host: "github.com", repository: "polvera/polvo" },
    });
    expect(log.entries.filter((e) => e.msg === "credential lent")).toHaveLength(2);
    issued.revoke();
  });

  it("lends the default credential to a request with no path (the gh shim in a scratch run)", async () => {
    broker = makeBroker();
    const issued = broker.issue(grantB())!;
    const res = await ask(issued.token, git(undefined, "api.github.com"));
    expect(res.status).toBe(200);
    expect(res.body).toContain(`password=${FAKE_B}`);
    const noDefault = broker.issue(grantA({ runId: "run-a2" }))!;
    expect((await ask(noDefault.token, git(undefined, "api.github.com"))).status).toBe(403);
    issued.revoke();
    noDefault.revoke();
  });

  it("never lends another space's credential", async () => {
    broker = makeBroker();
    const a = broker.issue(grantA())!;
    const b = broker.issue(grantB())!;
    // B's token asking for A's repository: not one of B's folders.
    const cross = await ask(b.token, git("polvera/polvo.git"));
    expect(cross.status).toBe(403);
    expect(cross.body).not.toContain(FAKE_A);
    // B's default is B's own credential, never A's.
    const own = await ask(b.token, git(undefined));
    expect(own.body).toContain(FAKE_B);
    expect(own.body).not.toContain(FAKE_A);
    // A grant that names another space's credential id finds nothing in its own space.
    const forged = broker.issue(grantB({ runId: "run-b2", defaultCredentialId: "cred-a" }))!;
    const res = await ask(forged.token, git(undefined));
    expect(res.status).toBe(503);
    expect(res.body).not.toContain(FAKE_A);
    for (const t of [a, b, forged]) t.revoke();
  });

  it("refuses a revoked token, a run's tokens after revokeRun, and an unknown token", async () => {
    broker = makeBroker();
    const one = broker.issue(grantA())!;
    one.revoke();
    expect(await ask(one.token, git("polvera/polvo"))).toEqual({
      status: 401,
      body: "error=unauthorized\n",
    });
    const two = broker.issue(grantA())!;
    const three = broker.issue(grantA())!;
    broker.revokeRun("run-a");
    expect((await ask(two.token, git("polvera/polvo"))).status).toBe(401);
    expect((await ask(three.token, git("polvera/polvo"))).status).toBe(401);
    expect(broker.size).toBe(0);
    expect((await ask(randomBytes(32).toString("hex"), git("polvera/polvo"))).status).toBe(401);
    expect((await ask("short", git("polvera/polvo"))).status).toBe(401);
    expect((await ask(null, git("polvera/polvo"))).status).toBe(401);
  });

  it("issues nothing to an untrusted run or a run without the credential grant", async () => {
    broker = makeBroker();
    expect(broker.issue(grantA({ untrusted: true }))).toBeNull();
    expect(broker.issue(grantA({ computer: { box: true, credential: false } }))).toBeNull();
    expect(broker.issue(grantA({ computer: { box: false, credential: true } }))).toBeNull();
    expect(broker.issue(grantA({ computer: null }))).toBeNull();
    expect(broker.issue(grantA({ computer: undefined }))).toBeNull();
    expect(broker.size).toBe(0);
  });

  it("refuses hosts other than github.com and api.github.com, and non-https asks", async () => {
    broker = makeBroker();
    const t = broker.issue(grantA())!;
    for (const host of ["gitlab.com", "github.com.evil.example", "evil.example", "gist.github.com"]) {
      const res = await ask(t.token, git("polvera/polvo", host));
      expect(res.status).toBe(403);
      expect(res.body).not.toContain(FAKE_A);
    }
    expect((await ask(t.token, "protocol=http\nhost=github.com\npath=polvera/polvo\n")).status).toBe(
      400,
    );
    expect((await ask(t.token, "protocol=https\n")).status).toBe(400);
    expect((await ask(t.token, git("../etc/passwd"))).status).toBe(400);
    expect((await ask(t.token, git("a/b/c"))).status).toBe(400);
    expect((await ask(t.token, git("polvera/polvo"), { method: "GET" })).status).toBe(405);
    t.revoke();
  });

  it("honours the credential's own host list, and never lends a user name and password (M2)", async () => {
    broker = makeBroker();
    const t = broker.issue(
      grantA({
        repos: [
          { repo: "polvera/web", credentialId: "cred-a-web" },
          { repo: "polvera/basic", credentialId: "cred-a-basic" },
        ],
      }),
    )!;
    expect((await ask(t.token, git("polvera/web", "github.com"))).status).toBe(200);
    const off = await ask(t.token, git("polvera/web", "api.github.com"));
    expect(off).toEqual({ status: 403, body: "error=the credential is not allowed for this host\n" });
    const basic = await ask(t.token, git("polvera/basic"));
    expect(basic).toEqual({ status: 403, body: "error=this credential cannot be lent\n" });
    expect(log.entries.some((e) => e.msg === "broker refused a credential")).toBe(true);
    t.revoke();
  });

  it("an oversized body: 413 and the connection closed; a slow one: 408 (m2)", async () => {
    broker = makeBroker(undefined, 200);
    const t = broker.issue(grantA())!;
    const big = await ask(t.token, "x".repeat(5000));
    expect(big.status).toBe(413);
    // A body that never ends: answered when the timeout passes, not held open.
    const slow = await new Promise<number>((resolve, reject) => {
      const req = request(`${base}${BROKER_PATH}`, {
        method: "POST",
        headers: { authorization: `Bearer ${t.token}`, "content-length": "100" },
      }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.write("protocol=https\n");
    });
    expect(slow).toBe(408);
    t.revoke();
  });

  it("checks the bearer before reading the body (m2)", async () => {
    broker = makeBroker();
    // An unknown bearer with an oversized body: 401 on the header alone, not 413.
    const res = await ask("0".repeat(64), "x".repeat(5000));
    expect(res.status).toBe(401);
  });

  it("caps lends per run", async () => {
    broker = makeBroker(2);
    const t = broker.issue(grantA())!;
    expect((await ask(t.token, git("polvera/polvo"))).status).toBe(200);
    expect((await ask(t.token, git("polvera/polvo"))).status).toBe(200);
    const capped = await ask(t.token, git("polvera/polvo"));
    expect(capped.status).toBe(429);
    expect(capped.body).not.toContain(FAKE_A);
    // Another run is counted on its own.
    const other = broker.issue(grantA({ runId: "run-a3" }))!;
    expect((await ask(other.token, git("polvera/polvo"))).status).toBe(200);
    t.revoke();
    other.revoke();
  });

  it("keeps the token out of a failed lend's answer and log", async () => {
    broker = makeBroker();
    const t = broker.issue(grantA())!;
    failLend = true;
    const res = await ask(t.token, git("polvera/polvo"));
    expect(res).toEqual({ status: 503, body: "error=the credential could not be lent\n" });
    expect(log.entries.some((e) => e.msg === "broker lend failed")).toBe(true);
    t.revoke();
  });

  it("is served on the tool proxy's listener when mounted, and 404 when not", async () => {
    const b = makeBroker();
    const deps = {
      host: "127.0.0.1",
      port: 0,
      scopes: new ScopeRegistry(),
      redactor: { redactError: (e: unknown) => String(e) },
      log,
    } as unknown as ToolProxyDeps;
    const mounted = createToolProxy({ ...deps, broker: b });
    const bare = createToolProxy(deps);
    const m = await mounted.listen();
    const n = await bare.listen();
    try {
      const t = b.issue(grantA())!;
      const ok = await ask(t.token, git("polvera/polvo"), { url: `http://${m.host}:${m.port}` });
      expect(ok.status).toBe(200);
      const none = await ask(t.token, git("polvera/polvo"), { url: `http://${n.host}:${n.port}` });
      expect(none.status).toBe(404);
      expect(none.body).not.toContain(FAKE_A);
      t.revoke();
    } finally {
      await mounted.close();
      await bare.close();
    }
  });
});

describe("broker helpers", () => {
  it("reads owner/repo from git's path", () => {
    expect(repoOfPath("Polvera/Polvo.git")).toBe("polvera/polvo");
    expect(repoOfPath("/a/b/")).toBe("a/b");
    expect(repoOfPath("a")).toBeNull();
    expect(repoOfPath("../b")).toBeNull();
    expect(repoOfPath("a/b/info/refs")).toBeNull();
  });

  it("writes the token file 0600 and refuses one that exists", async () => {
    const dir = await mkdtemp(join(tmpdir(), "polvo-broker-"));
    try {
      const file = join(dir, "broker-token");
      const token = randomBytes(32).toString("hex");
      await writeBrokerTokenFile(file, token);
      expect(await readFile(file, "utf8")).toBe(token);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      await expect(writeBrokerTokenFile(file, token)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
