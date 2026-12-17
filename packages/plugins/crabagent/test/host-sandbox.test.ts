// The `polvo` backend (#295): `crab acp --host-sandbox` inside polvo's own per-run isolation,
// against the scripted agent. Its tools run in its own process, so everything that keeps them in
// bounds is polvo's: the spawn goes to the run launcher (a run user, or the run's Sandcrab
// sandbox), with the mirrors read-only in its folders; a run with no run user is refused; the
// command line carries none of the flags host-sandbox mode refuses; no backend variable and no
// state root of the owner's reach it; the state root is a new empty folder; and the key never
// reaches the process, only the model proxy's token. A computer run (#345) gets the engine's env
// unchanged, crabagent from the harness root only, and under the engine's gate every request
// allowed and noted, never asked.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import type { AcpPluginOptions, AcpProfile } from "@polvo/acp";
import { asComputerRun, FAKE_ACP_PATH, fakeAcpRecord, fakeAcpRequest, fakeAcpScript, FAKE_ACP_TURNS } from "@polvo/acp/testing";
import type { HarnessEvent, RunAs, RunRequest } from "@polvo/kernel";
import { bindLauncher, bindRunLauncher, buildHarnessEnv, type LaunchSpec } from "@polvo/kernel/harness";
import { collectRun, createFakeLauncher, removeRunDirs } from "@polvo/kernel/testing";

import {
  CRABAGENT_DEFAULT_BACKEND,
  CRABAGENT_KEY_ENV,
  CRABAGENT_SETTLE_MS,
  CRABAGENT_SKILLS_STATE_DIR,
  CRABAGENT_STATE_DIR,
  NO_MODEL_PROXY,
  NO_RUN_USER,
  PROBE_KEY,
  crabagentProfile,
  crabagentRouteOf,
  crabagentSettleMs,
  crabagentSkillsRoot,
  type CrabagentProfileOptions,
} from "../src/profile.js";
import { CRABAGENT_DEFAULT_COMPACT_AT } from "../src/models.js";
import { API_KEY, BASH_CALL, harness, options, permissionFor, permissions, say } from "./support.js";

const made: RunRequest[] = [];
const temps: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  temps.forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "polvo-crabagent-host-"));
  temps.push(d);
  return d;
};

/** The run user: the test's own, so polvo's chown of a run folder to the run's group works. */
const RUN_AS: RunAs = { uid: process.getuid!(), gid: process.getgid!() };
const PROXY = { url: "http://127.0.0.1:4423", token: `polvo-run-${"p".repeat(64)}` };
const MCP = { name: "polvo" as const, url: "http://127.0.0.1:1/mcp", token: "t".repeat(64), tools: [] };
/** What `crab acp --host-sandbox` refuses, or ignores, in that mode (Sandcrab docs/crab.md). */
const REFUSED_FLAGS = ["--template", "--templates-dir", "--network", "--env", "--backend", "--fake-executor"];

/** Every setting of crabagent's own sandbox given, so none of them can leak into this mode. */
const polvo = (over: Partial<CrabagentProfileOptions> = {}): AcpProfile =>
  crabagentProfile(
    options({
      backend: "polvo",
      template: "base",
      sandcrabHome: "/var/lib/sandcrab",
      crabd: "/opt/sandcrab/crabd",
      templatesDir: "/opt/sandcrab/templates",
      ...over,
    }),
  );

function request(profile: AcpProfile, over: Partial<RunRequest> = {}, turn: unknown[] = FAKE_ACP_TURNS.reply): RunRequest {
  return fakeAcpRequest({
    profile,
    turn,
    made,
    request: { mcp: MCP, model: "openai/gpt-5.4-nano", runAs: RUN_AS, modelProxy: PROXY, ...over },
  });
}

/**
 * A run with a sandbox launcher bound for harness runs and another for everything else, as the
 * API binds them under POLVO_ISOLATION=sandcrab. `onSpawn` sees the spec before the process starts.
 */
