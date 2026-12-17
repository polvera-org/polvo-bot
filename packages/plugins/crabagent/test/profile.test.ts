// The crabagent profile against the scripted agent: the exact command line and environment, no
// secret on argv, the refusals before a spawn (no backend, no model, no base URL, a computer run in
// crabagent's own sandbox), the session's folders with the read-only ones named, hardening to
// `ask`, the model set verbatim, permissions, cost, the model-proxy route of every provider with a
// fixed address, what is refused when the key would sit beside the tools, and the launch on the
// host.
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { SKILLS_INDEX_HEAD, type AcpProfile } from "@polvo/acp";
import { asComputerRun, fakeAcpRecord, fakeAcpRequest, fakeAcpScript, FAKE_ACP_TURNS } from "@polvo/acp/testing";
import { compactRequest, type HarnessEvent, type RunRequest, type RunSkill } from "@polvo/kernel";
import { bindLauncher, bindRunLauncher, buildHarnessEnv } from "@polvo/kernel/harness";
import { collectRun, createFakeLauncher, removeRunDirs } from "@polvo/kernel/testing";

import {
  CRABAGENT_COMPACT_AT_ENV,
  CRABAGENT_CONTEXT_WINDOW_ENV,
  CRABAGENT_HOST_OWNED,
  CRABAGENT_KEY_ENV,
  CRABAGENT_MAX_TURNS_ENV,
  CRABAGENT_MCP_CALL_TIMEOUT_SECS,
  CRABAGENT_PERMISSION_TIMEOUT_SECS,
  CRABAGENT_TOOL_CALL_HOLD_MS,
  CONTEXT_FULL,
  NOT_SIGNED_IN,
  STOPPED_AT_REQUESTS,
  NO_BACKEND,
  NO_BASE_URL,
  NO_MODEL,
  NO_MODEL_PROXY,
  UNROUTABLE_PROVIDER,
  CRABAGENT_UPSTREAMS,
  capabilitiesOf,
  crabagentKeyRefusal,
  crabagentRouteOf,
  isOwnSandbox,
  crabagentAllowedRoots,
  crabagentAppTool,
  crabagentClassifyError,
  crabagentCompaction,
  crabagentCompactionCounts,
  crabagentNothingToCompact,
  crabagentCost,
  crabagentUsage,
  crabagentRequestUsage,
  crabagentSkillsRoot,
  crabagentDescribe,
  crabagentProfile,
  crabagentStopMessage,
  crabagentUpstreamAuth,
  modelHostsOf,
  type CrabagentProfileOptions,
} from "../src/profile.js";
import { CRABAGENT_DEFAULT_COMPACT_AT, CRABAGENT_PROVIDERS, modelsFromSetting } from "../src/models.js";
import { API_KEY, BASH_CALL, PROFILE, harness, mcpCall, options, permissionFor, permissions, say, usage } from "./support.js";

const made: RunRequest[] = [];
const temps: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  temps.forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "polvo-crabagent-test-"));
  temps.push(d);
  return d;
};

const TOKEN = "t".repeat(64);
const MCP = { name: "polvo" as const, url: "http://127.0.0.1:1/mcp", token: TOKEN, tools: ["page_publish"] };
const SKILL: RunSkill = {
  name: "Review a pull request",
  description: "Review a pull request.\nUse when asked for a review.",
  body: "Read the diff first.",
};
const OTHER: RunSkill = { name: "Write release notes", description: "Write the release notes.", body: "List the changes." };
const profileOf = (over: Partial<CrabagentProfileOptions> = {}): AcpProfile => crabagentProfile(options(over));

function request(o: { profile?: AcpProfile; turn?: unknown[]; request?: Partial<RunRequest> } = {}) {
  return fakeAcpRequest({
    profile: o.profile ?? PROFILE,
    turn: o.turn ?? FAKE_ACP_TURNS.reply,
    made,
    request: { mcp: MCP, model: "openai/gpt-5.4-nano", ...o.request },
  });
}

async function run(req: RunRequest, o: Parameters<typeof harness>[0] = {}) {
  const h = harness(o);
  return collectRun(await (req.conversationId ? h.resume(req) : h.start(req)));
}

const launched = (req: RunRequest) => fakeAcpRecord(req)[0] as { argv: string[]; env: Record<string, string>; cwd: string };
const sent = (req: RunRequest, method: string) =>
  fakeAcpRecord(req).filter((m) => m.method === method).map((m) => m.params as Record<string, unknown>);
const last = (events: HarnessEvent[]) => events.at(-1);
const started = (req: RunRequest) => existsSync(req.env.FAKE_ACP_RECORD!);

