// The host runs GitHub. The run gets a broker token, never the GitHub token.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SpaceRef } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";

import {
  BROKER_AUDIT_ACTION,
  createCredentialBroker,
  decideGh,
  decideRefUpdate,
  withHead,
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

/** GitHub's smart-HTTP ref advertisement for a repository with no refs. */
const EMPTY_RECEIVE_ADVERT = Buffer.concat([
  pkt("# service=git-receive-pack"),
  Buffer.from("0000"),
  pkt(`${Z} capabilities^{}\0report-status delete-refs ofs-delta`),
  Buffer.from("0000"),
]);

/** Real git, async: the broker answers in this process. */
function git(cwd: string, args: string[]): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("git", args, {
      cwd,
      env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "/bin/false" },
    });
    let stderr = "";
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    child.on("close", (code) => resolve({ code, stderr }));
  });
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
      if (input.search.includes("service=git-receive-pack"))
        return Promise.resolve({
          status: 200,
          headers: { "content-type": "application/x-git-receive-pack-advertisement" },
          body: EMPTY_RECEIVE_ADVERT,
        });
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

  it("real git asks for the broker credential and pushes through the proxy (#573)", async () => {
    broker = makeBroker();
    const issued = broker.issue(grant())!;
    const dir = mkdtempSync(join(tmpdir(), "polvo-broker-git-"));
    try {
      const setup = (...args: string[]) => spawnSync("git", args, { cwd: dir, env: { PATH: process.env.PATH, HOME: dir } });
      setup("init", "-q");
      setup("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "inert");
      // The run's settings (packages/kernel/src/harness/env.ts), with a helper that answers as git-credential-polvo does.
      const pushed = await git(dir, [
        "-c", `url.${base}/git/github.com/.insteadOf=https://github.com/`,
        "-c", "protocol.http.allow=always",
        "-c", "credential.helper=",
        "-c", `credential.helper=!f() { echo username=x-polvo-broker; echo password=${issued.token}; }; f`,
        "-c", "credential.useHttpPath=true",
        "push", "--dry-run", "https://github.com/Polvera/Polvo.git", "HEAD:refs/heads/polvo/probe",
      ]);
      expect(pushed.stderr).not.toMatch(/Authentication failed|askpass|terminal prompts/);
      expect(pushed.code).toBe(0);
      expect(upstreamTokens).toEqual([FAKE]);
    } finally {
      issued.revoke();
      rmSync(dir, { recursive: true, force: true });
    }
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

  it("does not send a push it cannot read, in either switch position", async () => {
    for (const protect of [true, false]) {
      calls = 0;
      broker = makeBroker({ protect });
      const issued = broker.issue(grant())!;
      const res = await hit(issued.token, RECEIVE, { method: "POST", body: Buffer.from("not a pack") });
      expect(res.status).toBe(403);
      expect(res.body).toMatch(/could not read this push/);
      expect(calls).toBe(0);
      const check = await hit(issued.token, "/broker/push-check", { method: "POST", body: "only two\n" });
      expect(check.status).toBe(403);
      issued.revoke();
    }
  });

  it("reads past a shallow clone's lines, and still checks the commands after them", async () => {
    const child = { prNumber: 12, prBranch: "polvo/fix", ownBranches: [], refused: null };
    broker = makeBroker({ protect: false, child });
    const issued = broker.issue(grant({ child }))!;
    const shallow = (ref: string) =>
      Buffer.concat([pkt(`shallow ${A}`), pkt(`${Z} ${A} ${ref}`), Buffer.from("0000")]);
    const other = await hit(issued.token, RECEIVE, { method: "POST", body: shallow("refs/heads/main") });
    expect(other.status).toBe(403);
    expect(calls).toBe(0);
    const own = await hit(issued.token, RECEIVE, { method: "POST", body: shallow("refs/heads/polvo/fix") });
    expect(own.status).toBe(200);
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

  it("tells host gh a granted repository and a checked branch, never a path", async () => {
    const seen: { repo: string | null; branch: string | null; args: string[] }[] = [];
    broker = createCredentialBroker({
      lend,
      audit: { record: () => Promise.resolve() },
      redactor: { redactError: () => "" },
      log,
      runGh: (input) => {
        seen.push({ repo: input.repo, branch: input.branch, args: input.args });
        return Promise.resolve({ code: 0, stdout: "", stderr: "" });
      },
    });
    const issued = broker.issue(grant())!;
    const ask = (body: object) => hit(issued.token, "/broker/gh", { method: "POST", body: JSON.stringify(body) });
    await ask({ args: ["pr", "create", "--title", "t"], repo: "polvera/polvo", branch: "polvo/x" });
    await ask({ args: ["pr", "view"], repo: "someone/else", branch: "a\n[core]" });
    await ask({ args: ["pr", "view"], branch: "../../etc" });
    expect(seen).toEqual([
      { repo: "Polvera/Polvo", branch: "polvo/x", args: ["pr", "create", "--title", "t", "--head", "polvo/x"] },
      { repo: "Polvera/Polvo", branch: null, args: ["pr", "view"] },
      { repo: "Polvera/Polvo", branch: null, args: ["pr", "view"] },
    ]);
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

  it("reads gh api's method the way gh does", () => {
    // Fields without -X are a POST.
    expect(decideGh(["api", "repos/o/r/actions/workflows/1/dispatches", "-f", "ref=main"], policy(false)).ok).toBe(false);
    expect(decideGh(["api", "repos/o/r/dispatches", "--input", "-"], policy(false), "{}").ok).toBe(false);
    for (const m of [["-XPUT"], ["-X=PUT"], ["-iXPUT"], ["--method=put"], ["-i", "-X", "PUT"]]) {
      expect(decideGh(["api", ...m, "repos/o/r/pulls/3/merge"], policy(true)).ok, m.join(" ")).toBe(false);
    }
    expect(decideGh(["api", "repos/o/r/pulls/3/merge"], policy(true)).ok).toBe(true);
  });

  it("the switch covers every API path to a production branch", () => {
    const merge = "mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }";
    expect(decideGh(["api", "graphql", "-f", `query=${merge}`], policy(true)).ok).toBe(false);
    expect(decideGh(["api", "graphql", "-f", `query=${merge}`], policy(false)).ok).toBe(true);
    expect(decideGh(["api", "graphql", "--input", "-"], policy(true), JSON.stringify({ query: merge })).ok).toBe(false);
    const commit = "mutation { createCommitOnBranch(input: {}) { commit { oid } } }";
    expect(decideGh(["api", "graphql", "-F", `query=${commit}`], policy(true)).ok).toBe(false);
    expect(decideGh(["api", "graphql", "-f", "query=query { viewer { login } }"], policy(true)).ok).toBe(true);
    expect(decideGh(["api", "-X", "POST", "repos/o/r/merges", "-f", "base=main", "-f", "head=x"], policy(true)).ok).toBe(false);
    expect(decideGh(["api", "-X", "PUT", "repos/o/r/contents/a.txt", "-f", "message=m"], policy(true)).ok).toBe(false);
    expect(decideGh(["api", "-X", "PUT", "repos/o/r/contents/a.txt", "-f", "branch=main"], policy(true)).ok).toBe(false);
    expect(decideGh(["api", "-X", "PUT", "repos/o/r/contents/a.txt", "-f", "branch=polvo/x"], policy(true)).ok).toBe(true);
    expect(decideGh(["api", "-X", "PUT", "repos/o/r/contents/a.txt", "-f", "message=m"], policy(false)).ok).toBe(true);
    expect(decideGh(["api", "-X", "POST", "repos/o/r/git/refs", "-f", "ref=refs/tags/v1", "-f", "sha=a"], policy(false)).ok).toBe(false);
    expect(decideGh(["api", "-X", "DELETE", "repos/o/r/git/refs/heads/topic"], policy(false)).ok).toBe(false);
  });

  it("a pull-request child's grant holds for gh too, in both switch positions", () => {
    const child = { prNumber: 4, prBranch: "polvo/fix", ownBranches: [], refused: null };
    for (const on of [true, false]) {
      const p = policy(on, { child });
      expect(decideGh(["api", "-X", "PATCH", "repos/o/r/git/refs/heads/other", "-F", "force=true"], p).ok).toBe(false);
      expect(decideGh(["api", "-X", "PATCH", "repos/o/r/git/refs/heads/polvo/fix", "-f", "sha=a"], p).ok).toBe(true);
      expect(decideGh(["pr", "merge", "4"], p).ok).toBe(false);
      expect(decideGh(["api", "-X", "PUT", "repos/o/r/pulls/4/merge"], p).ok).toBe(false);
      expect(decideGh(["api", "-X", "PUT", "repos/o/r/contents/a", "-f", "branch=other"], p).ok).toBe(false);
    }
  });

  it("host gh reads and writes no host file, and opens no shell", () => {
    const off = policy(false);
    for (const args of [
      ["api", "repos/o/r/issues", "-F", "body=@/proc/self/environ"],
      ["api", "repos/o/r/issues", "--field=body=@/etc/passwd"],
      ["api", "repos/o/r/issues", "-Fbody=@/etc/passwd"],
      ["api", "repos/o/r/issues", "--input", "/var/lib/polvo/db.sqlite"],
      ["issue", "create", "--title", "t", "--body-file", "/etc/passwd"],
      ["issue", "create", "--title", "t", "--body-file=/etc/passwd"],
      ["pr", "comment", "3", "-F", "/etc/passwd"],
      ["pr", "comment", "3", "-wF/etc/passwd"],
      ["issue", "create", "--recover", "/tmp/x.json"],
      ["run", "download", "1", "-D", "/opt/polvo-harness"],
      ["release", "download", "v1", "-O", "/opt/x"],
      ["release", "create", "v1", "/etc/passwd"],
      ["repo", "clone", "o/r", "/opt/x"],
      ["pr", "checkout", "3"],
      ["codespace", "ssh"],
      ["cs", "cp", "a", "b"],
      ["extension", "install", "o/gh-x"],
      ["alias", "set", "x", "!sh"],
      ["config", "set", "editor", "vi"],
      ["auth", "status", "-t"],
      ["auth", "setup-git"],
      ["api", "--hostname", "evil.example", "user"],
      ["api", "https://evil.example/x"],
      ["api", "repos/o/r/actions/secrets"],
    ]) {
      expect(decideGh(args, off).ok, args.join(" ")).toBe(false);
    }
    for (const args of [
      ["api", "repos/o/r/issues", "-F", "body=@-"],
      ["api", "graphql", "--input", "-"],
      ["issue", "create", "--title", "t", "--body-file", "-"],
      ["pr", "comment", "3", "-F", "-"],
      ["pr", "create", "--title", "t", "--body=from a file"],
      ["api", "repos/o/r/issues", "--raw-field=body=@not a file"],
      ["api", "repos/o/secrets/issues"],
      ["api", "https://api.github.com/repos/o/r"],
      ["auth", "status"],
      ["pr", "view"],
      ["run", "view", "1", "--log"],
      ["release", "list"],
      ["repo", "view"],
      ["--version"],
    ]) {
      expect(decideGh(args, off).ok, args.join(" ")).toBe(true);
    }
  });

  it("adds the run's branch as --head to pr create, and only there", () => {
    expect(withHead(["pr", "create", "--fill"], "polvo/x")).toEqual(["pr", "create", "--fill", "--head", "polvo/x"]);
    expect(withHead(["pr", "create", "-H", "polvo/y"], "polvo/x")).toEqual(["pr", "create", "-H", "polvo/y"]);
    expect(withHead(["pr", "create", "--head=polvo/y"], "polvo/x")).toEqual(["pr", "create", "--head=polvo/y"]);
    expect(withHead(["pr", "view"], "polvo/x")).toEqual(["pr", "view"]);
    expect(withHead(["pr", "create"], null)).toEqual(["pr", "create"]);
  });
});