async function run(profile: AcpProfile, req: RunRequest, onSpawn?: (spec: LaunchSpec) => void, over: Partial<AcpPluginOptions> = {}) {
  const runs = createFakeLauncher({ spawn: (spec) => (onSpawn?.(spec), undefined) });
  const local = createFakeLauncher();
  const unbindRuns = bindRunLauncher(runs);
  const unbindLocal = bindLauncher(local);
  try {
    const { events } = await collectRun(await harness({ profile, over }).start(req));
    return { events, runs, local };
  } finally {
    unbindLocal();
    unbindRuns();
  }
}

const launched = (req: RunRequest) => fakeAcpRecord(req)[0] as { argv: string[]; env: Record<string, string> };
const last = (events: HarnessEvent[]) => events.at(-1);
const started = (req: RunRequest) => existsSync(req.env.FAKE_ACP_RECORD!);

describe("the polvo backend (crabagent acp --host-sandbox in polvo's isolation)", () => {
  it("routes SubQ through the compatible client without exposing the key", async () => {
    const profile = polvo({ provider: "subq" });
    const req = request(profile, { model: "subq-savant-1.4" });
    const { events } = await run(profile, req);
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    expect(launched(req).env).toMatchObject({
      SANDCRAB_AGENT_PROVIDER: "openai-compatible",
      SANDCRAB_AGENT_BASE_URL: PROXY.url + "/v1",
      OPENAI_API_KEY: PROXY.token,
      SANDCRAB_AGENT_MODEL: "subq-savant-1.4",
    });
    expect(JSON.stringify(launched(req))).not.toContain(API_KEY);
    expect(await harness({ profile }).withUpstreamAuth!((up) => up)).toEqual({
      baseUrl: "https://api.subq.ai",
      headers: { authorization: "Bearer " + API_KEY },
      routes: ["POST /v1/chat/completions"],
    });
    expect(crabagentRouteOf({ provider: "subq", baseUrl: "https://other.example/v1" })).toBeNull();
  });

  it("is the default", () => {
    expect(CRABAGENT_DEFAULT_BACKEND).toBe("polvo");
  });

  it("starts on the run launcher as the run user, never on the host's", async () => {
    const profile = polvo();
    expect(profile.placement).toBeUndefined();
    const req = request(profile);
    const { events, runs, local } = await run(profile, req);
    expect(last(events)).toMatchObject({ kind: "result", ok: true, text: "Hello." });
    expect(local.spawns()).toEqual([]);
    expect(runs.spawns()).toHaveLength(1);
    expect(runs.spawns()[0]!.as).toEqual({ kind: "run", runAs: RUN_AS });
  });

  it("libkrun and docker still start on the host: crabagent makes their sandbox itself", () => {
    for (const backend of ["libkrun", "docker"] as const) expect(crabagentProfile(options({ backend })).placement).toBe("host");
  });

  it("gives the mirrors to the launcher read-only, so a command cannot write them either", async () => {
    const [mirror, extra, memoryDir] = [temp(), temp(), temp()];
    const profile = polvo();
    const req = request(profile, { mirrorDirs: [mirror], extraDirs: [extra], memoryDir });
    const { runs } = await run(profile, req);
    const folders = runs.spawns()[0]!.folders!;
    expect(folders).toContainEqual({ path: mirror, mode: "ro", role: "mirror" });
    expect(folders).toContainEqual({ path: extra, mode: "rw", role: "extra" });
    expect(folders).toContainEqual({ path: req.workdir, mode: "rw", role: "workdir" });
    // crabagent's own check stays too: its file tools refuse the mirror by path.
    const opened = fakeAcpRecord(req).find((m) => m.method === "session/new")!.params as Record<string, unknown>;
    expect(opened._meta).toEqual({ sandcrab: { readOnlyDirectories: [mirror] } });
  });

  it("gives the skills folder as an allowed root its file tools may not write, outside crabagent's own state (#488)", async () => {
    const stateDir = temp();
    const profile = polvo();
    const skill = { name: "Tidy", description: "Tidy the memory folder.", body: "Merge duplicates." };
    const req = request(profile, { stateDir, skills: [skill], instructions: "Be brief." });
    const { events } = await run(profile, req);
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    const root = crabagentSkillsRoot(req)!;
    expect(root.startsWith(join(stateDir, CRABAGENT_SKILLS_STATE_DIR) + "/")).toBe(true);
    expect(existsSync(join(root, ".agents", "skills", "tidy", "SKILL.md"))).toBe(true);
    expect(launched(req).env.SANDCRAB_AGENT_ALLOWED_ROOTS).toBe([req.workdir, root].join(":"));
    const opened = fakeAcpRecord(req).find((m) => m.method === "session/new")!.params as Record<string, unknown>;
    expect(opened.additionalDirectories).toEqual([root]);
    expect(opened._meta).toEqual({ sandcrab: { readOnlyDirectories: [root] } });
    expect(JSON.stringify(opened.systemPrompt)).toContain(join(root, ".agents", "skills", "tidy", "SKILL.md"));
  });

  it("a state folder with `:` leaves the allowed roots unset, and the skills folder still read-only and in the session", async () => {
    const stateDir = join(temp(), "space:1");
    mkdirSync(stateDir);
    const profile = polvo();
    const skill = { name: "Tidy", description: "Tidy the memory folder.", body: "Merge duplicates." };
    const req = request(profile, { stateDir, skills: [skill] });
    const { events } = await run(profile, req);
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    const root = crabagentSkillsRoot(req)!;
    expect(root).toContain("space:1");
    expect(existsSync(join(root, ".agents", "skills", "tidy", "SKILL.md"))).toBe(true);
    // The list cannot carry the path: crabagent is bound by the session's own folders instead.
    expect(launched(req).env).not.toHaveProperty("SANDCRAB_AGENT_ALLOWED_ROOTS");
    const opened = fakeAcpRecord(req).find((m) => m.method === "session/new")!.params as Record<string, unknown>;
    expect(opened.additionalDirectories).toEqual([root]);
    expect(opened._meta).toEqual({ sandcrab: { readOnlyDirectories: [root] } });
  });

  it("launches `crab acp --host-sandbox`: no flag the mode refuses, whatever the settings say", async () => {
    const profile = polvo();
    const req = request(profile);
    await run(profile, req);
    const { argv } = launched(req);
    expect(argv).toEqual(["acp", "--host-sandbox"]);
    for (const flag of REFUSED_FLAGS) expect(argv.some((a) => a === flag || a.startsWith(`${flag}=`))).toBe(false);
  });

  it("passes no backend, no crabd and none of the owner's Sandcrab state: only its own empty state root", async () => {
    const profile = polvo();
    const req = request(profile, { stateDir: temp() });
    await run(profile, req);
    const { env } = launched(req);
    const own = Object.fromEntries(Object.entries(env).filter(([k]) => /^(CRABAGENT_|SANDCRAB_)/.test(k)));
    expect(own).toEqual({
      SANDCRAB_AGENT_PROVIDER: "openrouter",
      SANDCRAB_AGENT_BASE_URL: `${PROXY.url}/v1`,
      SANDCRAB_AGENT_MODEL: "openai/gpt-5.4-nano",
      SANDCRAB_AGENT_ACP_MODE: "ask",
      SANDCRAB_AGENT_PERMISSION_TIMEOUT_SECS: "86400",
      SANDCRAB_AGENT_MCP_CALL_TIMEOUT_SECS: "240",
      SANDCRAB_AGENT_SESSIONS_DIR: join(req.stateDir!, "crabagent", "sessions"),
      SANDCRAB_AGENT_ALLOWED_ROOTS: req.workdir,
      SANDCRAB_HOME: join(req.runDir, CRABAGENT_STATE_DIR),
      // With `--host-sandbox` too: only `isolation` is refused as a startup feature, not `skills`.
      SANDCRAB_AGENT_HOST_OWNED: "skills",
      // crabagent's own default, passed so the target polvo shows is the one crabagent uses (#644).
      SANDCRAB_AGENT_COMPACT_AT: String(CRABAGENT_DEFAULT_COMPACT_AT),
    });
  });

  it("starts with an empty state root, so no key saved by /login is in it; it goes with the run", async () => {
    const profile = polvo();
    const req = request(profile);
    const root = join(req.runDir, CRABAGENT_STATE_DIR);
    // An earlier attempt's leftovers, a saved key among them.
    mkdirSync(join(root, "agent"), { recursive: true });
    writeFileSync(join(root, "agent", "credentials.json"), JSON.stringify({ keys: { openrouter: API_KEY } }));
    let seen: string[] | null = null;
    const { events } = await run(profile, req, () => {
      seen = readdirSync(root);
    });
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    expect(seen).toEqual([]);
    expect(existsSync(root)).toBe(false);
    // Never the space HOME's own `.sandcrab`, which an agent's command could have written.
    expect(launched(req).env.SANDCRAB_HOME).not.toBe(join(req.env.HOME!, ".sandcrab"));
  });

  it.each(["openrouter", "openai", "opencode", "anthropic"] as const)(
    "%s: the process holds the model proxy's token, never the key",
    async (provider) => {
      const profile = polvo({ provider });
      const req = request(profile, { model: "some-model" });
      const { events } = await run(profile, req);
      expect(last(events)).toMatchObject({ kind: "result", ok: true });
      const { env, argv } = launched(req);
      expect(env[CRABAGENT_KEY_ENV[provider]]).toBe(PROXY.token);
      expect(JSON.stringify({ env, argv })).not.toContain(API_KEY);
    },
  );

  it("never puts the key in an environment, even where the proxy rule is not asked (the health check)", async () => {
    const profile = polvo();
    // The probe's `session/new` needs a key to be there, never a real one: it checks no key.
    expect(PROBE_KEY).toMatch(/^polvo-probe-/);
    expect(profile.auth.env({ kind: "secret", value: API_KEY })).toStrictEqual({ OPENROUTER_API_KEY: PROBE_KEY });
    expect(profile.auth.env({ kind: "none" })).toEqual({});
    const home = temp();
    const script = join(home, "script.json");
    const record = join(home, "record.jsonl");
    writeFileSync(script, JSON.stringify(fakeAcpScript(profile, [])));
    const env = { ...buildHarnessEnv({ home }), FAKE_ACP_SCRIPT: script, FAKE_ACP_RECORD: record };
    expect((await harness({ profile }).probe({ env })).status).toBe("ok");
    expect(readdirSync(home)).toContain("record.jsonl");
    expect(JSON.stringify(fakeAcpRecord({ env } as unknown as RunRequest)[0])).not.toContain(API_KEY);
  });

  it("without the proxy's token, the run is refused before anything starts", async () => {
    const profile = polvo();
    const req = request(profile, { modelProxy: null });
    const { events, runs } = await run(profile, req);
    expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
    expect((last(events) as { message: string }).message).toContain(NO_MODEL_PROXY);
    expect(runs.spawns()).toEqual([]);
    expect(started(req)).toBe(false);
  });

  it("with no run user (POLVO_ISOLATION=none) it is refused: nothing would keep its commands out of the mirrors or end what they leave", async () => {
    const profile = polvo();
    const req = request(profile, { runAs: null });
    const { events, runs } = await run(profile, req);
    expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
    expect((last(events) as { message: string }).message).toContain(NO_RUN_USER);
    expect(runs.spawns()).toEqual([]);
    expect(started(req)).toBe(false);
    expect(NO_RUN_USER).toMatch(/libkrun or docker/);
  });

  it("crabagent's own sandbox runs with no run user, as before (a computer one person owns)", () => {
    const profile = crabagentProfile(options({ backend: "libkrun" }));
    expect(profile.runRefusal!(request(profile, { runAs: null }))).toBeNull();
  });

  it("waits the ACP default after the result: no sandbox of crabagent's own to take down", () => {
    expect(crabagentSettleMs("polvo")).toBeUndefined();
    expect(crabagentSettleMs("libkrun")).toBe(CRABAGENT_SETTLE_MS);
    expect(crabagentSettleMs("docker")).toBe(CRABAGENT_SETTLE_MS);
  });
});