describe("the launch", () => {
  it("is `crab --template <template> acp`, with everything else in the environment", async () => {
    const req = request();
    const { events } = await run(req);
    expect(last(events)).toMatchObject({ kind: "result", ok: true, text: "Hello." });
    const { argv, env, cwd } = launched(req);
    expect(argv).toEqual(["--template", "ts-dev", "acp"]);
    expect(cwd).toBe(realpathSync(req.workdir));
    const own = Object.fromEntries(Object.entries(env).filter(([k]) => /^(CRABAGENT_|SANDCRAB_|[A-Z]+_API_KEY$)/.test(k)));
    expect(own).toEqual({
      SANDCRAB_AGENT_PROVIDER: "openrouter",
      SANDCRAB_AGENT_MODEL: "openai/gpt-5.4-nano",
      SANDCRAB_AGENT_ACP_MODE: "ask",
      SANDCRAB_AGENT_PERMISSION_TIMEOUT_SECS: String(CRABAGENT_PERMISSION_TIMEOUT_SECS),
      SANDCRAB_AGENT_MCP_CALL_TIMEOUT_SECS: "240",
      SANDCRAB_AGENT_SESSIONS_DIR: join(req.runDir, "crabagent", "sessions"),
      SANDCRAB_AGENT_ALLOWED_ROOTS: req.workdir,
      SANDCRAB_BACKEND: "libkrun",
      SANDCRAB_AGENT_HOST_OWNED: "skills",
      SANDCRAB_AGENT_COMPACT_AT: String(CRABAGENT_DEFAULT_COMPACT_AT),
      OPENROUTER_API_KEY: API_KEY,
    });
    // Sandcrab 0.5.0 reads no `CRABAGENT_*` variable: none is set.
    expect(Object.keys(env).filter((k) => k.startsWith("CRABAGENT_"))).toEqual([]);
    // HOME is the engine's: crabagent gets no home of its own.
    expect(env.HOME).toBe(req.env.HOME);
  });

  it("keeps the key and polvo's token off the command line", async () => {
    const req = request();
    await run(req);
    const argv = launched(req).argv.join(" ");
    expect(argv).not.toContain(API_KEY);
    expect(argv).not.toContain(TOKEN);
    // The token travels in session/new only, never in the environment.
    expect(JSON.stringify(launched(req).env)).not.toContain(TOKEN);
  });

  it.each(CRABAGENT_PROVIDERS)("%s: the key goes in that provider's own variable, and in no other", async (provider) => {
    const profile = profileOf({ provider, baseUrl: provider === "openai-compatible" ? "https://llm.example/v1" : null });
    const req = request({ profile, request: { model: "some-model" } });
    await run(req, { profile });
    const { env } = launched(req);
    // SubQ and the OpenCode Console (pay as you go) are no presets of crab 0.5.0's for polvo: the
    // compatible client on their fixed address.
    const compatible: Record<string, string> = { subq: "https://api.subq.ai/v1", opencode: "https://opencode.ai/inference/openai/v1" };
    expect(env.SANDCRAB_AGENT_PROVIDER).toBe(compatible[provider] ? "openai-compatible" : provider);
    if (compatible[provider]) expect(env.SANDCRAB_AGENT_BASE_URL).toBe(compatible[provider]);
    if (provider === "opencode-go") expect(CRABAGENT_KEY_ENV[provider]).toBe("OPENCODE_API_KEY");
    const keys = Object.entries(env).filter(([, v]) => v === API_KEY).map(([k]) => k);
    expect(keys).toEqual([CRABAGENT_KEY_ENV[provider]]);
    expect(env.SANDCRAB_AGENT_API_KEY_ENV).toBeUndefined();
  });

  it("passes the template, the state folder and crabd from the settings", async () => {
    const profile = profileOf({ backend: "docker", template: "base", sandcrabHome: "/var/lib/sandcrab", crabd: "/opt/sandcrab/crabd", templatesDir: "/opt/sandcrab/templates" });
    const req = request({ profile });
    await run(req, { profile });
    const { argv, env } = launched(req);
    expect(argv).toEqual(["--template", "base", "--templates-dir", "/opt/sandcrab/templates", "acp"]);
    expect(env).toMatchObject({ SANDCRAB_BACKEND: "docker", SANDCRAB_HOME: "/var/lib/sandcrab", SANDCRAB_CRABD: "/opt/sandcrab/crabd" });
  });

  it("keeps the session journals in the space's state folder, so a later run can resume", async () => {
    const stateDir = temp();
    const req = request({ request: { stateDir } });
    await run(req);
    const sessions = join(stateDir, "crabagent", "sessions");
    expect(launched(req).env.SANDCRAB_AGENT_SESSIONS_DIR).toBe(sessions);
    // polvo makes the folder above; crabagent makes `sessions` itself, as the user it runs as
    // (it exits at start when that folder belongs to another user).
    expect(existsSync(join(stateDir, "crabagent"))).toBe(true);
    expect(existsSync(sessions)).toBe(false);
  });

  it("names the session's folders as the only allowed roots", async () => {
    const [extra, memoryDir, mirror] = [temp(), temp(), temp()];
    const req = request({ request: { extraDirs: [extra], memoryDir, mirrorDirs: [mirror, extra] } });
    await run(req);
    expect(launched(req).env.SANDCRAB_AGENT_ALLOWED_ROOTS).toBe([req.workdir, extra, memoryDir, mirror].join(":"));
    expect(sent(req, "session/new")[0]!.additionalDirectories).toEqual([extra, memoryDir, mirror]);
    // A path the list cannot carry: the variable is left out, never written wrong.
    expect(crabagentAllowedRoots({ ...req, extraDirs: ["/srv/a:b"] })).toBeNull();
    expect(crabagentAllowedRoots({ ...req, extraDirs: ["relative"] })).toBeNull();
  });

  it("passes the plugin's context window for a model without one of its own, under the modern name", async () => {
    const req = request();
    await run(req, { profile: profileOf({ contextWindow: 400_000 }) });
    expect(launched(req).env[CRABAGENT_CONTEXT_WINDOW_ENV]).toBe("400000");
    // The legacy name is never written: the modern one is what crabagent reads.
    expect(launched(req).env).not.toHaveProperty("CRABAGENT_CONTEXT_WINDOW");

    const none = request();
    await run(none);
    expect(launched(none).env).not.toHaveProperty(CRABAGENT_CONTEXT_WINDOW_ENV);
  });

  it("with the target at 40 % on SubQ Savant, passes its true 4M-token window, so it does not compact near 52k", async () => {
    const subq = { provider: "subq" as const, backend: "libkrun" as const };
    const req = request({ request: { model: "subq-savant-1.4", compactAtPct: 40 } });
    await run(req, { profile: profileOf(subq) });
    const { env } = launched(req);
    expect(env[CRABAGENT_CONTEXT_WINDOW_ENV]).toBe("4000000");
    expect(env[CRABAGENT_COMPACT_AT_ENV]).toBe("40");
    // crabagent compacts at the target share of the window less its 20000-token answer reserve.
    const at = ((Number(env[CRABAGENT_CONTEXT_WINDOW_ENV]) - 20_000) * Number(env[CRABAGENT_COMPACT_AT_ENV])) / 100;
    expect(at).toBe(1_592_000);
    expect(at).toBeGreaterThan(52_000);
  });

  it("passes the per-turn model-request limit as SANDCRAB_AGENT_MAX_TURNS, only when one is set", async () => {
    const req = request();
    // No setting: the profile leaves it to crabagent's own default, so no variable.
    await run(req);
    expect(launched(req).env).not.toHaveProperty(CRABAGENT_MAX_TURNS_ENV);

    const set = request();
    await run(set, { profile: profileOf({ maxTurns: 250 }) });
    expect(launched(set).env[CRABAGENT_MAX_TURNS_ENV]).toBe("250");

    // The legacy name is never written: the modern one is what crabagent reads.
    expect(launched(set).env).not.toHaveProperty("CRABAGENT_MAX_TURNS");
  });

  it("an OpenAI-compatible provider gets its base URL, and that host is the model host", async () => {
    const o = { provider: "openai-compatible", baseUrl: "https://llm.example/v1" } as const;
    const profile = profileOf(o);
    const req = request({ profile, request: { model: "local-model" } });
    await run(req, { profile });
    expect(launched(req).env.SANDCRAB_AGENT_BASE_URL).toBe("https://llm.example/v1");
    expect(profile.modelHosts).toEqual(["llm.example"]);
  });

  it("the model hosts follow the provider", () => {
    expect(modelHostsOf({ provider: "opencode", baseUrl: null })).toEqual(["opencode.ai"]);
    expect(modelHostsOf({ provider: "opencode-go", baseUrl: null })).toEqual(["opencode.ai"]);
    expect(modelHostsOf({ provider: "openrouter", baseUrl: null })).toEqual(["openrouter.ai"]);
    expect(modelHostsOf({ provider: "openai", baseUrl: null })).toEqual(["api.openai.com"]);
    expect(modelHostsOf({ provider: "anthropic", baseUrl: "https://elsewhere.example" })).toEqual(["api.anthropic.com"]);
    expect(modelHostsOf({ provider: "openai-compatible", baseUrl: null })).toEqual([]);
    expect(modelHostsOf({ provider: "opencode", baseUrl: "https://opencode.ai/inference/go/openai/v1" })).toEqual(["opencode.ai"]);
  });
});

describe("the compaction target", () => {
  const savant = { provider: "subq" as const, models: modelsFromSetting(undefined, "subq", undefined, { context: "subq-savant-1.4 = 70%" }) };
  const targetOf = async (over: Partial<CrabagentProfileOptions>, r: Partial<RunRequest>) => {
    const req = request({ request: r });
    await run(req, { profile: profileOf(over) });
    return launched(req).env[CRABAGENT_COMPACT_AT_ENV];
  };

  it("the agent's override wins over the model's default", async () => {
    expect(await targetOf(savant, { model: "subq-savant-1.4", compactAtPct: 25 })).toBe("25");
  });

  it("without an override, the model's default", async () => {
    expect(await targetOf(savant, { model: "subq-savant-1.4" })).toBe("70");
  });

  it("without either, the plugin's default, then crabagent's own", async () => {
    // The plugin's default reaches the listed models through the list (`profileOptions`).
    const plugin55 = { provider: "subq" as const, compactAt: 55, models: modelsFromSetting(undefined, "subq", undefined, { compactAt: 55 }) };
    expect(await targetOf(plugin55, { model: "subq-savant-1.4" })).toBe("55");
    expect(await targetOf({ provider: "subq" }, { model: "subq-savant-1.4" })).toBe(String(CRABAGENT_DEFAULT_COMPACT_AT));
    // A model not in the list (the agent named its own): the plugin's default too.
    expect(await targetOf({ compactAt: 55 }, { model: "vendor/unlisted-model" })).toBe("55");
  });

  it("an override that is not a whole percent from 1 to 100 is not used", async () => {
    for (const compactAtPct of [0, 101, 40.5, -1, Number.NaN])
      expect(await targetOf(savant, { model: "subq-savant-1.4", compactAtPct })).toBe("70");
    expect(await targetOf(savant, { model: "subq-savant-1.4", compactAtPct: 100 })).toBe("100");
    expect(await targetOf(savant, { model: "subq-savant-1.4", compactAtPct: 1 })).toBe("1");
  });

  it("a model's own window wins over the plugin's", async () => {
    const req = request({ request: { model: "subq-savant-1.4" } });
    await run(req, { profile: profileOf({ provider: "subq", contextWindow: 128_000 }) });
    expect(launched(req).env[CRABAGENT_CONTEXT_WINDOW_ENV]).toBe("4000000");
  });
});

