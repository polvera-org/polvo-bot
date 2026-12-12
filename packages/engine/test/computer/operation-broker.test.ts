// The host runs GitHub. The run gets a broker token, never the GitHub token.
import { randomBytes } from "node:crypto";
import { createServer, request, type Server } from "node:http";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SpaceRef } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";

import {
  BROKER_AUDIT_ACTION,
  createCredentialBroker,
  decideGh,
  decideRefUpdate,
} from "../../src/computer/index.js";
import type { BrokerGrant, CredentialBroker } from "../../src/computer/index.js";
import type { AuditRow } from "../../src/audit/index.js";
import type { LentToken } from "../../src/secrets/index.js";
import type { PushPolicyInput } from "../../src/computer/push-policy.js";

const SPACE = { id: "space-a", schemaName: "space_a" } as SpaceRef;
const FAKE = `fake-gh-${randomBytes(8).toString("hex")}`;
const A = "a".repeat(40);
const Z = "0".repeat(40);

const log = createMemoryLogger();
const audits: { space: string; row: AuditRow }[] = [];
const upstreamTokens: string[] = [];
const ghTokens: string[] = [];
let calls = 0;

const policy = (on: boolean, extra: Partial<PushPolicyInput> = {}): PushPolicyInput => ({
  protectProduction: on,
  protectedBranches: [],
  baseBranches: [],
  child: null,
  ...extra,
});

function pkt(payload: string): Buffer {
  const line = Buffer.from(`${payload}\n`);
  return Buffer.concat([Buffer.from((line.length + 4).toString(16).padStart(4, "0")), line]);
}

function receive(ref: string): Buffer {
  return Buffer.concat([pkt(`${Z} ${A} ${ref}`), Buffer.from("0000")]);
}

const lend = async (
  _space: Pick<SpaceRef, "id">,
  id: string,
  _host: string,
  fn: (l: LentToken) => Promise<void>,
): Promise<void> => {
  if (id !== "cred-a") throw new Error("missing");
  await fn({ username: "x-access-token", token: FAKE });
};

function makeBroker(o: { protect?: boolean; max?: number; child?: BrokerGrant["child"] } = {}): CredentialBroker {
  return createCredentialBroker({
    lend,
    audit: {
      record: (space, row) => {
        audits.push({ space: space.id, row });
        return Promise.resolve();
      },
    },
    redactor: { redactError: (err) => String(err instanceof Error ? err.message : err).replaceAll(FAKE, "[REDACTED]") },
    log,
    protectProduction: () => Promise.resolve(o.protect !== false),
    ...(o.max ? { maxLendsPerRun: o.max } : {}),
    gitUpstream: (input) => {
      calls += 1;
      upstreamTokens.push(input.token);
      return Promise.resolve({
        status: 200,
        headers: { "content-type": "text/plain" },
        body: Buffer.from(`saw ${input.token}\n`),
      });
    },
    runGh: (input) => {
      calls += 1;
      ghTokens.push(input.token);
      return Promise.resolve({
        code: 0,
        stdout: `ran ${input.args.join(" ")} ${input.token}\n`,
        stderr: "",
      });
    },
  });
}

const grant = (o: Partial<BrokerGrant> = {}): BrokerGrant => ({
  space: SPACE,
  runId: "run-a",
  agentId: "agent-a",
  computer: { box: true, credential: true },
  untrusted: false,
  repos: [{ repo: "Polvera/Polvo", credentialId: "cred-a" }],
  defaultCredentialId: "cred-a",
  cwd: "/work",
  ...o,
});

let server: Server;
let base: string;
let broker: CredentialBroker;

function hit(
  token: string,
  path: string,
  o: { method?: string; body?: Buffer | string } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      `${base}${path}`,
      {
        method: o.method ?? "GET",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    req.end(o.body);
  });
}

