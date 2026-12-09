// #485: with isolation on, a run's network goes through the egress proxy, and its env carries the
// grant's token in the proxy URL (`HTTPS_PROXY` and the three others, `buildHarnessEnv`). That
// token is for the run's commands. It must never be the run's polvo tool token (`req.mcp.token`),
// which only the harness's own MCP client may hold (docs/security.md lists them apart): a pi run
// is refused when any value of its env carries it.
//
// The engine runs as POLVO_ISOLATION=sandcrab (or users) makes it: isolation "users", the space's
// run user and a real egress proxy. The launcher runs what is meant for the run user as this
// test's own user (`createFakeLauncher`): no second uid here.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { updateSpace } from "@polvo/db";
import { createFakeHarness, createFakeLauncher, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import type { RunRequest } from "@polvo/kernel";
import { bindLauncher } from "@polvo/kernel/harness";

import { createEgressProxy } from "../../src/index.js";
import { createRunEnvGuard } from "../../src/runs/autonomy.js";
import type { EgressProxy } from "../../src/index.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const RUN_UID = process.getuid!();
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"];

describe.skipIf(!reachable)("a run's egress token (#485)", () => {
  let db: TestDb;
  let t: TestEngine;
  let egress: EgressProxy;
  /** Each grant and revoke the engine asked of the egress proxy, in order. */
  const asked: string[] = [];
  let harness: FakeHarness;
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
        return real.grant(token, policy);
      },
      revoke: (token) => {
        asked.push(`revoke ${token}`);
        real.revoke(token);
      },
    };
    harness = createFakeHarness({ id: "egress-token", capabilities: { tools: true } });
    const launcher = createFakeLauncher();
    unbind = bindLauncher(launcher);
    t = await startEngine({
      space,
      harnesses: [harness],
      egress,
      launcher,
      runEnvGuard: createRunEnvGuard({
        sweep: {
          stop: () => Promise.resolve(true),
          engineUid: RUN_UID + 1,
          pool: { first: RUN_UID, last: RUN_UID },
        },
      }),
      config: { isolation: "users" },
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
  });
});