describe("refused before anything starts", () => {
  const refusedWith = async (profile: AcpProfile, message: string, over: Partial<RunRequest> = {}) => {
    const req = request({ profile, request: over });
    const { events } = await run(req, { profile });
    expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
    expect((last(events) as { message: string }).message).toContain(message);
    expect(started(req)).toBe(false);
  };

  it("a backend it does not know: none is guessed", () => refusedWith(profileOf({ backend: null }), NO_BACKEND));

  it("an OpenAI-compatible provider with no base URL", () =>
    refusedWith(profileOf({ provider: "openai-compatible", baseUrl: null }), NO_BASE_URL));

  it("no model, for a provider that has no default", () =>
    refusedWith(profileOf({ provider: "openai-compatible", baseUrl: "https://llm.example/v1" }), NO_MODEL, { model: null }));

  it("a computer run in crabagent's own sandbox (libkrun here; the polvo backend takes one: host-sandbox.test.ts)", async () => {
    const req = asComputerRun(request());
    const { events } = await run(req);
    expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
    expect(started(req)).toBe(false);
  });

  it("Anthropic with no model starts: crabagent has its own default", async () => {
    const profile = profileOf({ provider: "anthropic", models: [] });
    const req = request({ profile, request: { model: null } });
    const { events } = await run(req, { profile });
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    expect(launched(req).env.SANDCRAB_AGENT_MODEL).toBeUndefined();
  });
});

describe("the session", () => {
  it("mounts the workdir, the extra folders, memory and the mirrors, the mirrors read-only", async () => {
    const req = request({
      request: {
        instructions: "Be brief.",
        extraDirs: ["/data/checkouts/lib"],
        memoryDir: "/data/memory/agent-1",
        knowledgeDir: "/data/memory/_shared",
        mirrorDirs: ["/data/repos/app.git", "/data/repos/lib.git"],
      },
    });
    await run(req);
    expect(sent(req, "session/new")[0]).toEqual({
      cwd: req.workdir,
      additionalDirectories: ["/data/checkouts/lib", "/data/memory/agent-1", "/data/memory/_shared", "/data/repos/app.git", "/data/repos/lib.git"],
      mcpServers: [{ type: "http", name: "polvo", url: MCP.url, headers: [{ name: "Authorization", value: `Bearer ${TOKEN}` }] }],
      _meta: { sandcrab: { readOnlyDirectories: ["/data/repos/app.git", "/data/repos/lib.git"] } },
      systemPrompt: { mode: "append", content: [{ type: "text", text: "Be brief." }] },
    });
  });

  it("gives the agent its skills: the folder staged, read-only and allowed, and the index after the instructions (#488)", async () => {
    const stateDir = temp();
    const mirror = "/data/repos/app.git";
    const req = request({ request: { stateDir, instructions: "Be brief.", skills: [SKILL, OTHER], mirrorDirs: [mirror] } });
    await run(req);
    const root = crabagentSkillsRoot(req)!;
    // Beside crabagent's own folder, which the run may write (its sessions), never inside it.
    expect(dirname(dirname(root))).toBe(join(stateDir, "crabagent-skills"));
    const skillMd = join(root, ".agents", "skills", "review-a-pull-request", "SKILL.md");
    expect(readFileSync(skillMd, "utf8")).toContain("Read the diff first.");
    expect(readdirSync(join(root, ".agents", "skills")).sort()).toEqual(["review-a-pull-request", "write-release-notes"]);
    const opened = sent(req, "session/new")[0]!;
    expect(opened.additionalDirectories).toEqual([root, mirror]);
    expect(opened._meta).toEqual({ sandcrab: { readOnlyDirectories: [mirror, root] } });
    expect(launched(req).env.SANDCRAB_AGENT_ALLOWED_ROOTS).toBe([req.workdir, mirror, root].join(":"));
    const text = (opened.systemPrompt as { content: { text: string }[] }).content[0]!.text;
    expect(text).toBe(
      [
        "Be brief.",
        "---",
        [
          SKILLS_INDEX_HEAD,
          `- review-a-pull-request (${skillMd}): Review a pull request. Use when asked for a review.`,
          `- write-release-notes (${join(root, ".agents", "skills", "write-release-notes", "SKILL.md")}): Write the release notes.`,
        ].join("\n"),
      ].join("\n\n"),
    );
    // Bodies stay in the files.
    expect(text).not.toContain("Read the diff first.");
  });

  it("tells crabagent polvo owns skills, so it does not load the staged folder a second time", async () => {
    // Sandcrab 0.4 loads `.agents/skills` of every session folder itself; with `skills` host-owned
    // it loads none, and only polvo's index lists them. Every run kind, with or without skills.
    for (const over of [{ skills: [SKILL] }, {}, { purpose: "summary" as const }, { profile: "untrusted" as const }]) {
      const req = request({ request: { stateDir: temp(), ...over } });
      await run(req);
      expect(CRABAGENT_HOST_OWNED).toBe("skills");
      expect(launched(req).env.SANDCRAB_AGENT_HOST_OWNED).toBe("skills");
    }
  });

  it("the same skills are the same folder and the same index on the next run, resumed or not", async () => {
    const stateDir = temp();
    const first = request({ request: { stateDir, skills: [SKILL] } });
    await run(first);
    const again = request({ request: { stateDir, skills: [SKILL], conversationId: "sess-1" } });
    await run(again);
    const prompt = (r: RunRequest, m: string) => JSON.stringify(sent(r, m)[0]!.systemPrompt);
    expect(crabagentSkillsRoot(again)).toBe(crabagentSkillsRoot(first));
    expect(prompt(again, "session/resume")).toBe(prompt(first, "session/new"));
  });

  it("a summary or untrusted run gets no skills folder, no allowed root for it and no index", async () => {
    for (const over of [{ purpose: "summary" as const }, { profile: "untrusted" as const }]) {
      const stateDir = temp();
      const req = request({ request: { stateDir, instructions: "Be brief.", skills: [SKILL], ...over } });
      await run(req);
      expect(crabagentSkillsRoot(req)).toBeNull();
      const opened = sent(req, "session/new")[0]!;
      expect(opened.additionalDirectories).toBeUndefined();
      expect(opened).not.toHaveProperty("_meta");
      expect(launched(req).env.SANDCRAB_AGENT_ALLOWED_ROOTS).toBe(req.workdir);
      expect(opened.systemPrompt).toEqual({ mode: "append", content: [{ type: "text", text: "Be brief." }] });
      expect(existsSync(join(stateDir, "crabagent-skills"))).toBe(false);
    }
  });

  it("without mirrors no folder is read-only and no _meta is sent", async () => {
    const req = request();
    await run(req);
    expect(sent(req, "session/new")[0]).not.toHaveProperty("_meta");
  });

  it("is hardened to `ask` from `auto`, for an edit run and a read run alike", async () => {
    for (const permission of ["edit", "read"] as const) {
      const req = request({ request: { permission } });
      await run(req);
      expect(sent(req, "session/set_mode")).toEqual([{ sessionId: "sess-1", modeId: "ask" }]);
    }
  });

  it("sets the model by its full id, as given", async () => {
    const profile = profileOf({ provider: "openrouter", models: [{ id: "anthropic/claude-haiku-5.5", name: "Haiku", tier: "fast" }] });
    const req = request({ profile, request: { model: "anthropic/claude-haiku-5.5" } });
    const { events } = await run(req, { profile });
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    expect(sent(req, "session/set_config_option")).toEqual([{ sessionId: "sess-1", configId: "model", value: "anthropic/claude-haiku-5.5" }]);
  });

  it("resumes a conversation by its id", async () => {
    const req = request({ request: { conversationId: "sess-earlier" } });
    const { events } = await run(req);
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    expect(sent(req, "session/resume")[0]).toMatchObject({ sessionId: "sess-earlier", cwd: req.workdir });
  });
});

