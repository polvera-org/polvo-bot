// Codex and the agent's computer (only for a run the engine's gate let work without asking): a computer run
// keeps the engine's env as it is (HOME the computer's, PATH with the agent's shims first, the
// broker's variables), CODEX_HOME stays the separate state folder, Codex's command environment is
// pinned to pass everything but the API key, with no login shell to reset PATH, the model is
// told to escalate every command from its first attempt, the launch is `/bin/sh` with the adapter
// from the harness root and node from the host. Codex stays in `read-only`; a gate-approved escalation is
// answered allow_once and noted, never asked. Approvals: `ask` is a card; `auto` with a run user
// is allow_once in the base; the plugin always declares `ownLoginAutonomy`, so only the engine's
// gate decides.
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { unasked } from "@polvo/acp";
import { asComputerRun, FAKE_ACP_PATH, fakeAcpRecord, fakeAcpRequest } from "@polvo/acp/testing";
import type { RunRequest } from "@polvo/kernel";
import { AGENT_BIN_DIR } from "@polvo/kernel/harness";
import { collectRun, createMemoryLogger, createTestHost, removeRunDirs } from "@polvo/kernel/testing";

import { codexPlugin, createCodexPlugin } from "../src/plugin.js";
import { CODEX_API_KEY_ENV, CODEX_BASE_CONFIG, CODEX_COMPUTER_CONFIG, CODEX_SANDBOX_NOTE } from "../src/profile.js";
import { API_KEY, PROFILE, SHELL_CALL, harness, permissions, say, shellPermission, tempStateDir } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

/** The fake adapter's folder stands in for `/opt/polvo-harness`. */
const ROOT = dirname(FAKE_ACP_PATH);
const turn = [SHELL_CALL, shellPermission({ expectOption: "allow_once" }), say("Done."), { stop: "end_turn" }];
const request = (over: Partial<RunRequest> = {}) => fakeAcpRequest({ profile: PROFILE, turn, made, request: over });
const launched = (req: RunRequest) => fakeAcpRecord(req)[0] as { env: Record<string, string> };
const optedIn = (p = permissions(false)) => harness({ over: { permissions: p, harnessRoot: ROOT, ownLoginAutonomy: true } });

describe("a computer run on Codex", () => {
  it("gets the engine's env unchanged: the computer's HOME, the shims first, the broker; CODEX_HOME apart", async () => {
    const stateDir = tempStateDir();
    const req = asComputerRun(request({ stateDir }));
    const { events } = await collectRun(await optedIn().start(req));
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    const { env } = launched(req);
    for (const [k, v] of Object.entries(req.env)) expect(env[k], k).toBe(v);
    expect(env.HOME).toBe(req.home);
    expect(env.PATH!.split(":")[0]).toBe(AGENT_BIN_DIR);
    expect(env.POLVO_BROKER_URL).toBeDefined();
    expect(env.CODEX_HOME).toBe(join(stateDir, "codex", "home"));
    expect(env.INITIAL_AGENT_MODE).toBe("read-only");
  });

  it("pins Codex's command environment to everything but the API key, with no secret in it", async () => {
    const req = asComputerRun(request());
    await collectRun(await optedIn().start(req));
    const { env } = launched(req);
    expect(JSON.parse(env.CODEX_CONFIG!)).toEqual(CODEX_COMPUTER_CONFIG);
    expect(CODEX_COMPUTER_CONFIG.shell_environment_policy).toMatchObject({ inherit: "all", ignore_default_excludes: true });
    expect(CODEX_COMPUTER_CONFIG.shell_environment_policy.exclude).toContain(CODEX_API_KEY_ENV);
    expect(env.CODEX_CONFIG).not.toContain(API_KEY);
    // The key travels as before, in its own variable.
    expect(env[CODEX_API_KEY_ENV]).toBe(API_KEY);
  });

  it("keeps the engine's PATH for commands: no login shell, no shell snapshot", async () => {
    const req = asComputerRun(request());
    await collectRun(await optedIn().start(req));
    const config = JSON.parse(launched(req).env.CODEX_CONFIG!) as Record<string, unknown>;
    // A login shell (or its snapshot) runs /etc/profile, which replaces PATH (Debian).
    expect(config.allow_login_shell).toBe(false);
    expect(config.features).toEqual({ shell_snapshot: false });
  });

  it("asks the model to escalate each command at once, and sets no approval policy", async () => {
    const req = asComputerRun(request());
    await collectRun(await optedIn().start(req));
    const config = JSON.parse(launched(req).env.CODEX_CONFIG!) as Record<string, unknown>;
    expect(config.developer_instructions).toBe(CODEX_SANDBOX_NOTE);
    // Every command still reaches the host: no approval policy, sandbox or permission profile.
    expect(Object.keys(config).sort()).toEqual([
      "allow_login_shell",
      "developer_instructions",
      "features",
      "shell_environment_policy",
      "skills",
    ]);
    // The base, plus only the command environment.
    expect(config).toMatchObject(CODEX_BASE_CONFIG);
  });

  it("a standard run keeps its per-run HOME and gets the base config, without the command environment", async () => {
    const req = request();
    await collectRun(await optedIn().start(req));
    const { env } = launched(req);
    expect(env.HOME).toBe(join(req.runDir, "codex-user"));
    expect(JSON.parse(env.CODEX_CONFIG!)).toEqual(CODEX_BASE_CONFIG);
  });

  it("launches `/bin/sh` with node from the host and the adapter from the harness root", async () => {
    const prepared = await optedIn().prepare(asComputerRun(request()));
    expect(prepared.argv[0]).toBe("/bin/sh");
    expect(prepared.argv.slice(-2)).toEqual([process.execPath, FAKE_ACP_PATH]);
    await prepared.cleanup();
  });

  it("an adapter outside the harness root is refused, never retried", async () => {
    const req = asComputerRun(request());
    const { events } = await collectRun(await harness({ over: { ownLoginAutonomy: true } }).start(req));
    expect(events).toEqual([
      { kind: "error", message: expect.stringContaining("/opt/polvo-harness") as unknown, fatal: true, retry: false },
    ]);
  });

  it("stays in read-only; the escalation is allowed once and noted, never asked", async () => {
    const p = permissions(false);
    const req = asComputerRun(request());
    const { events } = await collectRun(await optedIn(p).start(req));
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(fakeAcpRecord(req).filter((m) => m.method === "session/set_mode").map((m) => (m.params as { modeId: string }).modeId)).toEqual(["read-only"]);
    expect(p.asked).toEqual([]);
    expect(p.allowedLog.map((r) => r.toolName)).toEqual(["shell"]);
  });
});