beforeAll(async () => {
  server = createServer((req, res) => void broker.handle(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());
afterEach(() => {
  const blob = JSON.stringify(log.entries) + JSON.stringify(audits);
  expect(blob).not.toContain(FAKE);
  log.entries.length = 0;
  audits.length = 0;
  upstreamTokens.length = 0;
  ghTokens.length = 0;
  calls = 0;
});

const INFO = "/git/github.com/Polvera/Polvo.git/info/refs?service=git-upload-pack";
const RECEIVE = "/git/github.com/Polvera/Polvo.git/git-receive-pack";

describe("git proxy and gh host", () => {
  it("fetches through the host and redacts the token from the answer", async () => {
    broker = makeBroker();
    const issued = broker.issue(grant())!;
    const res = await hit(issued.token, INFO);
    expect(res.status).toBe(200);
    expect(upstreamTokens).toEqual([FAKE]);
    expect(res.body).not.toContain(FAKE);
    expect(res.body).toContain("*".repeat(FAKE.length));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.row).toMatchObject({
      action: BROKER_AUDIT_ACTION,
      detail: { host: "github.com", repository: "polvera/polvo" },
    });
    expect(log.entries.some((e) => e.msg === "credential used")).toBe(true);
    issued.revoke();
  });

  it("refuses a protected-branch push while protection is on, and sends it when protection is off", async () => {
    broker = makeBroker({ protect: true });
    const on = broker.issue(grant())!;
    const refused = await hit(on.token, RECEIVE, { method: "POST", body: receive("refs/heads/main") });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatch(/production protection is on/);
    expect(calls).toBe(0);
    on.revoke();

    broker = makeBroker({ protect: false });
    const off = broker.issue(grant())!;
    const sent = await hit(off.token, RECEIVE, { method: "POST", body: receive("refs/heads/main") });
    expect(sent.status).toBe(200);
    expect(upstreamTokens).toEqual([FAKE]);
    expect(sent.body).not.toContain(FAKE);
    off.revoke();
  });

  it("does not send a push it cannot read while protection is on", async () => {
    broker = makeBroker({ protect: true });
    const issued = broker.issue(grant())!;
    const res = await hit(issued.token, RECEIVE, { method: "POST", body: Buffer.from("not a pack") });
    expect(res.status).toBe(403);
    expect(res.body).toMatch(/could not read this push/);
    expect(calls).toBe(0);
    issued.revoke();
  });

  it("a pull-request child cannot push another branch, in either switch position", async () => {
    const child = {
      prNumber: 12,
      prBranch: "polvo/fix",
      ownBranches: ["polvo/own"],
      refused: null,
    };
    for (const protect of [true, false]) {
      calls = 0;
      broker = makeBroker({ protect, child });
      const issued = broker.issue(grant({ child }))!;
      const res = await hit(issued.token, RECEIVE, { method: "POST", body: receive("refs/heads/main") });
      expect(res.status).toBe(403);
      expect(res.body).toMatch(/pull request #12/);
      expect(calls).toBe(0);
      const own = await hit(issued.token, RECEIVE, { method: "POST", body: receive("refs/heads/polvo/fix") });
      expect(own.status).toBe(200);
      issued.revoke();
    }
  });

  it("runs gh on the host and redacts the token from the answer", async () => {
    broker = makeBroker({ protect: false });
    const issued = broker.issue(grant())!;
    const res = await hit(issued.token, "/broker/gh", {
      method: "POST",
      body: JSON.stringify({ args: ["pr", "merge", "3"], stdin: "" }),
    });
    expect(res.status).toBe(200);
    expect(ghTokens).toEqual([FAKE]);
    const parsed = JSON.parse(res.body) as { stdout: string };
    expect(parsed.stdout).not.toContain(FAKE);
    expect(parsed.stdout).toContain("pr merge 3");
    issued.revoke();
  });

  it("refuses a merge while protection is on, without running gh", async () => {
    broker = makeBroker({ protect: true });
    const issued = broker.issue(grant())!;
    const res = await hit(issued.token, "/broker/gh", {
      method: "POST",
      body: JSON.stringify({ args: ["pr", "merge", "3"] }),
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatch(/do not merge/);
    expect(calls).toBe(0);
    issued.revoke();
  });

  it("never returns the token from gh auth token", async () => {
    broker = makeBroker({ protect: false });
    const issued = broker.issue(grant())!;
    const res = await hit(issued.token, "/broker/gh", {
      method: "POST",
      body: JSON.stringify({ args: ["auth", "token"] }),
    });
    expect(res.status).toBe(403);
    expect(res.body).toMatch(/token stays on the host/);
    expect(res.body).not.toContain(FAKE);
    expect(calls).toBe(0);
    issued.revoke();
  });

  it("stops lending after the cap, and the next call sees no token", async () => {
    broker = makeBroker({ max: 1 });
    const issued = broker.issue(grant())!;
    expect((await hit(issued.token, INFO)).status).toBe(200);
    const capped = await hit(issued.token, INFO);
    expect(capped.status).toBe(429);
    expect(capped.body).not.toContain(FAKE);
    expect(upstreamTokens).toEqual([FAKE]);
    issued.revoke();
  });
});

describe("ref and gh policy", () => {
  const update = (ref: string) => ({ oldSha: Z, newSha: A, ref });

  it("protects the builtin branches only while the switch is on", () => {
    expect(decideRefUpdate(policy(true), update("refs/heads/main")).ok).toBe(false);
    expect(decideRefUpdate(policy(false), update("refs/heads/main")).ok).toBe(true);
    expect(decideRefUpdate(policy(true), update("refs/heads/polvo/x")).ok).toBe(true);
    expect(decideRefUpdate(policy(true), update("refs/tags/v1")).ok).toBe(false);
    expect(decideRefUpdate(policy(false), update("refs/tags/v1")).ok).toBe(false);
    expect(decideRefUpdate(policy(false), { oldSha: A, newSha: Z, ref: "refs/heads/topic" }).ok).toBe(false);
    expect(decideRefUpdate(policy(false), { oldSha: A, newSha: Z, ref: "refs/heads/polvo/x" }).ok).toBe(true);
  });

  it("adds a folder base branch and a host extra, and does not drop the builtin names", () => {
    const p = policy(true, { baseBranches: ["release"], protectedBranches: ["prod"] });
    expect(decideRefUpdate(p, update("refs/heads/release")).ok).toBe(false);
    expect(decideRefUpdate(p, update("refs/heads/prod")).ok).toBe(false);
    expect(decideRefUpdate(p, update("refs/heads/main")).ok).toBe(false);
    expect(decideRefUpdate(policy(false, { baseBranches: ["release"] }), update("refs/heads/release")).ok).toBe(true);
  });

  it("the switch covers merge and a protected ref write, and leaves secrets refused", () => {
    expect(decideGh(["pr", "merge", "3"], policy(true)).ok).toBe(false);
    expect(decideGh(["pr", "merge", "3"], policy(false)).ok).toBe(true);
    expect(decideGh(["auth", "token"], policy(false)).ok).toBe(false);
    expect(decideGh(["secret", "list"], policy(false)).ok).toBe(false);
    expect(decideGh(["api", "-X", "PATCH", "repos/o/r/git/refs/heads/main"], policy(true)).ok).toBe(false);
    expect(decideGh(["api", "-X", "PATCH", "repos/o/r/git/refs/heads/polvo/x"], policy(true)).ok).toBe(true);
    expect(decideGh(["api", "-X", "POST", "repos/o/r/actions/workflows/1/dispatches"], policy(false)).ok).toBe(false);
  });
});