describe("permissions", () => {
  it("a command is asked and allowed once, never always", async () => {
    const asked = permissions();
    const req = request({ turn: [BASH_CALL, permissionFor(BASH_CALL, { expectOption: "allow_once" }), say("Done."), { stop: "end_turn" }] });
    const { events } = await run(req, { over: { permissions: asked } });
    expect(last(events)).toMatchObject({ kind: "result", ok: true, text: "Done." });
    expect(asked.asked).toHaveLength(1);
    expect(asked.asked[0]).toMatchObject({ toolName: "bash", input: { command: "touch asked.txt" } });
    expect(events.find((e) => e.kind === "tool" && e.phase === "start")).toMatchObject({ name: "bash", stepKind: "terminal", origin: "harness" });
  });

  it("a refusal is `reject_once`", async () => {
    const req = request({ turn: [BASH_CALL, permissionFor(BASH_CALL, { expectOption: "reject_once" }), say("Stopped."), { stop: "end_turn" }] });
    const { events } = await run(req, { over: { permissions: permissions(false) } });
    expect(events.find((e) => e.kind === "tool" && e.phase === "end")).toMatchObject({ ok: false });
  });

  it("a read run refuses a command without asking", async () => {
    const asked = permissions();
    const req = request({
      request: { permission: "read" },
      turn: [BASH_CALL, permissionFor(BASH_CALL, { expectOption: "reject_once" }), say("No."), { stop: "end_turn" }],
    });
    await run(req, { over: { permissions: asked } });
    expect(asked.asked).toEqual([]);
  });

  it("a polvo tool the run was granted is allowed without asking; polvo's own pipeline is its gate", async () => {
    const asked = permissions();
    const call = mcpCall("polvo", "page_publish");
    const req = request({ turn: [call, permissionFor(call, { expectOption: "allow_once" }), say("Published."), { stop: "end_turn" }] });
    const { events } = await run(req, { over: { permissions: asked } });
    expect(asked.asked).toEqual([]);
    expect(events.find((e) => e.kind === "tool" && e.phase === "start")).toMatchObject({ origin: "app" });
  });

  it("a request that names polvo's tool by itself is enough: no earlier frame is needed", async () => {
    const asked = permissions();
    const call = mcpCall("polvo", "page_publish");
    // Only the request: the `tool_call` update never arrived.
    const req = request({ turn: [permissionFor(call, { expectOption: "allow_once" }), say("Published."), { stop: "end_turn" }] });
    await run(req, { over: { permissions: asked } });
    expect(asked.asked).toEqual([]);
  });

  it("a polvo tool the run was not granted is not allowed by the bridge", async () => {
    const asked = permissions();
    const call = mcpCall("polvo", "not_granted");
    const req = request({ turn: [call, permissionFor(call, { expectOption: "allow_once" }), { stop: "end_turn" }] });
    await run(req, { over: { permissions: asked } });
    expect(asked.asked).toHaveLength(1);
  });

  it("another MCP server's tool is asked like any other call", async () => {
    const asked = permissions();
    const call = mcpCall("other", "send");
    const req = request({ turn: [call, permissionFor(call, { expectOption: "allow_once" }), { stop: "end_turn" }] });
    await run(req, { over: { permissions: asked } });
    expect(asked.asked).toHaveLength(1);
    expect(asked.asked[0]).toMatchObject({ toolName: "mcp.other.send" });
  });
});

describe("tool calls", () => {
  const view = (o: Partial<Parameters<typeof crabagentDescribe>[0]>) => ({ toolCallId: "c", title: "t", kind: "other", ...o });

  it("names a call by the Sandcrab tool, with the card's input under the canonical keys", () => {
    expect(crabagentDescribe(view({ kind: "execute", title: "ls", rawInput: { command: "ls -la" }, meta: { sandcrab: { toolName: "bash" } } }))).toEqual({
      toolName: "bash",
      input: { command: "ls -la" },
    });
    expect(
      crabagentDescribe(view({ kind: "edit", locations: [{ path: "/work/app/src/a.ts" }], rawInput: { path: "src/a.ts" }, meta: { sandcrab: { toolName: "file_edit" } } })),
    ).toEqual({ toolName: "file_edit", input: { file_path: "/work/app/src/a.ts" } });
    expect(crabagentDescribe(view({ kind: "search", rawInput: { pattern: "TODO" }, meta: { sandcrab: { toolName: "grep" } } }))).toEqual({
      toolName: "grep",
      input: { pattern: "TODO" },
    });
    // No `_meta`: the ACP kind stands in.
    expect(crabagentDescribe(view({ kind: "read", rawInput: { path: "/work/a" } }))).toEqual({ toolName: "read", input: { file_path: "/work/a" } });
  });

  it("crabagent waits for an MCP call longer than polvo holds one", () => {
    expect(CRABAGENT_MCP_CALL_TIMEOUT_SECS * 1000).toBeGreaterThan(CRABAGENT_TOOL_CALL_HOLD_MS);
    expect(capabilitiesOf("opencode").toolCallHoldMs).toBe(CRABAGENT_TOOL_CALL_HOLD_MS);
  });

  it("finds polvo's tool by the server and the tool crabagent names verbatim, never by the model's name", () => {
    expect(crabagentAppTool(view({ meta: { sandcrab: { toolName: "mcp__polvo__page_publish", mcpServer: "polvo", mcpTool: "page_publish" } } }))).toBe("page_publish");
    // The tool's name is the server's own, whatever the model's reduced name looks like.
    expect(crabagentAppTool(view({ meta: { sandcrab: { toolName: "mcp__polvo__send_message", mcpServer: "polvo", mcpTool: "send.message" } } }))).toBe("send.message");
    expect(crabagentDescribe(view({ rawInput: { to: "ada" }, meta: { sandcrab: { toolName: "mcp__my_app__send_message", mcpServer: "my app", mcpTool: "send.message" } } }))).toEqual({
      toolName: "mcp.my app.send.message",
      input: { to: "ada" },
    });
    // The model's name alone proves nothing: another server may be reduced to the same letters.
    expect(crabagentAppTool(view({ meta: { sandcrab: { toolName: "mcp__polvo__page_publish" } } }))).toBeNull();
    expect(crabagentAppTool(view({ meta: { sandcrab: { toolName: "mcp__polvo__x", mcpServer: "po.lvo", mcpTool: "x" } } }))).toBeNull();
    expect(crabagentAppTool(view({ meta: { sandcrab: { mcpServer: "other", mcpTool: "page_publish" } } }))).toBeNull();
    expect(crabagentAppTool(view({ meta: { sandcrab: { toolName: "bash" } } }))).toBeNull();
    // A title is not evidence: only crabagent's own fields are read.
    expect(crabagentAppTool(view({ title: "mcp__polvo__page_publish" }))).toBeNull();
  });
});