describe("working without asking on the space's own sign-in", () => {
  it("is no plugin setting: the plugin's harness reports it whatever a leftover key in saved settings says", async () => {
    expect(codexPlugin.manifest.settings?.fields.map((f) => f.key)).not.toContain("ownLoginAutonomy");
    for (const config of [{}, { ownLoginAutonomy: "off" }]) {
      const host = await createTestHost({ plugins: [createCodexPlugin()], env: {}, secrets: { codex: {} }, config: { codex: config } });
      try {
        const h = host.registry.harnesses().find((x) => x.value.id === "codex")?.value;
        expect(h?.ownLoginAutonomy).toBe(true);
      } finally {
        await host.dispose();
      }
    }
  });

  it("approvals on automatic says every agent then works without asking and can copy the sign-in", () => {
    const help = codexPlugin.manifest.settings?.fields.find((f) => f.key === "approvals")?.help ?? "";
    expect(help).toMatch(/Auto: every agent on Codex works without asking, as if its own "Work without asking" switch were on/);
    expect(help).toMatch(/can then read and copy this space's ChatGPT sign-in or the API key saved here/);
  });

  it("the harness reports it: absent without, false when off, true on the space's login or a key", async () => {
    expect(harness().ownLoginAutonomy).toBeUndefined();
    expect(harness({ over: { ownLoginAutonomy: false } }).ownLoginAutonomy).toBe(false);
    const keyed = harness({ over: { ownLoginAutonomy: true } });
    expect(keyed.ownLoginAutonomy).toBe(true);
    await collectRun(await keyed.start(request()));
    expect(keyed.ownLoginAutonomy).toBe(true);
    const space = harness({ auth: { kind: "space" }, over: { ownLoginAutonomy: true } });
    await collectRun(await space.start(request({ stateDir: tempStateDir() })));
    expect(space.ownLoginAutonomy).toBe(true);
  });

  it("a developer's login is not covered: the getter turns false, a gate-approved run is refused", async () => {
    const h = harness({ auth: { kind: "login", home: "/nonexistent-dev-home", user: "dev" }, over: { ownLoginAutonomy: true } });
    const { events } = await collectRun(await h.start(request({ autonomy: true })));
    expect(events).toEqual([
      { kind: "error", message: expect.stringContaining("only on this space's own sign-in or key") as unknown, fatal: true, retry: false },
    ]);
    expect(h.ownLoginAutonomy).toBe(false);
  });
});

describe("approvals on a standard run", () => {
  it("ask, not gate-approved: a card", async () => {
    const p = permissions();
    const { events } = await collectRun(await harness({ over: { permissions: p } }).start(request()));
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(p.asked).toHaveLength(1);
    expect(p.allowedLog).toEqual([]);
  });

  it("gate-approved: allow_once and a notice, never asked", async () => {
    const p = permissions(false);
    const { events } = await collectRun(await harness({ over: { permissions: p } }).start(request({ autonomy: true })));
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(p.asked).toEqual([]);
    expect(p.allowedLog.map((r) => r.toolName)).toEqual(["shell"]);
  });

  it("auto: unasked only for a run with its own non-root user; declared (as the plugin does), only the gate's yes", () => {
    const o = { approvals: "auto" as const, bins: {}, log: createMemoryLogger() };
    const withUser = { ...request(), runAs: { uid: 1500, gid: 1500 } };
    expect(unasked(withUser, o, PROFILE)).toBe(true);
    expect(unasked({ ...request(), runAs: null }, o, PROFILE)).toBe(false);
    expect(unasked(withUser, { ...o, approvals: "ask" }, PROFILE)).toBe(false);
    // Declared: the engine's gate is asked for `auto` (approvalsAskGate), so its answer counts.
    expect(unasked(withUser, { ...o, ownLoginAutonomy: true }, PROFILE)).toBe(false);
    expect(unasked({ ...withUser, autonomy: true }, { ...o, ownLoginAutonomy: true }, PROFILE)).toBe(true);
  });
});
