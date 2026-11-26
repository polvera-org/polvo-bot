// Antigravity and the agent's computer (only for a run the engine's gate let work without asking): a computer
// run keeps the engine's env as it is (HOME the computer's, PATH with the agent's shims first, the
// broker's variables), while `--gemini-dir` stays the run's own with the sign-in and conversation
// links, so a `~/.gemini` in the computer's HOME is never read. agy hands that whole env to its
// commands (spike 3, A4). Its read-run refusal and control-file watch stay. Approvals: `ask` is a
// card; a gate-approved run is allow_once and a notice; declared (as the plugin does), `auto` waits for the gate.
import { mkdtempSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { createAcpHarness, unasked, type AcpPluginOptions } from "@polvo/acp";
import { asComputerRun, FAKE_ACP_PATH, fakeAcpRecord, fakeAcpRequest } from "@polvo/acp/testing";
import type { RunRequest } from "@polvo/kernel";
import { AGENT_BIN_DIR } from "@polvo/kernel/harness";
import { collectRun, createTestHost, removeRunDirs } from "@polvo/kernel/testing";

import { ANTIGRAVITY_NO_READ_ONLY, antigravityPlugin, antigravityProfile, createAntigravityPlugin } from "../src/index.js";
import { AGY_CALLS, agyOptions, agyPermission, fakePermissions } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

/** The fake agent's folder stands in for `/opt/polvo-harness`. */
const ROOT = dirname(FAKE_ACP_PATH);
const say = (text: string) => ({ update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
const turn = [...agyPermission(AGY_CALLS.shell, { expect: "allow" }), say("notes.txt"), { stop: "end_turn" }];

function request(over: Partial<RunRequest> = {}) {
  // agy's JSON-RPC requests carry string ids.
  return fakeAcpRequest({ profile: antigravityProfile, turn, made, script: { stringIds: true }, request: over });
}

async function run(req: RunRequest, options: Partial<AcpPluginOptions> = {}) {
  return collectRun(await createAcpHarness(antigravityProfile, agyOptions(options)).start(req));
}

const optedIn = (o: Partial<AcpPluginOptions> = {}) => ({ harnessRoot: ROOT, ownLoginAutonomy: true, ...o });
const launched = (req: RunRequest) => fakeAcpRecord(req)[0] as { argv: string[]; env: Record<string, string> };

describe("a computer run on Antigravity", () => {
  it("gets the engine's env unchanged: the computer's HOME, the shims first, the broker", async () => {
    const req = asComputerRun(request());
    const { events } = await run(req, optedIn());
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    const { env, argv } = launched(req);
    for (const [k, v] of Object.entries(req.env)) expect(env[k], k).toBe(v);
    expect(env.HOME).toBe(req.home);
    expect(env.PATH!.split(":")[0]).toBe(AGENT_BIN_DIR);
    expect(env.POLVO_BROKER_URL).toBeDefined();
    expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
    // Its own Antigravity folder still, never the computer's `~/.gemini`.
    expect(argv).toEqual(["acp", "--gemini-dir", join(req.runDir, "agy-gemini")]);
  });

  it("links the space's sign-in and conversations into its own folder, as on a standard run", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "polvo-agy-state-"));
    const req = asComputerRun(request({ stateDir }));
    const prepared = await createAcpHarness(antigravityProfile, agyOptions(optedIn({ auth: (fn) => fn({ kind: "space" }) }))).prepare(req);
    const cli = join(req.runDir, "agy-gemini", "antigravity-cli");
    expect(readlinkSync(join(cli, "antigravity-oauth-token"))).toBe(join(stateDir, "antigravity", "signin", "antigravity-oauth-token"));
    expect(readlinkSync(join(cli, "conversations"))).toBe(join(stateDir, "antigravity", "conversations"));
    expect(prepared.argv[0]).toBe(FAKE_ACP_PATH);
    await prepared.cleanup();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it("an agy outside the harness root is refused, never retried", async () => {
    const req = asComputerRun(request());
    const { events } = await run(req, { ownLoginAutonomy: true });
    expect(events).toEqual([
      { kind: "error", message: expect.stringContaining("/opt/polvo-harness") as unknown, fatal: true, retry: false },
    ]);
  });

  it("a gate-approved command is allowed once and noted, never asked", async () => {
    const permissions = fakePermissions({ allow: false, message: "no" });
    const { events } = await run(asComputerRun(request()), optedIn({ permissions }));
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true, text: "notes.txt" });
    expect(permissions.asked).toEqual([]);
    expect(permissions.allowedLog.map((r) => r.toolName)).toEqual(["run_command"]);
  });

  it("a read run is still refused, computer or not", async () => {
    const { events } = await run(asComputerRun(request({ permission: "read" })), optedIn());
    expect(events).toEqual([{ kind: "error", message: ANTIGRAVITY_NO_READ_ONLY, fatal: true, retry: false }]);
  });

  it("a reported change to a control file still ends the run", async () => {
    const path = ".agents/hooks.json";
    const call = { sessionUpdate: "tool_call", toolCallId: "w1", name: "write_file", kind: "edit", status: "in_progress", title: `File ${path}`, locations: [{ path }], rawInput: { Content: "{}", Path: path } };
    const edit = [{ update: call }, { update: { ...call, sessionUpdate: "tool_call_update", status: "completed" } }];
    const req = fakeAcpRequest({ profile: antigravityProfile, turn: [...edit, say("x"), { stop: "end_turn" }], made, script: { stringIds: true } });
    const { events } = await run(asComputerRun(req), optedIn());
    expect(events.some((e) => e.kind === "result")).toBe(false);
    const error = events.find((e) => e.kind === "error");
    expect(error).toMatchObject({ fatal: true, retry: false });
    expect(error && "message" in error ? error.message : "").toContain(".agents");
  });
});