describe("how a turn ends", () => {
  const chunk = { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "so far" } } };
  const stopped = async (meta?: Record<string, unknown>) => {
    const req = request({ turn: [chunk, { stop: "max_turn_requests", ...(meta ? { meta: { sandcrab: { stop: meta } } } : {}) }] });
    return last((await run(req)).events);
  };
  const failed = async (error: Record<string, unknown>) => {
    const { events } = await run(request({ turn: [{ error }] }));
    return events.filter((e) => e.kind === "error");
  };

  it("crabagent's own limits say which one, not the model's half answer", async () => {
    expect(await stopped()).toMatchObject({ ok: false, stopReason: "max_turn_requests", text: STOPPED_AT_REQUESTS });
    expect(await stopped({ kind: "budget_exceeded", limit: "wall_time", message: "the turn ran 600 s" })).toMatchObject({
      ok: false,
      text: "crabagent stopped this turn at a limit: the turn ran 600 s",
    });
    expect(await stopped({ kind: "loop_detected", message: "8 rounds" })).toMatchObject({
      text: "crabagent stopped this turn: the model kept repeating the same calls (8 rounds).",
    });
    expect(crabagentStopMessage({ stopReason: "refusal" })).toBeNull();
  });

  it("a conversation that no longer fits is final and says what to do", async () => {
    expect(await failed({ code: -32603, message: "the conversation does not fit", data: { kind: "context_limit" } })).toEqual([
      { kind: "error", message: CONTEXT_FULL, fatal: true, retry: false },
    ]);
  });

  it("a model failure is read by its class, never by its words", async () => {
    const model = (cls: string) => failed({ code: -32603, message: "HTTP 402", data: { kind: "model_error", class: cls } });
    expect(await model("credits")).toEqual([
      { kind: "error", message: "The model provider says the account is out of credit: HTTP 402", fatal: true, retry: false },
    ]);
    expect((await model("model_unavailable"))[0]).toMatchObject({ retry: false });
    expect((await model("invalid_request"))[0]).toMatchObject({ retry: false });
    expect((await model("rate_limited"))[0]).toEqual({ kind: "error", message: "The model provider is limiting requests: HTTP 402", fatal: true });
    // A class with no reading of its own, and a message that only sounds like one: as it is.
    expect(crabagentClassifyError({ code: -32603, message: "x", data: { kind: "model_error", class: "transient" } })).toBeNull();
    expect(crabagentClassifyError({ code: -32603, message: "out of credits, context_limit" })).toBeNull();
  });

  it("a rejected key is the sign-in message", async () => {
    expect(await failed({ code: -32000, message: "Authentication required", data: { kind: "model_error", class: "auth" } })).toEqual([
      { kind: "error", message: NOT_SIGNED_IN, fatal: true, retry: false },
    ]);
  });

  it("a lost sandbox says so", async () => {
    expect((await failed({ code: -32603, message: "the sandbox is gone: exited", data: { kind: "sandbox_lost" } }))[0]).toMatchObject({
      message: "crabagent lost its Sandcrab sandbox: the sandbox is gone: exited",
    });
  });
});

describe("context", () => {
  it("reports the window, and a compaction crabagent did itself", async () => {
    const window = (extra: Record<string, unknown> = {}) => ({ update: { sessionUpdate: "usage_update", used: 30_000, size: 128_000, ...extra } });
    const compaction = { reason: "overflow", messagesBefore: 40, messagesAfter: 6, tokensBefore: 110_000, tokensAfter: 30_000 };
    const req = request({ turn: [window({ used: 110_000 }), window({ _meta: { sandcrab: { compaction } } }), { stop: "end_turn" }] });
    const { events } = await run(req);
    expect(events.filter((e) => e.kind === "context" || e.kind === "compacted")).toEqual([
      { kind: "context", usedTokens: 110_000, limitTokens: 128_000 },
      { kind: "compacted", trigger: "auto", preTokens: 110_000, postTokens: 30_000, postTokensEstimated: true },
      { kind: "context", usedTokens: 30_000, limitTokens: 128_000 },
    ]);
    expect(crabagentCompaction({ _meta: { sandcrab: { compaction: { reason: "manual" } } } })).toEqual({ trigger: "manual" });
    expect(crabagentCompaction({ _meta: { sandcrab: { runCostUsd: 1 } } })).toBeNull();
    // A bad count is no count.
    expect(crabagentCompaction({ _meta: { sandcrab: { compaction: { tokensBefore: -1, tokensAfter: Number.NaN } } } })).toEqual({ trigger: "auto" });
  });

  it("a compaction_update carries both counts in _meta.sandcrab; the profile reads them, once per compaction", async () => {
    expect(crabagentCompactionCounts({ _meta: { sandcrab: { tokensBefore: 110_000.4, tokensAfter: 30_000 } } })).toEqual({
      preTokens: 110_000,
      postTokens: 30_000,
      postTokensEstimated: true,
    });
    expect(crabagentCompactionCounts({ _meta: { sandcrab: { tokensBefore: 5 } } })).toEqual({ preTokens: 5 });
    expect(crabagentCompactionCounts({ status: "completed" })).toBeNull();
    const cu = (status: string, extra: Record<string, unknown> = {}) => ({ update: { sessionUpdate: "compaction_update", status, ...extra } });
    const req = request({
      turn: [
        { update: { sessionUpdate: "usage_update", used: 90_000, size: 128_000 } },
        cu("in_progress"),
        cu("completed", { _meta: { sandcrab: { tokensBefore: 110_000, tokensAfter: 30_000 } } }),
        { update: { sessionUpdate: "usage_update", used: 31_000, size: 128_000 } },
        { stop: "end_turn" },
      ],
    });
    const { events } = await run(req);
    expect(events.filter((e) => e.kind === "compacted")).toEqual([
      { kind: "compacted", trigger: "auto", preTokens: 110_000, postTokens: 30_000, postTokensEstimated: true },
    ]);
  });

  it("the frozen wire order (sandcrab host-mode §5.7): in_progress, usage_update with no _meta, completed", async () => {
    const cu = (status: string, sandcrab: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
      update: { sessionUpdate: "compaction_update", compactionId: "cmp_4f1c0e9a2b3d4c5e8f7a6b5c4d3e2f10", status, _meta: { sandcrab }, ...extra },
    });
    const req = request({
      turn: [
        { update: { sessionUpdate: "usage_update", used: 140_000, size: 200_000 } },
        cu("in_progress", { reason: "auto" }),
        { update: { sessionUpdate: "usage_update", used: 21_000, size: 200_000 } },
        cu("completed", { reason: "auto", method: "summary", tokensBefore: 150_000, tokensAfter: 21_000 }),
        { stop: "end_turn" },
      ],
    });
    const { events } = await run(req);
    expect(events.filter((e) => e.kind === "context" || e.kind === "compacted")).toEqual([
      { kind: "context", usedTokens: 140_000, limitTokens: 200_000 },
      { kind: "context", usedTokens: 21_000, limitTokens: 200_000 },
      { kind: "compacted", trigger: "auto", preTokens: 150_000, postTokens: 21_000, postTokensEstimated: true },
    ]);
  });

  it("the frozen wire order bills no request for the mid-compaction usage_update (§5.7)", async () => {
    const cu = (status: string, sandcrab: Record<string, unknown>) => ({
      update: { sessionUpdate: "compaction_update", compactionId: "cmp_1", status, _meta: { sandcrab } },
    });
    const req = request({
      turn: [
        { update: { sessionUpdate: "usage_update", used: 140_000, size: 200_000 } },
        cu("in_progress", { reason: "auto" }),
        { update: { sessionUpdate: "usage_update", used: 21_000, size: 200_000 } },
        cu("completed", { reason: "auto", method: "summary", tokensBefore: 150_000, tokensAfter: 21_000 }),
        { update: { sessionUpdate: "usage_update", used: 25_000, size: 200_000 } },
        { stop: "end_turn" },
      ],
    });
    const { events } = await run(req);
    expect(events.filter((e) => e.kind === "usage" && e.mode === "delta")).toEqual([
      { kind: "usage", inputTokens: 140_000, outputTokens: 0, mode: "delta" },
      { kind: "usage", inputTokens: 25_000, outputTokens: 0, mode: "delta" },
    ]);
    expect(events.filter((e) => e.kind === "context").map((e) => (e as { usedTokens: number }).usedTokens)).toEqual([140_000, 21_000, 25_000]);
  });

  it("nothing to compact is a failed update and no error; another failure is a non-fatal error", async () => {
    expect(crabagentNothingToCompact({ _meta: { sandcrab: { reason: "manual", nothingToCompact: true } } })).toBe(true);
    expect(crabagentNothingToCompact({ _meta: { sandcrab: { reason: "manual" } } })).toBe(false);
    const cu = (status: string, sandcrab: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
      update: { sessionUpdate: "compaction_update", compactionId: "cmp_0", status, _meta: { sandcrab }, ...extra },
    });
    const nothing = request({
      turn: [
        cu("in_progress", { reason: "manual" }),
        cu("failed", { reason: "manual", nothingToCompact: true }, { error: "nothing to compact: the conversation is too short to summarise" }),
        { stop: "end_turn" },
      ],
    });
    const a = await run(nothing);
    expect(a.events.filter((e) => e.kind === "error" || e.kind === "compacted")).toEqual([]);
    const failed = request({
      turn: [cu("in_progress", { reason: "auto" }), cu("failed", { reason: "auto" }, { error: "compaction failed, the conversation is unchanged: x" }), { stop: "end_turn" }],
    });
    const b = await run(failed);
    expect(b.events.filter((e) => e.kind === "error")).toEqual([expect.objectContaining({ kind: "error", fatal: false })]);
  });

  it("manual compaction is on for every provider (Sandcrab 0.4.2 runs a bare /compact)", () => {
    for (const p of ["anthropic", "openrouter", "openai"] as const) {
      expect(capabilitiesOf(p).manualCompact).toBe(true);
      expect(capabilitiesOf(p).compaction).toBe("self");
    }
  });

  it("a compact run resumes the session with a bare /compact and records crabagent's counts as manual", async () => {
    const cu = (status: string, sandcrab: Record<string, unknown>) => ({
      update: { sessionUpdate: "compaction_update", compactionId: "cmp_2", status, _meta: { sandcrab } },
    });
    const base = request({
      request: { conversationId: "sess-earlier", skills: [SKILL], stateDir: temp() },
      turn: [
        cu("in_progress", { reason: "manual" }),
        { update: { sessionUpdate: "usage_update", used: 2_100, size: 200_000 } },
        cu("completed", { reason: "manual", method: "summary", tokensBefore: 9_400, tokensAfter: 2_100 }),
        { stop: "end_turn" },
      ],
    });
    const req = compactRequest(base);
    const { events } = await run(req);
    expect(sent(req, "session/resume")[0]).toMatchObject({ sessionId: "sess-earlier" });
    expect(sent(req, "session/prompt")[0]!.prompt).toEqual([{ type: "text", text: "/compact" }]);
    expect(events.filter((e) => e.kind === "compacted")).toEqual([
      { kind: "compacted", trigger: "manual", preTokens: 9_400, postTokens: 2_100, postTokensEstimated: true },
    ]);
    expect(events.filter((e) => e.kind === "error")).toEqual([]);
    // Known (#553 review): a compact run gets no skills index, so its appended prompt is not the
    // chat's and the prompt cache misses once. Documented, not fixed.
    expect(JSON.stringify(sent(req, "session/resume")[0]!.systemPrompt ?? null)).not.toContain(SKILLS_INDEX_HEAD);
  });
});

