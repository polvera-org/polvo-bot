// #485: a pi run on a server with isolation on (POLVO_ISOLATION=sandcrab or users, both "users" to
// the engine) was refused before it started: "A secret would have reached pi's environment". The
// engine gave the egress proxy the run's polvo tool token, and the proxy URL carries it in
// HTTPS_PROXY (and HTTP_PROXY, https_proxy, http_proxy), so pi's own guard found the MCP token in
// its env. The run shape is the owner's: pi with an OpenRouter key pasted on its page, an OpenRouter
// key granted to the agent through Keys & logins, polvo's tools on, the egress proxy running.
//
// What is real: the engine (isolation "users", the egress proxy, the model and credential proxies,
// the env), the pi harness built as the plugin builds it, and polvo's gate as written to the run,
// loaded by the scripted pi (`fake-pi.mjs`). The launcher runs what is meant for the run user as
// this test's own user (no second uid here), and the guard's sweep stands in for the host's. No
// model and no provider is reached; every key is a fake.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { setAgentCredentials, updateSpace } from "@polvo/db";
import type { Harness, RunRequest } from "@polvo/kernel";
import { bindLauncher } from "@polvo/kernel/harness";
import { createFakeLauncher, createMemoryLogger } from "@polvo/kernel/testing";
import { createPiHarness, fixedAuth } from "@polvo/plugin-pi";

import { createEgressProxy } from "../../../packages/engine/src/index.js";
import type { EgressProxy } from "../../../packages/engine/src/index.js";
import { createRunEnvGuard } from "../../../packages/engine/src/runs/autonomy.js";
import { owner, startEngine } from "../../../packages/engine/test/support/engine.js";
import type { TestEngine } from "../../../packages/engine/test/support/engine.js";
import { openTestDb, postgresReachable } from "../../../packages/engine/test/support/safety-db.js";
import type { TestDb } from "../../../packages/engine/test/support/safety-db.js";

const reachable = await postgresReachable();

const FAKE_PI = fileURLToPath(new URL("../../../packages/plugins/pi/test/fake-pi.mjs", import.meta.url));
// Fake keys: never a real one in a test.
const PI_KEY = "fake-openrouter-pi-485-key-7c1e9a3b5d";
const GRANTED_KEY = "fake-openrouter-granted-485-2b8d6f4a1c";
const RUN_UID = process.getuid!();
const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"];

const records = mkdtempSync(join(tmpdir(), "polvo-pi-485-"));
let n = 0;

/** What the fake pi recorded: the env it was started with, and its commands' env once the gate loaded. */
function seen(file: string): { env: Record<string, string>; commandEnv: Record<string, string> } {
  const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  const env = lines.find((l) => "env" in l)?.env as Record<string, string>;
  const loaded = lines.find((l) => "loaded" in l)?.loaded as { commandEnv: Record<string, string> };
  return { env, commandEnv: loaded.commandEnv };
}

describe.skipIf(!reachable)("pi on a server with isolation on (#485)", () => {
  let db: TestDb;
  let t: TestEngine;
  let egress: EgressProxy;
  let unbind = () => {};
  const recordOf = new Map<string, string>();
  const reqOf = new Map<string, RunRequest>();

  beforeAll(async () => {
    db = await openTestDb();
    const space = await db.space();
    await updateSpace(space.id, { harnessUid: RUN_UID, harnessGid: process.getgid!() });
    const launcher = createFakeLauncher();
    unbind = bindLauncher(launcher);
    egress = createEgressProxy();
    await egress.listen();
    const pi = createPiHarness({
      bin: FAKE_PI,
      node: process.execPath,
      provider: "openrouter",
      auth: fixedAuth({ kind: "key", provider: "openrouter", value: PI_KEY }),
      approvals: "ask",
      permissions: { ask: () => Promise.resolve({ allow: false, message: "No." }), allowed: () => undefined },
      space,
      log: createMemoryLogger(),
      settleMs: 300,
    });
    // The fake's record file, added to the env the engine built.
    const recorded = (req: RunRequest): RunRequest => {
      const file = join(records, `run-${++n}.jsonl`);
      recordOf.set(req.runId, file);
      reqOf.set(req.runId, req);
      return { ...req, env: { ...req.env, FAKE_PI_RECORD: file } };
    };
    const harness: Harness = new Proxy(pi, {
      get(target, key, receiver) {
        if (key === "start") return (req: RunRequest) => target.start(recorded(req));
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    t = await startEngine({
      space,
      harnesses: [harness],
      secrets: [PI_KEY, GRANTED_KEY],
      credentialUpstreamUrl: "http://127.0.0.1:9",
      egress,
      launcher,
      runEnvGuard: createRunEnvGuard({
        sweep: { stop: () => Promise.resolve(true), engineUid: RUN_UID + 1, pool: { first: RUN_UID, last: RUN_UID } },
      }),
      config: { isolation: "users" },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await egress?.close();
    unbind();
    await db?.cleanup();
    rmSync(records, { recursive: true, force: true });
  });

  it("the run starts; pi and its commands get the network grant, never polvo's tool token or a key", async () => {
    const agent = await t.agent();
    const granted = await t.credentials.create(t.space, {
      label: "Team OpenRouter",
      allowedHosts: ["openrouter.ai"],
      secret: { type: "api_key", value: GRANTED_KEY },
    });
    await setAgentCredentials(t.space, agent.id, [granted.id]);
    const ref = await t.engine.threads.open(t.space, agent.id);
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "Look around.", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`not started: ${JSON.stringify(sent)}`);
    const outcome = await t.done(sent.runId, 30_000);
    expect(outcome.state, JSON.stringify((await t.events(sent.runId)).slice(-3))).toBe("succeeded");

    const req = reqOf.get(sent.runId)!;
    const mcpToken = req.mcp!.token;
    expect(mcpToken).toMatch(/^[0-9a-f]{64}$/);
    expect(req.modelProxy?.token).toMatch(/^polvo-run-[0-9a-f]{64}$/);
    const { env, commandEnv } = seen(recordOf.get(sent.runId)!);
    // The network grant reaches pi's commands: they need it for anything outside.
    for (const v of PROXY_VARS) {
      expect(new URL(env[v]!).password, v).toMatch(/^[0-9a-f]{64}$/);
      expect(commandEnv[v], v).toBe(env[v]);
    }
    // The granted key through the credential proxy (#417): its per-run token, never the key.
    expect(commandEnv.OPENROUTER_API_KEY).toMatch(/^polvo-cred-[0-9a-f]{64}$/);
    // Nothing that is pi's alone or polvo's: not the tool token, the model proxy's token or a key.
    for (const [what, values] of [["pi's env", env], ["its commands' env", commandEnv]] as const) {
      const all = Object.values(values).join("\n");
      for (const secret of [mcpToken, req.modelProxy!.token, PI_KEY, GRANTED_KEY])
        expect(all.includes(secret), `${what}: ${secret.slice(0, 12)}…`).toBe(false);
    }
  });
});