describe("granted keys of other providers (#506): SANDCRAB_HOST_PROXY_KEY_VARS", () => {
  const token = (c: string) => `polvo-cred-${c.repeat(64)}`;
  const OPENAI_TOKEN = token("a");
  const OPENROUTER_TOKEN = token("b");
  const declared = (req: RunRequest) => launched(req).env.SANDCRAB_HOST_PROXY_KEY_VARS;
  /** The engine's env for a run with credential proxy grants: the token under the provider's variable. */
  const withGrants = (profile: AcpProfile, env: Record<string, string>) => {
    const req = request(profile);
    Object.assign(req.env, env);
    return req;
  };

  it("declares a different provider's granted key, so it reaches a command in host mode", async () => {
    // The session's model is on OpenRouter (the default options); the granted key is OpenAI's.
    const profile = polvo();
    const req = withGrants(profile, { OPENAI_API_KEY: OPENAI_TOKEN });
    await run(profile, req);
    expect(declared(req)).toBe("OPENAI_API_KEY");
  });

  it("never declares the active model provider's key variable", async () => {
    const profile = polvo();
    const req = withGrants(profile, { OPENAI_API_KEY: OPENAI_TOKEN, OPENROUTER_API_KEY: OPENROUTER_TOKEN });
    await run(profile, req);
    expect(declared(req)).toBe("OPENAI_API_KEY");
    expect(declared(req)).not.toContain(CRABAGENT_KEY_ENV.openrouter);
    // The model's own variable stays the model proxy's token, not a grant.
    expect(launched(req).env.OPENROUTER_API_KEY).toBe(PROXY.token);
  });

  it("leaves a key scrubbed that no grant handed to the run: an inherited variable is never declared", async () => {
    const profile = polvo();
    // Not a token: a real key, a plain string, a token in upper case.
    const req = withGrants(profile, {
      OPENAI_API_KEY: "sk-real-key",
      ANTHROPIC_API_KEY: "sk-ant-real",
      OPENCODE_API_KEY: OPENAI_TOKEN.toUpperCase(),
    });
    await run(profile, req);
    expect(launched(req).env).not.toHaveProperty("SANDCRAB_HOST_PROXY_KEY_VARS");
  });

  it("declares only the grants' variables: a valid token under any other variable stays scrubbed", async () => {
    const profile = polvo();
    const req = withGrants(profile, { ANTHROPIC_API_KEY: OPENAI_TOKEN, OPENCODE_API_KEY: OPENROUTER_TOKEN });
    await run(profile, req);
    expect(launched(req).env).not.toHaveProperty("SANDCRAB_HOST_PROXY_KEY_VARS");
  });

  it("sets nothing for a run without grants", async () => {
    const profile = polvo();
    const req = request(profile);
    await run(profile, req);
    expect(launched(req).env).not.toHaveProperty("SANDCRAB_HOST_PROXY_KEY_VARS");
  });

  it("crabagent's own sandbox never gets the declaration", async () => {
    const profile = polvo({ backend: "docker" });
    const req = withGrants(profile, { OPENAI_API_KEY: OPENAI_TOKEN });
    req.runAs = null;
    await run(profile, req);
    expect(launched(req).env).not.toHaveProperty("SANDCRAB_HOST_PROXY_KEY_VARS");
  });
});