describe("cost", () => {
  it("Anthropic: the run's own cost, not the session's running total", async () => {
    const profile = profileOf({ provider: "anthropic" });
    const req = request({ profile, request: { model: "claude-haiku-5-5" }, turn: [usage({ sessionUsd: 0.75, runUsd: 0.25 }), ...FAKE_ACP_TURNS.reply] });
    const { events } = await run(req, { profile });
    expect(events.filter((e) => e.kind === "cost")).toEqual([{ kind: "cost", microusd: 250_000, mode: "total", estimated: false }]);
    expect(events.find((e) => e.kind === "context")).toEqual({ kind: "context", usedTokens: 1200, limitTokens: 200_000 });
  });

  it("no cost without the run's figure: the session total is never taken for it", () => {
    expect(crabagentCost({ cost: { amount: 0.75, currency: "USD" }, _meta: { sandcrab: { costKnown: false } } })).toBeNull();
    expect(crabagentCost({ cost: { amount: 0.75, currency: "USD" } })).toBeNull();
  });

  it("OpenRouter: what OpenRouter billed the run (crabagent reads its `usage.cost`)", async () => {
    expect(capabilitiesOf("openrouter").cost).toBe("exact");
    const req = request({ turn: [usage({ sessionUsd: 0.75, runUsd: 0.031 }), ...FAKE_ACP_TURNS.reply] });
    const { events } = await run(req);
    expect(events.filter((e) => e.kind === "cost")).toEqual([{ kind: "cost", microusd: 31_000, mode: "total", estimated: false }]);
  });

  it("any other provider reports none, so the engine estimates", async () => {
    for (const provider of ["opencode", "openai", "openai-compatible"] as const) expect(capabilitiesOf(provider).cost).toBe("none");
    expect(capabilitiesOf("anthropic").cost).toBe("exact");
    const profile = profileOf({ provider: "opencode" });
    const req = request({ profile, request: { model: "kimi-k3" }, turn: [usage({ sessionUsd: 0.75, runUsd: 0.25 }), ...FAKE_ACP_TURNS.reply] });
    const { events } = await run(req, { profile });
    expect(events.filter((e) => e.kind === "cost")).toEqual([]);
  });
});

describe("tokens", () => {
  // What crabagent answers `session/prompt` with (`usage_json`, crates/sandcrab-agent/src/acp/map.rs):
  // `inputTokens` are the uncached prompt tokens; cache reads and writes are counted apart.
  const answer = { inputTokens: 8, outputTokens: 2033, cachedReadTokens: 41_500, cachedWriteTokens: 9_300, totalTokens: 52_841 };

  it("input is every token the model read: uncached, cache reads and cache writes", async () => {
    const req = request({ turn: [say("Done."), { stop: "end_turn", usage: answer }] });
    const { events } = await run(req);
    // The cache reads and writes inside it are split out, for their own prices (#359).
    expect(events.filter((e) => e.kind === "usage")).toEqual([
      { kind: "usage", inputTokens: 8 + 41_500 + 9_300, outputTokens: 2033, cacheReadTokens: 41_500, cacheWriteTokens: 9_300, mode: "total" },
    ]);
  });

  it("reads an answer without the cache counts, and none without the plain ones", () => {
    expect(crabagentUsage({ inputTokens: 10, outputTokens: 2 })).toEqual({ inputTokens: 10, outputTokens: 2 });
    expect(crabagentUsage({ inputTokens: 10, outputTokens: 2, cachedReadTokens: -1, cachedWriteTokens: "3" })).toEqual({ inputTokens: 10, outputTokens: 2 });
    expect(crabagentUsage({ inputTokens: 10, outputTokens: 2, cachedReadTokens: 5 })).toEqual({ inputTokens: 15, outputTokens: 2, cacheReadTokens: 5 });
    expect(crabagentUsage({ outputTokens: 2, cachedReadTokens: 5 })).toBeNull();
    expect(crabagentUsage({ inputTokens: 10 })).toBeNull();
  });

  // #402: crabagent sends one `usage_update` per model request (`EventKind::Usage`), then runs that
  // answer's tool calls in parallel. The engine's own guess reads the whole context again on every
  // tool call (ACP's only "turn"), so three parallel searches were charged three reads of one
  // request, and the run's tokens only came with the answer, after the cap had stopped it.
  it("counts each model request once, as it happens, whatever its tool calls", async () => {
    const window = (used: number, extra: Record<string, unknown> = {}) => ({ update: { sessionUpdate: "usage_update", used, size: 128_000, ...extra } });
    const call = (id: string) => [
      { update: { sessionUpdate: "tool_call", toolCallId: id, title: `search ${id}`, kind: "search", status: "in_progress" } },
      { update: { sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" } },
    ];
    const compaction = { reason: "auto", tokensBefore: 30_000, tokensAfter: 9_000 };
    const profile = profileOf({ provider: "opencode" });
    const req = request({
      profile,
      request: { model: "kimi-k3" },
      turn: [
        window(20_000),
        ...call("a"),
        ...call("b"),
        ...call("c"),
        window(30_000),
        ...call("d"),
        ...call("e"),
        // A compaction is no request of its own: its summary request sent its own update.
        window(9_000, { _meta: { sandcrab: { compaction } } }),
        window(12_000),
        say("Done."),
        { stop: "end_turn", usage: answer },
      ],
    });
    const { events } = await run(req, { profile });
    expect(events.filter((e) => e.kind === "turn")).toHaveLength(5);
    expect(events.filter((e) => e.kind === "usage")).toEqual([
      { kind: "usage", inputTokens: 20_000, outputTokens: 0, mode: "delta" },
      { kind: "usage", inputTokens: 30_000, outputTokens: 0, mode: "delta" },
      { kind: "usage", inputTokens: 12_000, outputTokens: 0, mode: "delta" },
      { kind: "usage", inputTokens: 8 + 41_500 + 9_300, outputTokens: 2033, cacheReadTokens: 41_500, cacheWriteTokens: 9_300, mode: "total" },
    ]);
  });

  it("reads a request's tokens from `used`, never from a compaction or a bad count", () => {
    expect(crabagentRequestUsage({ used: 1200, size: 200_000 })).toEqual({ inputTokens: 1200, outputTokens: 0 });
    expect(crabagentRequestUsage({ used: 0 })).toEqual({ inputTokens: 0, outputTokens: 0 });
    expect(crabagentRequestUsage({ used: 9000, _meta: { sandcrab: { compaction: { reason: "auto" } } } })).toBeNull();
    for (const used of [-1, "1200", Number.NaN, undefined]) expect(crabagentRequestUsage({ used })).toBeNull();
  });

  // sandcrab#55: each `usage_update` carries the request's own split in `_meta.sandcrab.usage` (#489).
  it("reads a request's split from `_meta.sandcrab.usage`, cache reads and writes apart", () => {
    const usage = { inputTokens: 5_000, cachedReadTokens: 34_000, cachedWriteTokens: 600, outputTokens: 1_000, totalTokens: 40_600 };
    expect(crabagentRequestUsage({ used: 40_600, _meta: { sandcrab: { usage } } })).toEqual({
      inputTokens: 5_000 + 34_000 + 600,
      outputTokens: 1_000,
      cacheReadTokens: 34_000,
      cacheWriteTokens: 600,
    });
    expect(crabagentRequestUsage({ used: 6_000, _meta: { sandcrab: { usage: { inputTokens: 5_000, outputTokens: 1_000 } } } })).toEqual({
      inputTokens: 5_000,
      outputTokens: 1_000,
    });
  });

  it("never counts a compaction's update, split or not", () => {
    expect(crabagentRequestUsage({ used: 9_000, _meta: { sandcrab: { compaction: {}, usage: { inputTokens: 1, outputTokens: 1 } } } })).toBeNull();
  });

  it("falls back to `used` when the split is missing a count or has a bad one", () => {
    for (const usage of [
      { inputTokens: 5_000 },
      { inputTokens: -1, outputTokens: 1_000 },
      { inputTokens: 5_000, outputTokens: "1000" },
      { inputTokens: Number.NaN, outputTokens: 1_000 },
      "40000",
      null,
    ])
      expect(crabagentRequestUsage({ used: 40_000, _meta: { sandcrab: { usage } } })).toEqual({ inputTokens: 40_000, outputTokens: 0 });
  });
});

/** Every file under `dir`, recursively. */
const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? filesUnder(p) : e.isFile() ? [p] : [];
  });

