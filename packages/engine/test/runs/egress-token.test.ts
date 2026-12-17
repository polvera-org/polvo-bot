// #485: with isolation on, a run's network goes through the egress proxy, and its env carries the
// grant's token in the proxy URL (`HTTPS_PROXY` and the three others, `buildHarnessEnv`). That
// token is for the run's commands. It must never be the run's polvo tool token (`req.mcp.token`),
// which only the harness's own MCP client may hold (docs/security.md lists them apart): a pi run
// is refused when any value of its env carries it. The grant ends with the run however it ends:
// succeeded, failed or cancelled.
//
// The engine runs as POLVO_ISOLATION=sandcrab (or users) makes it: isolation "users", the space's
// run user and a real egress proxy. The launcher runs what is meant for the run user as this
// test's own user (`createFakeLauncher`): no second uid here.
import { execFileSync } from "node:child_process";
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { updateSpace } from "@polvo/db";
import { createFakeHarness, createFakeLauncher, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import type { RunRequest } from "@polvo/kernel";
import { bindLauncher } from "@polvo/kernel/harness";

import { createEgressProxy } from "../../src/index.js";
import { createRunEnvGuard } from "../../src/runs/autonomy.js";
import { trustedHostsLine } from "../../src/runs/instructions.js";
import type { EgressPolicy, EgressProxy, TrustedHost } from "../../src/index.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const RUN_UID = process.getuid!();
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"];

/**
 * The status the real egress proxy gives a CONNECT made with the run's proxy URL, to a port it
 * never opens: 403 while the token is granted (auth passed, port refused), 407 once revoked.
 * Nothing leaves the machine either way.
 */
function connectStatus(proxyUrl: string): Promise<number> {
  const u = new URL(proxyUrl);
  const auth = Buffer.from(
    `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`,
  ).toString("base64");
  return new Promise((resolve, reject) => {
    const req = request({
      host: u.hostname,
      port: Number(u.port),
      method: "CONNECT",
      path: "example.com:1",
      agent: false,
      headers: { host: "example.com:1", "proxy-authorization": `Basic ${auth}` },
    });
    req.on("connect", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode!);
    });
    req.on("error", reject);
    req.end();
  });
}

/** `POLVO_EGRESS_TRUSTED_HOSTS` as the API parsed it (#761). */
const TRUSTED: TrustedHost[] = [
  { host: "10.0.0.5", port: 22 },
  { host: "build.example.com", port: 2222 },
];