describe("a computer run (#345): the polvo backend takes it as Claude Code and Codex do", () => {
  /** The fake agent's folder stands in for `/opt/polvo-harness`, where the recipe installs crabagent. */
  const ROOT = { harnessRoot: dirname(FAKE_ACP_PATH) };
  const bashTurn = [BASH_CALL, permissionFor(BASH_CALL, { expectOption: "allow_once" }), say("Done."), { stop: "end_turn" }];

  it("starts crabagent with the engine's env unchanged: HOME, PATH with the shims first, git, the broker's variables", async () => {
    const profile = polvo();
    expect(profile.computer).toEqual({ hostBins: [] });
    const req = asComputerRun(request(profile));
    const { events, runs } = await run(profile, req, undefined, ROOT);
    expect(last(events)).toMatchObject({ kind: "result", ok: true, text: "Hello." });
    expect(runs.spawns()[0]!.as).toEqual({ kind: "run", runAs: RUN_AS });
    // `crab acp --host-sandbox` hands its own env to `bash` and `process_start` children,
    // less the model key variables (sandcrab v0.4.2, `acp/host.rs` `model_key_vars`); so what the
    // process gets is what a command gets.
    const { env, argv } = launched(req);
    for (const [k, v] of Object.entries(req.env)) expect(env[k], k).toBe(v);
    expect(env.HOME).toBe(req.home);
    expect(env.PATH!.split(":")[0]).toBe("/opt/polvo/agent/bin");
    expect(env.POLVO_BROKER_URL).toBe(req.env.POLVO_BROKER_URL);
    expect(env.POLVO_BROKER_TOKEN_FILE).toBe(join(req.runDir, "broker-token"));
    expect(env.GIT_CONFIG_GLOBAL).toBeUndefined();
    // Still only the proxy's token in the key's variable, which crabagent keeps from its commands.
    expect(env[CRABAGENT_KEY_ENV.openrouter]).toBe(PROXY.token);
    expect(JSON.stringify({ env, argv })).not.toContain(API_KEY);
    expect(argv).toEqual(["acp", "--host-sandbox"]);
  });

  it("under the engine's gate, crabagent's command is allowed and noted, never asked", async () => {
    const profile = polvo();
    const asked = permissions(false);
    const req = asComputerRun(request(profile, {}, bashTurn));
    const { events } = await run(profile, req, undefined, { ...ROOT, permissions: asked });
    expect(last(events)).toMatchObject({ kind: "result", ok: true, text: "Done." });
    expect(asked.asked).toEqual([]);
    expect(asked.allowedLog).toHaveLength(1);
    expect(asked.allowedLog[0]).toMatchObject({ toolName: "bash", input: { command: "touch asked.txt" } });
  });

  it("without the gate's yes, the command is asked as in any run", async () => {
    const profile = polvo();
    const asked = permissions();
    const req = asComputerRun(request(profile, {}, bashTurn), { autonomy: false });
    await run(profile, req, undefined, { ...ROOT, permissions: asked });
    expect(asked.asked).toHaveLength(1);
    expect(asked.allowedLog).toEqual([]);
  });

  it("starts crabagent only from the harness root: one elsewhere is refused before anything starts", async () => {
    const profile = polvo();
    const req = asComputerRun(request(profile));
    const { events, runs } = await run(profile, req);
    expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
    expect((last(events) as { message: string }).message).toContain("/opt/polvo-harness");
    expect(runs.spawns()).toEqual([]);
    expect(started(req)).toBe(false);
  });

  it("the other refusals still hold: no run user, no proxy token", async () => {
    const profile = polvo();
    for (const [over, message] of [
      [{ runAs: null }, NO_RUN_USER],
      [{ modelProxy: null }, NO_MODEL_PROXY],
    ] as const) {
      const req = asComputerRun(request(profile, over));
      const { events, runs } = await run(profile, req, undefined, ROOT);
      expect((last(events) as { message: string }).message).toContain(message);
      expect(runs.spawns()).toEqual([]);
    }
  });

  it("crabagent's own sandbox (libkrun, docker) still refuses one: its commands would not run on the agent's computer", async () => {
    for (const backend of ["libkrun", "docker"] as const) {
      const profile = crabagentProfile(options({ backend }));
      expect(profile.computer).toBeUndefined();
      const req = asComputerRun(request(profile));
      const { events } = await run(profile, req, undefined, ROOT);
      expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
      expect(started(req)).toBe(false);
    }
  });
});