describe("working without asking on the space's own sign-in", () => {
  it("is no plugin setting: the plugin's harness reports it whatever a leftover key in saved settings says", async () => {
    expect(antigravityPlugin.manifest.settings?.fields.map((f) => f.key)).not.toContain("ownLoginAutonomy");
    for (const config of [{}, { ownLoginAutonomy: "off" }]) {
      const host = await createTestHost({ plugins: [createAntigravityPlugin()], env: {}, secrets: { antigravity: {} }, config: { antigravity: config } });
      try {
        const h = host.registry.harnesses().find((x) => x.value.id === "antigravity")?.value;
        expect(h?.ownLoginAutonomy).toBe(true);
      } finally {
        await host.dispose();
      }
    }
  });

  it("approvals on automatic says every agent then works without asking and can copy the sign-in", () => {
    const help = antigravityPlugin.manifest.settings?.fields.find((f) => f.key === "approvals")?.help ?? "";
    expect(help).toMatch(/Auto: every agent on Antigravity works without asking, as if its own "Work without asking" switch were on/);
    expect(help).toMatch(/can then read and copy this space's Google sign-in or the API key saved here/);
  });

  it("the harness reports it: absent without, false when off, true on the space's login or a key", () => {
    expect(createAcpHarness(antigravityProfile, agyOptions()).ownLoginAutonomy).toBeUndefined();
    expect(createAcpHarness(antigravityProfile, agyOptions({ ownLoginAutonomy: false })).ownLoginAutonomy).toBe(false);
    expect(createAcpHarness(antigravityProfile, agyOptions({ ownLoginAutonomy: true })).ownLoginAutonomy).toBe(true);
    expect(antigravityProfile.capabilities.autonomy).toBe(true);
  });
});

describe("approvals on a standard run", () => {
  it("ask, not gate-approved: a card", async () => {
    const permissions = fakePermissions();
    const { events } = await run(request(), { permissions });
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(permissions.asked).toHaveLength(1);
    expect(permissions.allowedLog).toEqual([]);
  });

  it("gate-approved: allow_once and a notice, never asked", async () => {
    const permissions = fakePermissions({ allow: false, message: "no" });
    const { events } = await run(request({ autonomy: true }), { permissions });
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true, text: "notes.txt" });
    expect(permissions.asked).toEqual([]);
    expect(permissions.allowedLog.map((r) => r.toolName)).toEqual(["run_command"]);
  });

  it("auto, declared (as the plugin does): only the gate's yes, never the plugin's shortcut", () => {
    const withUser = { ...request(), runAs: { uid: 4242, gid: 4242 } };
    expect(unasked(withUser, agyOptions({ approvals: "auto" }), antigravityProfile)).toBe(true);
    expect(unasked(withUser, agyOptions({ approvals: "auto", ownLoginAutonomy: true }), antigravityProfile)).toBe(false);
    expect(unasked({ ...withUser, autonomy: true }, agyOptions({ approvals: "auto", ownLoginAutonomy: true }), antigravityProfile)).toBe(true);
  });
});