describe.skipIf(!reachable)("a run's egress token (#485)", () => {
  let db: TestDb;
  let t: TestEngine;
  let egress: EgressProxy;
  /** Each grant and revoke the engine asked of the egress proxy, in order. */
  const asked: string[] = [];
  /** The policy of each grant. */
  const policies: EgressPolicy[] = [];
  let harness: FakeHarness;
  /** A harness with the untrusted profile, for a run on outside content. */
  let reviewer: FakeHarness;
  let unbind = () => {};

  beforeAll(async () => {
    db = await openTestDb();
    const space = await db.space();
    // The space's run user is this test's own: the launcher runs everything as it, and the run's
    // folders are chowned to it. The guard's sweep stands in for the host's: it finds the user
    // empty, so the space is confirmed clean (on a host the engine's uid is never the run user's).
    await updateSpace(space.id, { harnessUid: RUN_UID, harnessGid: process.getgid!() });
    const real = createEgressProxy();
    await real.listen();
    egress = {
      ...real,
      grant: (token, policy) => {
        asked.push(`grant ${token}`);
        policies.push(policy);
        return real.grant(token, policy);
      },
      revoke: (token) => {
        asked.push(`revoke ${token}`);
        real.revoke(token);
      },
    };
    harness = createFakeHarness({ id: "egress-token", capabilities: { tools: true } });
    reviewer = createFakeHarness({ id: "egress-untrusted", capabilities: { untrusted: true } });
    const launcher = createFakeLauncher();
    unbind = bindLauncher(launcher);
    t = await startEngine({
      space,
      harnesses: [harness, reviewer],
      egress,
      launcher,
      runEnvGuard: createRunEnvGuard({
        sweep: {
          stop: () => Promise.resolve(true),
          engineUid: RUN_UID + 1,
          pool: { first: RUN_UID, last: RUN_UID },
        },
      }),
      config: { isolation: "users", egressTrusted: TRUSTED },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await egress?.close();
    unbind();
    await db?.cleanup();
  });

  it("the run's env carries the egress grant's own token, never the run's tool token", async () => {
    const agent = await t.agent({ harness: harness.id });
    harness.script(fakeScripts.reply("ok"));
    const started = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "Look around.",
      origin: owner(t.ownerId),
    });
    const outcome = await t.done(started.runId);
    expect(outcome.state, JSON.stringify((await t.events(started.runId)).slice(-3))).toBe(
      "succeeded",
    );
    const req: RunRequest = harness.calls.find((c) => c.req.runId === started.runId)!.req;

    const mcpToken = req.mcp?.token;
    expect(mcpToken).toMatch(/^[0-9a-f]{64}$/);
    // The run has its network grant: the proxy URL carries the token granted, revoked at the end.
    const url = new URL(req.env.HTTPS_PROXY!);
    expect(url.username).toBe("polvo");
    const token = decodeURIComponent(url.password);
    expect(asked).toEqual([`grant ${token}`, `revoke ${token}`]);
    for (const v of PROXY_VARS) expect(req.env[v], v).toBe(req.env.HTTPS_PROXY);
    // Not the tool token, in no variable at all.
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(token).not.toBe(mcpToken);
    for (const [k, v] of Object.entries(req.env)) expect(v.includes(mcpToken!), k).toBe(false);
    // The configured trusted hosts ride on the run's own policy (#761).
    expect(policies.find((p) => p.runId === started.runId)?.trusted).toEqual(TRUSTED);
    // And the run's notes name them, with the ssh line through the proxy.
    expect(req.instructions).toContain(trustedHostsLine(TRUSTED));
  });

  /** The egress token in a run's env, and what the engine asked of the proxy for it. */
  function grantOf(req: RunRequest) {
    const token = decodeURIComponent(new URL(req.env.HTTPS_PROXY!).password);
    return { token, asked: asked.filter((a) => a.endsWith(` ${token}`)) };
  }

  it("a failed run's egress grant is revoked", async () => {
    const agent = await t.agent({ harness: harness.id });
    harness.script(fakeScripts.crash());
    const started = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "Look around.",
      origin: owner(t.ownerId),
    });
    expect((await t.done(started.runId)).state).toBe("failed");
    const reqs = harness.calls.filter((c) => c.req.runId === started.runId).map((c) => c.req);
    expect(reqs.length).toBeGreaterThan(0);
    // Every attempt's grant (a fresh-chat retry builds another) ended with the run.
    for (const req of reqs) {
      const { token, asked: mine } = grantOf(req);
      expect(mine).toEqual([`grant ${token}`, `revoke ${token}`]);
      expect(await connectStatus(req.env.HTTPS_PROXY!)).toBe(407);
    }
  });

  it("a cancelled run's egress grant is revoked", async () => {
    const agent = await t.agent({ harness: harness.id });
    harness.script(fakeScripts.hang());
    const started = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "Look around.",
      origin: owner(t.ownerId),
    });
    const req = await until(
      () => harness.calls.find((c) => c.req.runId === started.runId)?.req,
      "the run's request",
    );
    const { token } = grantOf(req);
    // Live while the run works: the proxy takes the token and refuses only the port.
    expect(await connectStatus(req.env.HTTPS_PROXY!)).toBe(403);
    expect(grantOf(req).asked).toEqual([`grant ${token}`]);

    await t.engine.runs.stop(t.space, started.runId, { userId: t.ownerId });
    expect((await t.done(started.runId)).state).toBe("cancelled");
    expect(grantOf(req).asked).toEqual([`grant ${token}`, `revoke ${token}`]);
    expect(await connectStatus(req.env.HTTPS_PROXY!)).toBe(407);
  });

  // #761: the trusted hosts reach the owner's private machines, so only trusted working runs get
  // them. A run on outside content (untrusted profile) and a short ask (a summary) do not.
  it("an untrusted run's grant carries no trusted host, and its notes name none", async () => {
    const agent = await t.agent({ harness: reviewer.id });
    const ws = await t.workspace();
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: ws.sourcePath!,
      encoding: "utf8",
    }).trim();
    reviewer.script(fakeScripts.reply("ok"));
    const started = await t.engine.runs.start(t.space, {
      agentId: agent.id,
      prompt: "Review the change.",
      origin: owner(t.ownerId),
      harness: reviewer.id,
      profile: "untrusted",
      checkout: { workspaceId: ws.id, fetchRef: "refs/heads/main", sha, mode: "read" },
    });
    const outcome = await t.done(started.runId);
    expect(outcome.state, JSON.stringify((await t.events(started.runId)).slice(-3))).toBe(
      "succeeded",
    );
    const policy = policies.find((p) => p.runId === started.runId);
    expect(policy).toBeDefined();
    expect(policy!.trusted ?? []).toEqual([]);
    const req = reviewer.calls.find((c) => c.req.runId === started.runId)!.req;
    expect(req.instructions).not.toContain("ProxyCommand");
  });

  it("a short ask's grant carries no trusted host, and its notes name none", async () => {
    const agent = await t.agent({ harness: harness.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    harness.script(fakeScripts.reply("hi"));
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: "hello",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("expected a run");
    await t.done(sent.runId);
    // The working run before it has them.
    expect(policies.find((p) => p.runId === sent.runId)?.trusted).toEqual(TRUSTED);
    harness.script(fakeScripts.reply("a summary"));
    await t.engine.runs.ask(t.space, sent.sessionId, { prompt: "sum up", ref: "test:ask" });
    const asked = harness.calls.at(-1)!.req;
    expect(asked.runId).not.toBe(sent.runId);
    const policy = policies.find((p) => p.runId === asked.runId);
    expect(policy).toBeDefined();
    expect(policy!.trusted ?? []).toEqual([]);
    expect(asked.instructions).not.toContain("ProxyCommand");
  });
});