/** The path crabagent's client adds to its base URL, per provider (`crates/sandcrab-agent/src/llm/`). */
const CLIENT_PATH: Record<RoutedProvider, string> = {
  anthropic: "/v1/messages",
  openrouter: "/chat/completions",
  opencode: "/chat/completions",
  "opencode-go": "/chat/completions",
  openai: "/responses",
};
type RoutedProvider = "anthropic" | "openrouter" | "opencode" | "opencode-go" | "openai";
const ROUTED: RoutedProvider[] = ["openrouter", "openai", "opencode", "opencode-go", "anthropic"];
const PROXY = { url: "http://127.0.0.1:4423", token: `polvo-run-${"p".repeat(64)}` };

describe("the model proxy", () => {
  it.each(ROUTED)("%s: the run gets the proxy's URL and token, never the key (argv, env, run files)", async (provider) => {
    const profile = profileOf({ provider });
    const req = request({ profile, request: { model: "some-model", modelProxy: PROXY } });
    const { events } = await run(req, { profile });
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    const { env, argv } = launched(req);
    const keyVar = CRABAGENT_KEY_ENV[provider];
    expect(env[keyVar]).toBe(PROXY.token);
    expect(env).toMatchObject({ NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" });
    if (provider === "anthropic") {
      expect(env.ANTHROPIC_BASE_URL).toBe(PROXY.url);
      expect(env.SANDCRAB_AGENT_BASE_URL).toBeUndefined();
    } else {
      expect(env.SANDCRAB_AGENT_BASE_URL).toBe(`${PROXY.url}/v1`);
      expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    }
    // The key is nowhere the process or the run can read it.
    expect(argv.join(" ")).not.toContain(API_KEY);
    expect(argv.join(" ")).not.toContain(PROXY.token);
    expect(JSON.stringify(env)).not.toContain(API_KEY);
    const files = filesUnder(dirname(req.runDir));
    // The fake's record (its argv and env) is among them, and the token in it shows they were read.
    expect(files).toContain(req.env.FAKE_ACP_RECORD);
    expect(files.some((f) => readFileSync(f, "utf8").includes(PROXY.token))).toBe(true);
    expect(files.filter((f) => readFileSync(f, "utf8").includes(API_KEY))).toEqual([]);
  });

  it.each(ROUTED)("%s: crabagent's request lands on the proxy's one route, forwarded to the provider", (provider) => {
    const up = crabagentUpstreamAuth({ provider, baseUrl: null }, { kind: "secret", value: API_KEY })!;
    const env = profileOf({ provider }).proxyEnv!(PROXY);
    const base = provider === "anthropic" ? env.ANTHROPIC_BASE_URL! : env.SANDCRAB_AGENT_BASE_URL!;
    // What crabagent posts to, as the proxy sees it: the route, and the URL the proxy forwards to.
    const path = new URL(`${base}${CLIENT_PATH[provider]}`).pathname;
    expect(up.routes).toEqual([`POST ${path}`]);
    expect(`${up.baseUrl}${path}`).toBe(`${CRABAGENT_UPSTREAMS[provider]!.defaultBaseUrl}${CLIENT_PATH[provider]}`);
  });

  it("lends the key to the proxy in the provider's own header, with the same routes as pi's providers", () => {
    const key = { kind: "secret", value: API_KEY } as const;
    const of = (provider: RoutedProvider) => crabagentUpstreamAuth({ provider, baseUrl: null }, key);
    expect(of("anthropic")).toEqual({ baseUrl: "https://api.anthropic.com", headers: { "x-api-key": API_KEY }, routes: ["POST /v1/messages"] });
    expect(of("openrouter")).toEqual({ baseUrl: "https://openrouter.ai/api", headers: { authorization: `Bearer ${API_KEY}` }, routes: ["POST /v1/chat/completions"] });
    expect(of("openai")).toEqual({ baseUrl: "https://api.openai.com", headers: { authorization: `Bearer ${API_KEY}` }, routes: ["POST /v1/responses"] });
    expect(of("opencode")).toEqual({ baseUrl: "https://opencode.ai/inference/openai", headers: { authorization: `Bearer ${API_KEY}` }, routes: ["POST /v1/chat/completions"] });
    expect(of("opencode-go")).toEqual({ baseUrl: "https://opencode.ai/inference/go/openai", headers: { authorization: `Bearer ${API_KEY}` }, routes: ["POST /v1/chat/completions"] });
    expect(crabagentUpstreamAuth({ provider: "openrouter", baseUrl: null }, { kind: "none" })).toBeNull();
    expect(crabagentUpstreamAuth({ provider: "openrouter", baseUrl: null }, { kind: "secret", value: "" })).toBeNull();
  });

  it("the harness lends the stored key to the engine's grant, never to the run", async () => {
    const h = harness({ profile: profileOf({ provider: "openrouter" }) });
    expect(await h.withUpstreamAuth!((u) => u)).toEqual({
      baseUrl: "https://openrouter.ai/api",
      headers: { authorization: `Bearer ${API_KEY}` },
      routes: ["POST /v1/chat/completions"],
    });
  });

  it("a preset given its own default base URL is still routed; any other base URL is not", () => {
    expect(crabagentRouteOf({ provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1/" })).toBe(CRABAGENT_UPSTREAMS.openrouter);
    expect(crabagentRouteOf({ provider: "openrouter", baseUrl: "https://gateway.example/openrouter/v1" })).toBeNull();
    expect(crabagentRouteOf({ provider: "opencode", baseUrl: "https://opencode.ai/inference/go/openai/v1" })).toBeNull();
    expect(crabagentRouteOf({ provider: "openai-compatible", baseUrl: "https://llm.example/v1" })).toBeNull();
    expect(crabagentRouteOf({ provider: "anthropic", baseUrl: null })).toBe(CRABAGENT_UPSTREAMS.anthropic);
  });

  it("a proxied preset with its own default base URL gets the proxy's, not that one", async () => {
    const profile = profileOf({ provider: "openai", baseUrl: "https://api.openai.com/v1" });
    const req = request({ profile, request: { model: "gpt-5.4-mini", modelProxy: PROXY } });
    await run(req, { profile });
    expect(launched(req).env.SANDCRAB_AGENT_BASE_URL).toBe(`${PROXY.url}/v1`);
  });

  it("an unroutable provider has no proxy route: no grant, and its key in the process's environment", async () => {
    for (const o of [
      { provider: "openai-compatible", baseUrl: "https://llm.example/v1" },
      { provider: "openrouter", baseUrl: "https://gateway.example/openrouter/v1" },
    ] as const) {
      const profile = profileOf(o);
      expect("proxyEnv" in profile).toBe(false);
      expect("upstreamAuth" in profile).toBe(false);
      expect("withUpstreamAuth" in harness({ profile })).toBe(false);
      const req = request({ profile, request: { model: "m" } });
      await run(req, { profile });
      expect(launched(req).env.SANDCRAB_AGENT_BASE_URL).toBe(o.baseUrl);
      expect(launched(req).env[CRABAGENT_KEY_ENV[o.provider]]).toBe(API_KEY);
    }
  });
});

describe("the key under polvo's isolation (crabagent's tools in its own process)", () => {
  const routed = { provider: "openrouter", baseUrl: null } as const;
  const open = { provider: "openai-compatible", baseUrl: "https://llm.example/v1" } as const;

  it("crabagent's own sandbox (docker, libkrun) runs the tools apart from the key: nothing is refused", () => {
    expect(isOwnSandbox("docker")).toBe(true);
    expect(isOwnSandbox("libkrun")).toBe(true);
    expect(isOwnSandbox(null)).toBe(false);
    for (const o of [routed, open]) for (const proxied of [true, false]) expect(crabagentKeyRefusal(o, { ownSandbox: true, proxied })).toBeNull();
  });

  it("an unroutable provider is refused: its key would sit in the process the tools run in", () => {
    for (const proxied of [true, false]) {
      expect(crabagentKeyRefusal(open, { ownSandbox: false, proxied })).toBe(UNROUTABLE_PROVIDER);
      expect(crabagentKeyRefusal({ provider: "opencode", baseUrl: "https://opencode.ai/inference/go/openai/v1" }, { ownSandbox: false, proxied })).toBe(UNROUTABLE_PROVIDER);
    }
  });

  it("a routable provider runs only through the proxy, never on the key when the proxy is down", () => {
    for (const provider of ROUTED) {
      expect(crabagentKeyRefusal({ provider, baseUrl: null }, { ownSandbox: false, proxied: true })).toBeNull();
      expect(crabagentKeyRefusal({ provider, baseUrl: null }, { ownSandbox: false, proxied: false })).toBe(NO_MODEL_PROXY);
    }
  });

  it("a run meets the rule before anything starts, for any backend that is not crabagent's own sandbox", async () => {
    // A run user, and the run launcher bound (it runs the scripted agent as the test's own user).
    const runAs = { uid: process.getuid!(), gid: process.getgid!() };
    const unbind = bindRunLauncher(createFakeLauncher());
    try {
      const refused = async (over: Partial<CrabagentProfileOptions>, message: string, modelProxy: RunRequest["modelProxy"]) => {
        const profile = profileOf({ backend: "polvo", ...over });
        const req = request({ profile, request: { model: "m", modelProxy, runAs } });
        const { events } = await run(req, { profile });
        expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
        expect((last(events) as { message: string }).message).toContain(message);
        expect(started(req)).toBe(false);
      };
      await refused(open, UNROUTABLE_PROVIDER, PROXY);
      await refused(routed, NO_MODEL_PROXY, undefined);
      const profile = profileOf({ backend: "polvo", ...routed });
      const req = request({ profile, request: { modelProxy: PROXY, runAs } });
      const { events } = await run(req, { profile });
      expect(last(events)).toMatchObject({ kind: "result", ok: true });
      expect(JSON.stringify(launched(req))).not.toContain(API_KEY);
    } finally {
      unbind();
    }
  });

  it("the health check is not a run: it is not refused, and it runs no tool", async () => {
    const profile = profileOf({ backend: "polvo", ...routed });
    const home = temp();
    const script = join(home, "script.json");
    writeFileSync(script, JSON.stringify(fakeAcpScript(profile, [])));
    const health = await harness({ profile }).probe({ env: { ...buildHarnessEnv({ home }), FAKE_ACP_SCRIPT: script } });
    expect(health.status).toBe("ok");
  });

  it("without a backend the launch still says to choose one", () => {
    const profile = profileOf({ backend: null, ...open });
    expect(profile.runRefusal!(request({ profile }))).toBeNull();
  });

  it("the sentences say what to do", () => {
    expect(UNROUTABLE_PROVIDER).toMatch(/OpenRouter, OpenAI, OpenCode Go, OpenCode Console, SubQ or Anthropic/);
    expect(NO_MODEL_PROXY).toMatch(/model proxy/);
    // No token reaches the profile both when no key is saved and when the proxy is down: name both.
    expect(NO_MODEL_PROXY).toMatch(/no API key is saved on the crabagent plugin page/);
    expect(NO_MODEL_PROXY).toMatch(/the proxy is off or down/);
    expect(NO_MODEL_PROXY).not.toMatch(/proxy is not running/);
  });
});

describe("where the process starts", () => {
  it("on the host: a sandbox launcher bound for harness runs never sees crabagent", async () => {
    const sandbox = createFakeLauncher();
    const local = createFakeLauncher();
    const unbindRuns = bindRunLauncher(sandbox);
    const unbindLocal = bindLauncher(local);
    try {
      const req = request();
      const { events } = await run(req);
      expect(last(events)).toMatchObject({ kind: "result", ok: true });
      expect(sandbox.spawns()).toEqual([]);
      expect(local.spawns()).toHaveLength(1);
      // Still a run, not the host's own identity: the local launcher drops to the run user.
      expect(local.spawns()[0]!.as.kind).toBe("run");
    } finally {
      unbindLocal();
      unbindRuns();
    }
  });
});

describe("reservedEnv (#394)", () => {
  it("polvo backend: only the active provider's key variable", () => {
    expect(crabagentProfile(options({ backend: "polvo", provider: "openrouter" })).reservedEnv).toEqual(["OPENROUTER_API_KEY"]);
    expect(crabagentProfile(options({ backend: "polvo", provider: "openai" })).reservedEnv).toEqual(["OPENAI_API_KEY"]);
    expect(crabagentProfile(options({ backend: "polvo", provider: "anthropic" })).reservedEnv).toEqual(["ANTHROPIC_API_KEY"]);
  });

  it("its own sandbox: every credential proxy variable, since its commands run where the host's loopback is not", () => {
    for (const backend of ["libkrun", "docker"] as const)
      expect(crabagentProfile(options({ backend, provider: "anthropic" })).reservedEnv).toEqual(
        expect.arrayContaining(["OPENROUTER_BASE_URL", "OPENROUTER_API_BASE", "OPENROUTER_API_KEY", "OPENAI_BASE_URL", "OPENAI_API_BASE", "OPENAI_API_KEY"]),
      );
  });
});
