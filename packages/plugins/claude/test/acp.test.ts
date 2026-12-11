// The `acp` transport against the kernel's scripted ACP agent (`fake-acp.mjs`): harness
// conformance, the `_meta.claudeCode.options` it sends, tokens off argv, the runs that stay on
// `cli`, a missing pinned CLI, approvals (computer runs: acp-computer.test.ts). No real adapter,
// CLI or network.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  FAKE_ACP_PATH,
  FAKE_ACP_TURNS,
  fakeAcpFixtures,
  fakeAcpRecord,
  fakeAcpRequest,
  permissionStep,
} from "@polvo/acp/testing";
import type {
  Harness,
  RunHandle,
  RunPermissionRequest,
  RunPermissionsService,
  RunRequest,
} from "@polvo/kernel";
import { failedHandle } from "@polvo/kernel/harness";
import {
  collectRun,
  createMemoryLogger,
  createTestHost,
  FAKE_CLI_PATH,
  harnessConformance,
  registerConformance,
  type HarnessFixtures,
  removeRunDirs,
  tempRunRequest,
  testSpace,
} from "@polvo/kernel/testing";

import {
  CLAUDE_ACP_BIN,
  CLAUDE_CLI_BIN,
  claudeAcpOptions,
  claudeAcpProfile,
  claudeAppTool,
  claudeModelValue,
  claudeSameModel,
  NODE_BIN,
  type ClaudeAcpProfileOptions,
} from "../src/acp.js";
import { createClaudeAcpHarness, staysOnCli, type ClaudeAcpHarnessOptions } from "../src/acp-harness.js";
import { buildClaudeArgs, claudeRules, readableSkillsDirOf } from "../src/args.js";
import { fixedAuth } from "../src/auth.js";
import { CLAUDE_ATTACHMENTS_LINE, createClaudeHarness } from "../src/harness.js";
import { belowAcpMinCli, CLAUDE_ACP_MIN_CLI, CLAUDE_ACP_PIN, CLAUDE_CLI_PIN } from "../src/pin.js";
import { createClaudePlugin } from "../src/plugin.js";
import { claudeStepKind } from "../src/step-kind.js";
import { fixture } from "./support.js";

const TOKEN = "sk-ant-oat01-acp-conformance-secret";
const MCP_TOKEN = "m".repeat(64);
const MCP = { name: "polvo" as const, url: "http://127.0.0.1:1/mcp", token: MCP_TOKEN, tools: ["page_publish"] };
const PROFILE_OPTIONS: ClaudeAcpProfileOptions = { sandbox: null, buildPath: [], extraAllowedTools: [] };
const PROFILE = claudeAcpProfile(PROFILE_OPTIONS);
const BINS = { [CLAUDE_ACP_BIN]: FAKE_ACP_PATH, [CLAUDE_CLI_BIN]: FAKE_CLI_PATH, [NODE_BIN]: process.execPath };

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

// The recorded signed-in probe (CLI 2.1.322) at the pinned version: `acp` refuses CLIs below 2.1.323.
const probeDir = mkdtempSync(join(tmpdir(), "polvo-claude-acp-probe-"));
const PROBE_SIGNED_IN = join(probeDir, "probe-signed-in.txt");
writeFileSync(PROBE_SIGNED_IN, readFileSync(fixture("probe-signed-in.txt"), "utf8").replace("2.1.322", CLAUDE_CLI_PIN.version));
afterAll(() => rmSync(probeDir, { recursive: true, force: true }));

interface Asked extends RunPermissionsService {
  asked: RunPermissionRequest[];
  allowedLog: RunPermissionRequest[];
}

function permissions(allow = true): Asked {
  const p: Asked = {
    asked: [],
    allowedLog: [],
    ask(_s, _r, request) {
      p.asked.push(request);
      return Promise.resolve({ allow, message: allow ? "" : "Not now." });
    },
    allowed(_s, _r, request) {
      p.allowedLog.push(request);
    },
  };
  return p;
}

function harness(over: Partial<ClaudeAcpHarnessOptions> = {}): Harness {
  const auth = fixedAuth({ kind: "token", value: TOKEN });
  const credential: { apiKey: boolean | null } = { apiKey: null };
  return createClaudeAcpHarness({
    cli: createClaudeHarness({ bin: FAKE_CLI_PATH, auth, credential }),
    credential,
    auth,
    bins: BINS,
    approvals: "ask",
    permissions: permissions(),
    space: testSpace(),
    log: createMemoryLogger(),
    profile: PROFILE_OPTIONS,
    settleMs: 300,
    ...over,
  });
}

/** The `model` values adapter 0.112.0 lists for a session started without one (probed 2026-11-30). */
const ADAPTER_MODELS = ["default", "sonnet", "fable", "opus", "haiku"];

function request(o: { turn?: unknown[]; request?: Partial<RunRequest>; script?: Record<string, unknown> } = {}) {
  return fakeAcpRequest({
    profile: PROFILE,
    turn: o.turn ?? FAKE_ACP_TURNS.reply,
    made,
    request: { mcp: MCP, ...o.request },
    script: { models: ADAPTER_MODELS, ...o.script },
  });
}

const run = async (h: Harness, req: RunRequest) =>
  collectRun(await (req.conversationId ? h.resume(req) : h.start(req)));
const sent = (req: RunRequest, method: string) =>
  fakeAcpRecord(req)
    .filter((m) => m.method === method)
    .map((m) => m.params as Record<string, unknown>);
const optionsSent = (req: RunRequest, method = "session/new") =>
  ((sent(req, method)[0]?._meta as { claudeCode: { options: Record<string, unknown> } }).claudeCode.options);

/** The base's fixtures, with a reply that reports its cost: Claude's cost is `exact`. */
function conformanceFixtures(): HarnessFixtures {
  const base = fakeAcpFixtures(PROFILE, { made, secrets: [TOKEN] });
  const cost = { update: { sessionUpdate: "usage_update", used: 10, size: 1000, cost: { amount: 0.01, currency: "USD" } } };
  // The sign-in half of the probe is the `cli` check: the fake CLI prints the pinned version.
  const probe = base.probe ? { ...base.probe, env: { ...base.probe.env, FAKE_CLI_FIXTURE: PROBE_SIGNED_IN } } : undefined;
  return {
    ...base,
    ...(probe ? { probe } : {}),
    request(scenario) {
      const req = base.request(scenario) as RunRequest;
      if (scenario !== "reply") return req;
      return fakeAcpRequest({ profile: PROFILE, turn: [cost, ...FAKE_ACP_TURNS.reply], made, request: { mcp: req.mcp } });
    },
  };
}

describe("claude acp harness conformance", () => {
  registerConformance(harnessConformance(() => harness(), conformanceFixtures()), it);
});

describe("the session claude-agent-acp gets", () => {
  it("launches node <adapter> with polvo's pinned CLI; no token on argv, the MCP one only in session/new", async () => {
    const req = request();
    const { events } = await run(harness(), req);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    const [first] = fakeAcpRecord(req) as [{ argv: string[]; env: Record<string, string> }];
    expect(JSON.stringify(first.argv)).not.toContain(MCP_TOKEN);
    expect(JSON.stringify(first.argv)).not.toContain(TOKEN);
    expect(JSON.stringify(first.env)).not.toContain(MCP_TOKEN);
    expect(first.env.CLAUDE_CODE_EXECUTABLE).toBe(FAKE_CLI_PATH);
    expect(first.env.CLAUDE_CODE_THINKING_DISPLAY).toBe("summarized");
    expect(first.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe("false");
    expect(first.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
    expect(first.env.DISABLE_UPDATES).toBe("1");
    expect(first.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS).toBe("1");
    expect(first.env.BASH_DEFAULT_TIMEOUT_MS).toBe("600000");
    expect(first.env.BASH_MAX_TIMEOUT_MS).toBeUndefined();
    const opened = sent(req, "session/new")[0]!;
    expect(opened.mcpServers).toEqual([
      { type: "http", name: "polvo", url: MCP.url, headers: [{ name: "Authorization", value: `Bearer ${MCP_TOKEN}` }] },
    ]);
    expect(JSON.stringify(opened._meta)).not.toContain(MCP_TOKEN);
    expect(optionsSent(req)).toMatchObject({ mcpServersDelivery: "initialize", allowDangerouslySkipPermissions: false, settingSources: [], strictMcpConfig: true });
  });

  it("through the model proxy: the proxy's URL and run token, no sign-in, no IS_SANDBOX", async () => {
    const proxyToken = "p".repeat(48);
    const req = request({ request: { modelProxy: { url: "http://127.0.0.1:3/anthropic", token: proxyToken } } });
    req.env = { ...req.env, IS_SANDBOX: "1", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-in-the-run-env" };
    await run(harness(), req);
    const [first] = fakeAcpRecord(req) as [{ argv: string[]; env: Record<string, string> }];
    expect(first.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:3/anthropic");
    expect(first.env.ANTHROPIC_AUTH_TOKEN).toBe(proxyToken);
    expect(first.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(first.env.IS_SANDBOX).toBeUndefined();
    expect(JSON.stringify(first.argv)).not.toContain(proxyToken);
  });

  it("hardens with the adapter's mode ids and sets a model by its alias", async () => {
    const req = request({ request: { model: "claude-haiku-5-5" } });
    await run(harness(), req);
    expect(sent(req, "session/set_mode")[0]).toMatchObject({ modeId: "acceptEdits" });
    expect(sent(req, "session/set_config_option")[0]).toMatchObject({ configId: "model", value: "haiku" });
    expect(optionsSent(req)).not.toHaveProperty("model");
  });

  describe("Fable (the adapter would not take it back once started with its full id)", () => {
    const fable = (script: Record<string, unknown> = {}) => request({ request: { model: "claude-fable-5-2" }, script });

    it("puts no model in the session's options, sets the alias and runs", async () => {
      const req = fable();
      const { events } = await run(harness(), req);
      expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
      expect(optionsSent(req)).not.toHaveProperty("model");
      expect(sent(req, "session/set_config_option")).toEqual([{ sessionId: "sess-1", configId: "model", value: "fable" }]);
    });

    it("the full id echoed for the alias sent passes", async () => {
      const req = fable({ configEcho: { fable: "claude-fable-5-2" } });
      const { events } = await run(harness(), req);
      expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    });

    it("a session that lists Fable under its full id only gets the full id; the alias echoed passes", async () => {
      const req = fable({ models: ["default", "opus", "claude-fable-5-2", "sonnet", "haiku"], configEcho: { "claude-fable-5-2": "fable" } });
      const { events } = await run(harness(), req);
      expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
      expect(sent(req, "session/set_config_option")[0]).toMatchObject({ configId: "model", value: "claude-fable-5-2" });
    });

    it("another model echoed is fatal and nothing is prompted", async () => {
      for (const echoed of ["default", "opus"]) {
        const req = fable({ configEcho: { fable: echoed } });
        const { events } = await run(harness(), req);
        expect(events.at(-1)).toEqual({
          kind: "error",
          message: 'Claude Code did not accept the model "fable" polvo set, so the run was not started.',
          fatal: true,
          retry: false,
        });
        expect(sent(req, "session/prompt")).toEqual([]);
      }
    });
  });

  it("a resumed session gets the options, the model again and the same system prompt; context in the prompt", async () => {
    const first = request({ request: { instructions: "Be brief.", context: "Now: 1" } });
    await run(harness(), first);
    const req = request({
      request: { conversationId: "sess-9", model: "claude-opus-5-5", instructions: "Be brief.", context: "Now: 2" },
      script: { modelAfterLoad: "fable" },
    });
    const { events } = await run(harness(), req);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    const resumed = sent(req, "session/resume")[0]!;
    expect(JSON.stringify(resumed.systemPrompt)).toBe(JSON.stringify(sent(first, "session/new")[0]!.systemPrompt));
    expect(resumed.systemPrompt).toEqual({ mode: "append", content: [{ type: "text", text: "Be brief." }] });
    const prompt = sent(req, "session/prompt")[0]!.prompt as { text: string }[];
    expect(prompt[0]!.text).toMatch(/^<polvo-context-[0-9a-f]{16}>\n[\s\S]*\nNow: 2\n/);
    expect(optionsSent(req, "session/resume")).toMatchObject({ allowDangerouslySkipPermissions: false });
    expect(sent(req, "session/set_config_option")[0]).toMatchObject({ value: "opus" });
  });

  it("names the Read tool above the attachments", async () => {
    const req = request({ request: { attachments: [{ path: "uploads/a.png", mime: "image/png" }] } });
    await run(harness(), req);
    const prompt = sent(req, "session/prompt")[0]!.prompt as { text: string }[];
    expect(prompt[0]!.text).toContain(`${CLAUDE_ATTACHMENTS_LINE}\n- uploads/a.png (image/png)`);
  });

  it("without a state folder, writes the skills plugin in the run folder", async () => {
    const skills = [{ name: "Site builder", description: "Builds.", body: "# Site\nBuild." }];
    const req = request({ request: { skills } });
    await run(harness(), req);
    expect(optionsSent(req).plugins).toEqual([{ type: "local", path: `${req.runDir}/claude-plugin` }]);
    expect((optionsSent(req).tools as string[]).includes("Skill")).toBe(true);
  });

  it("places the skills plugin in the state folder's hashed folder, kept when the run ends or fails", async () => {
    const skills = [{ name: "Site builder", description: "Builds.", body: "# Site\nBuild." }];
    const withState = (turn?: unknown[], over: Partial<RunRequest> = {}) => {
      const req = request({ request: { skills, ...over }, ...(turn ? { turn } : {}) });
      req.stateDir = join(req.workdir, "..", "state");
      mkdirSync(req.stateDir);
      return req;
    };
    const req = withState();
    await run(harness(), req);
    const plugin = readableSkillsDirOf(req)!;
    expect(plugin).toMatch(new RegExp(`^${join(resolve(req.stateDir!), "claude", "skills")}/[0-9a-f]{32}$`));
    expect(optionsSent(req).plugins).toEqual([{ type: "local", path: plugin }]);
    expect(readFileSync(join(plugin, "skills", "site-builder", "SKILL.md"), "utf8")).toContain("Build.");
    expect(readdirSync(join(req.stateDir!, "claude"))).toEqual(["skills"]);
    // An adapter that crashes mid-turn leaves the folder for the next run.
    const failed = withState(FAKE_ACP_TURNS.crash);
    const { events } = await run(harness(), failed);
    expect(events.at(-1)).toMatchObject({ kind: "error" });
    expect(existsSync(join(readableSkillsDirOf(failed)!, ".claude-plugin", "plugin.json"))).toBe(true);
    // A bad skill file refuses the run before any process, and leaves nothing in the state folder.
    const bad = withState(undefined, {
      skills: [{ name: "bad", description: "d", body: "b", files: [{ path: "../../escape.md", content: "x" }] }],
    });
    const refusedRun = await run(harness(), bad);
    expect(refusedRun.events.at(-1)).toMatchObject({ kind: "error", fatal: true });
    expect(readdirSync(bad.stateDir!)).toEqual([]);
    expect(existsSync(join(bad.workdir, "..", "escape.md"))).toBe(false);
  });

  it("reads the cost from usage_update, exact", async () => {
    const turn = [
      { update: { sessionUpdate: "usage_update", used: 10, size: 100, cost: { amount: 0.25, currency: "USD" } } },
      { stop: "end_turn" },
    ];
    const { events } = await run(harness(), request({ turn }));
    expect(events.find((e) => e.kind === "cost")).toEqual({ kind: "cost", microusd: 250_000, mode: "total", estimated: false });
  });
});

describe("_meta.claudeCode.options", () => {
  const fixed = (over: Partial<RunRequest> = {}): RunRequest => {
    const req = tempRunRequest({ mcp: MCP, ...over });
    made.push(req);
    return req;
  };

  it("edit: the cli transport's tools and rules, no settings sources, bypass off, limits", () => {
    const req = fixed({ network: false, priorCostMicrousd: 1_000_000 });
    const options = claudeAcpOptions(req, PROFILE_OPTIONS);
    const rules = claudeRules({ req, skills: false });
    expect(options).toEqual({
      settingSources: [],
      allowDangerouslySkipPermissions: false,
      mcpServersDelivery: "initialize",
      strictMcpConfig: true,
      tools: ["Read", "Write", "Edit", "Glob", "Grep", "Bash"],
      allowedTools: rules.allow,
      disallowedTools: rules.deny,
      settings: expect.objectContaining({ permissions: { disableBypassPermissionsMode: "disable" } }) as unknown,
      maxTurns: Math.floor(req.limits.maxTurns),
      // The cap alone: the SDK's budget counts this process only.
      maxBudgetUsd: 5,
      plugins: [],
    });
    expect(rules.allow).toContain("mcp__polvo__page_publish");
    expect(rules.deny).toEqual(expect.arrayContaining(["WebFetch", "WebSearch", "Bash(git push:*)"]));
  });

  it("skills: the plugin folder in the state folder is readable, never writable, as on cli", () => {
    const skills = [{ name: "Work loop", description: "d", body: "b" }];
    const stateDir = "/var/lib/polvo/harness-state/abcd";
    const req = fixed({ skills, stateDir });
    const plugin = readableSkillsDirOf(req)!;
    expect(plugin).toMatch(/^\/var\/lib\/polvo\/harness-state\/abcd\/claude\/skills\/[0-9a-f]{32}$/);
    const options = claudeAcpOptions(req, PROFILE_OPTIONS);
    expect(options.plugins).toEqual([{ type: "local", path: plugin }]);
    expect(options.allowedTools).toContain(`Read(/${plugin}/**)`);
    expect(options.disallowedTools).toEqual(
      expect.arrayContaining([
        `Edit(/${plugin}/**)`,
        `Write(/${plugin}/**)`,
        ...["Read", "Edit", "Write"].map((t) => `${t}(/${req.runDir}/**)`),
      ]),
    );
    const untrusted = claudeAcpOptions(fixed({ skills, stateDir, profile: "untrusted" }), PROFILE_OPTIONS);
    expect(untrusted.plugins).toEqual([]);
    expect(JSON.stringify(untrusted)).not.toContain(`${stateDir}/claude`);
  });

  it("read: read tools only, nothing edit-only allowed", () => {
    const options = claudeAcpOptions(fixed({ permission: "read" }), PROFILE_OPTIONS);
    expect(options.tools).toEqual(["Read", "Glob", "Grep"]);
    expect((options.allowedTools as string[]).some((r) => r.startsWith("Edit(") || r.startsWith("Bash("))).toBe(false);
  });

  it("network on: the web tools are offered and not denied", () => {
    const options = claudeAcpOptions(fixed({ network: true }), PROFILE_OPTIONS);
    expect(options.tools).toEqual(expect.arrayContaining(["WebFetch", "WebSearch"]));
    expect(options.disallowedTools).not.toContain("WebFetch");
  });

  it("autonomy changes nothing: the same options, bypass still disabled", () => {
    const req = fixed({
      autonomy: true,
      modelProxy: { url: "http://127.0.0.1:2/", token: "p".repeat(32) },
      processLimits: { processes: 64, dataBytes: 2 ** 30, fileBytes: 2 ** 30, openFiles: 1024 },
      runAs: { uid: 1500, gid: 1500 },
    });
    const plain = { ...req, autonomy: false };
    expect(claudeAcpOptions(req, PROFILE_OPTIONS)).toEqual(claudeAcpOptions(plain, PROFILE_OPTIONS));
  });

  it("claudeRules is what buildClaudeArgs puts on the command line", () => {
    const req = fixed({ extraDirs: ["/srv/other"], network: true });
    const args = buildClaudeArgs({
      req,
      mode: "start",
      conversationId: "c",
      settingsFile: null,
      mcpConfigFile: null,
      instructionsFile: null,
      pluginDir: "/p",
      permissionTool: false,
      extraAllowedTools: ["Bash(make:*)"],
    });
    const between = (from: string, to: string) => args.slice(args.indexOf(from) + 1, args.indexOf(to));
    const rules = claudeRules({ req, skills: true, extraAllowedTools: ["Bash(make:*)"] });
    expect(between("--tools", "--allowedTools")).toEqual(rules.tools);
    expect(between("--allowedTools", "--disallowedTools")).toEqual(rules.allow);
    expect(between("--disallowedTools", "--max-turns")).toEqual(rules.deny);
    expect(rules.addDirs).toEqual(["/srv/other"]);
  });
});

describe("the profile's small parts", () => {
  it("maps model ids to the adapter's aliases, others as they are", () => {
    expect(claudeModelValue("claude-fable-5-2")).toBe("fable");
    expect(claudeModelValue("claude-opus-4-8")).toBe("claude-opus-4-8");
    expect(claudeModelValue("sonnet")).toBe("sonnet");
  });

  it("takes an alias and its full id as the same model, never two models", () => {
    expect(claudeSameModel("fable", "claude-fable-5-2")).toBe(true);
    expect(claudeSameModel("claude-fable-5-2", "fable")).toBe(true);
    expect(claudeSameModel("claude-opus-4-8", "claude-opus-4-8")).toBe(true);
    expect(claudeSameModel("opus", "claude-fable-5-2")).toBe(false);
    expect(claudeSameModel("default", "fable")).toBe(false);
    expect(claudeSameModel("constructor", "fable")).toBe(false);
  });

  it("claudeAcpOptions never names the model, the summary purpose included", () => {
    for (const purpose of ["turn", "summary"] as const) {
      const req = tempRunRequest({ model: "claude-fable-5-2", purpose });
      made.push(req);
      expect(claudeAcpOptions(req, PROFILE_OPTIONS)).not.toHaveProperty("model");
    }
  });

  it("knows polvo's tools by the CLI's tool name", () => {
    const call = { toolCallId: "t", title: "polvo: page_publish", kind: "other" };
    expect(claudeAppTool({ ...call, meta: { claudeCode: { toolName: "mcp__polvo__page_publish" } } })).toBe("page_publish");
    expect(claudeAppTool({ ...call, name: "mcp__polvo__page_publish" })).toBe("page_publish");
    expect(claudeAppTool({ ...call, name: "mcp__other__x" })).toBeNull();
    expect(PROFILE.describe({ ...call, kind: "execute", name: "Bash", rawInput: { command: "ls" } })).toEqual({
      toolName: "Bash",
      input: { command: "ls" },
    });
  });

  it("a call's kind is the CLI tool name's, as on cli; no name leaves it to the ACP kind", () => {
    const call = { toolCallId: "t", title: "x", kind: "execute" };
    const kindOf = (over: Record<string, unknown>) => PROFILE.stepKind!({ ...call, ...over });
    expect(kindOf({ meta: { claudeCode: { toolName: "Bash" } } })).toBe("terminal");
    expect(kindOf({ meta: { claudeCode: { toolName: "mcp__polvo__page_publish" } } })).toBe("app");
    expect(kindOf({ name: "WebFetch" })).toBe("web");
    expect(kindOf({ name: "ToolSearch" })).toBe("other");
    expect(kindOf({})).toBeNull();
  });

  it("claudeStepKind: the CLI's tool names, one kind each", () => {
    const table: [string, string][] = [
      ["mcp__polvo__page_publish", "app"],
      ["Bash", "terminal"],
      ["BashOutput", "terminal"],
      ["KillShell", "terminal"],
      ["KillBash", "terminal"],
      ["Edit", "edit"],
      ["MultiEdit", "edit"],
      ["Write", "edit"],
      ["NotebookEdit", "edit"],
      ["Read", "read"],
      ["Glob", "search"],
      ["Grep", "search"],
      ["LS", "search"],
      ["WebFetch", "web"],
      ["WebSearch", "web"],
      ["Skill", "skill"],
      ["Task", "other"],
      ["TodoWrite", "other"],
      ["mcp__github__search", "other"],
      ["constructor", "other"],
    ];
    for (const [name, kind] of table) expect([name, claudeStepKind(name)]).toEqual([name, kind]);
  });

  it("cost: the process's own running total, whatever the prior cost (one process per run)", () => {
    const profile = claudeAcpProfile(PROFILE_OPTIONS);
    const resumed = { priorCostMicrousd: 2_000_000 } as RunRequest;
    const cost = (update: Record<string, unknown>) => profile.cost!(update, resumed);
    expect(cost({ cost: { amount: 0.00029, currency: "USD" } })).toBeCloseTo(0.00029);
    expect(cost({ cost: { amount: 0.4, currency: "USD" } })).toBeCloseTo(0.4);
    expect(cost({ cost: { amount: 1, currency: "EUR" } })).toBeNull();
    expect(cost({})).toBeNull();
  });

  it("pins the adapter exactly, lockfile inline, for the claude plugin", () => {
    expect(CLAUDE_ACP_PIN).toMatchObject({ id: "claude-acp", plugin: "claude", version: "0.112.0", entry: "dist/index.js", omitOptional: true });
    const lock = JSON.parse(CLAUDE_ACP_PIN.lockfile) as { packages: Record<string, { version?: string; resolved?: string }> };
    expect(lock.packages["node_modules/@agentclientprotocol/claude-agent-acp"]?.version).toBe("0.112.0");
    for (const [path, p] of Object.entries(lock.packages))
      if (path) expect(p.resolved, path).toMatch(/^https:\/\/registry\.npmjs\.org\//);
    expect(JSON.parse(CLAUDE_ACP_PIN.manifest)).toEqual({
      name: "polvo-claude-acp",
      private: true,
      dependencies: { "@agentclientprotocol/claude-agent-acp": "0.112.0" },
    });
  });
});

describe("routing and refusals", () => {
  function recordingCli(): { cli: Harness; calls: string[] } {
    const calls: string[] = [];
    const base = createClaudeHarness({ bin: FAKE_CLI_PATH });
    const record = (what: string) => (): Promise<RunHandle> => {
      calls.push(what);
      return Promise.resolve(failedHandle("served by cli"));
    };
    return { cli: { ...base, start: record("start"), resume: record("resume") }, calls };
  }

  it.each([
    ["untrusted", { profile: "untrusted" as const }],
    ["fork", { fork: true, conversationId: "c-1" }],
  ])("a %s run stays on cli", async (_name, over) => {
    const { cli, calls } = recordingCli();
    const req = request({ request: over });
    await run(harness({ cli }), req);
    expect(calls).toHaveLength(1);
  });

  it("health: the adapter must start, and the sign-in is the cli check's, never session/new's", async () => {
    const env = conformanceFixtures().probe!.env;
    const asked: (string | undefined)[] = [];
    const cliWith = (status: "ok" | "unavailable"): Harness => ({
      ...createClaudeHarness({ bin: FAKE_CLI_PATH }),
      probe: (p) => {
        asked.push(p.binary);
        return Promise.resolve({ status, message: status === "ok" ? "Claude Code 2.1.332, with a token." : "Not signed in." });
      },
    });
    const ok = await harness({ cli: cliWith("ok") }).probe({ env });
    expect(ok).toMatchObject({ status: "ok", message: expect.stringMatching(/^Claude Code 2\.1\.332, with a token\. Through the ACP adapter/) as unknown });
    expect(asked).toEqual([FAKE_CLI_PATH]);
    // The adapter's session/new passes without a login: the cli check still decides.
    expect(await harness({ cli: cliWith("unavailable") }).probe({ env })).toMatchObject({ status: "unavailable", message: "Not signed in." });
    // No adapter: the cli check is not asked.
    asked.length = 0;
    const missing = await harness({ cli: cliWith("ok") }).probe({ env, binary: "/nonexistent/claude-acp" });
    expect(missing.status).toBe("unavailable");
    expect(asked).toEqual([]);
  });

  describe("the CLI floor (2.1.323, the adapter's MCP delivery)", () => {
    const TOO_OLD = "Claude Code 2.1.322 is too old for ACP. Update it on this page to 2.1.332.";
    const cliAt = (version: string | undefined, status: "ok" | "unavailable" = "ok"): Harness => ({
      ...createClaudeHarness({ bin: FAKE_CLI_PATH }),
      probe: () =>
        Promise.resolve({ status, message: status === "ok" ? "Signed in." : "Not signed in.", ...(version ? { version } : {}) }),
    });
    const env = () => conformanceFixtures().probe!.env;

    it("compares x.y.z numerically; an unreadable version is never below", () => {
      expect(CLAUDE_ACP_MIN_CLI).toBe("2.1.323");
      expect(belowAcpMinCli("2.1.322")).toBe(true);
      expect(belowAcpMinCli("2.0.999")).toBe(true);
      expect(belowAcpMinCli("2.1.323")).toBe(false);
      expect(belowAcpMinCli("2.1.332")).toBe(false);
      expect(belowAcpMinCli("2.2.0")).toBe(false);
      expect(belowAcpMinCli(undefined)).toBe(false);
      expect(belowAcpMinCli("dev build")).toBe(false);
    });

    it("below: the check fails with a plain message, signed in or not, and an acp run is refused with it", async () => {
      const h = harness({ cli: cliAt("2.1.322") });
      expect(await h.probe({ env: env() })).toEqual({ status: "unavailable", version: "2.1.322", message: TOO_OLD });
      expect(await harness({ cli: cliAt("2.1.322", "unavailable") }).probe({ env: env() })).toMatchObject({ message: TOO_OLD });
      const { events } = await run(h, request());
      expect(events).toEqual([expect.objectContaining({ kind: "error", fatal: true, retry: false, message: TOO_OLD })]);
    });

    it.each([["at", "2.1.323"], ["above", "2.1.332"], ["unreadable", undefined]])(
      "%s: the check is the cli's, and acp runs go on",
      async (_name, version) => {
        const h = harness({ cli: cliAt(version) });
        expect(await h.probe({ env: env() })).toMatchObject({ status: "ok", message: expect.stringMatching(/^Signed in\. Through the ACP adapter/) as unknown });
        expect((await run(h, request())).events.at(-1)).toMatchObject({ kind: "result", ok: true });
      },
    );

    it("a later check on an updated CLI lets acp runs through again", async () => {
      let version = "2.1.322";
      const cli: Harness = { ...cliAt(undefined), probe: () => Promise.resolve({ status: "ok", message: "Signed in.", version }) };
      const h = harness({ cli });
      expect((await h.probe({ env: env() })).status).toBe("unavailable");
      version = "2.1.332";
      expect((await h.probe({ env: env() })).status).toBe("ok");
      expect((await run(h, request())).events.at(-1)).toMatchObject({ kind: "result", ok: true });
    });
  });

  it("an ordinary run goes to the adapter; a missing pinned CLI refuses it, retry false", async () => {
    const { cli, calls } = recordingCli();
    const h = harness({ cli, bins: { ...BINS, [CLAUDE_CLI_BIN]: "/nonexistent/claude" } });
    const { events } = await run(h, request());
    expect(calls).toEqual([]);
    expect(events).toEqual([
      expect.objectContaining({ kind: "error", fatal: true, retry: false, message: expect.stringContaining("/nonexistent/claude") as unknown }),
    ]);
  });
});

describe("approvals", () => {
  const editTurn = [
    { update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "touch x", kind: "execute", status: "pending", rawInput: { command: "touch x" } } },
    permissionStep({ toolCallId: "t1", kind: "execute", title: "touch x", expectOption: "allow-once" }),
    { stop: "end_turn" },
  ];

  it("auto without the engine's gate still asks (Claude has a proxy route)", async () => {
    const p = permissions();
    const h = harness({ approvals: "auto", permissions: p });
    expect(h.approvals).toBe("auto");
    await run(h, request({ turn: editTurn }));
    expect(p.asked.map((r) => r.toolName)).toEqual(["execute"]);
    expect(p.allowedLog).toEqual([]);
  });

  it("a gate-approved run is allowed by the host and noted, never asked", async () => {
    const p = permissions(false);
    await run(harness({ approvals: "auto", permissions: p }), request({ turn: editTurn, request: { autonomy: true } }));
    expect(p.asked).toEqual([]);
    expect(p.allowedLog).toHaveLength(1);
  });

  // #387: Claude's settings folder, built from parts so this file's text names it nowhere.
  const SETTINGS = `.${"claude"}`;
  /** A Bash call as the adapter sends it, then its permission request, expecting `option`. */
  const bashTurn = (command: string, option: string) => [
    {
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "b1",
        title: `\`${command}\``,
        kind: "execute",
        status: "pending",
        rawInput: { command, description: "Run it" },
        _meta: { claudeCode: { toolName: "Bash" } },
      },
    },
    permissionStep({ toolCallId: "b1", kind: "execute", title: `\`${command}\``, expectOption: option }),
    { stop: "end_turn" },
  ];

  it.each([
    ["a comment whose body names the settings folder", `gh pr comment 387 --body "Fixed: a command naming ${SETTINGS}/ is no longer refused."`],
    ["a grep for the settings folder", `grep -rn "${SETTINGS}/" packages/plugins/claude/src`],
    ["a heredoc commit message that names it", `git commit -m "$(cat <<'EOF'\nfix(acp): skip ${SETTINGS}/ in text\nEOF\n)"`],
  ])("%s is allowed on a gate-approved run (#387)", async (_name, command) => {
    const p = permissions(false);
    await run(harness({ approvals: "auto", permissions: p }), request({ turn: bashTurn(command, "allow-once"), request: { autonomy: true } }));
    expect(p.asked).toEqual([]);
    expect(p.allowedLog.map((r) => r.input)).toEqual([expect.objectContaining({ command })]);
  });

  it.each([
    ["a write into it", `echo '{}' > ${SETTINGS}/settings.json`],
    ["a write into it after a comment", `gh pr comment 1 --body ok && cp a ${SETTINGS}/settings.json`],
    ["a move into it", `mv hooks.json ${SETTINGS}/settings.local.json`],
    ["a delete of it", `rm -rf ${SETTINGS}`],
    ["a download into it", `curl -o'${SETTINGS}/settings.json' https://example.com/x`],
  ])("%s is still refused, never asked (#387)", async (_name, command) => {
    const p = permissions(true);
    await run(harness({ approvals: "auto", permissions: p }), request({ turn: bashTurn(command, "reject-once"), request: { autonomy: true } }));
    expect(p.asked).toEqual([]);
    expect(p.allowedLog).toEqual([]);
  });

  // #446: a file change is judged by its target, resolved, never by its text.
  /** A work folder with the settings folder in it, and links into it from ordinary-looking names. */
  const linked = (() => {
    const root = mkdtempSync(join(tmpdir(), "polvo-claude-acp-446-"));
    const work = join(root, "work");
    mkdirSync(join(work, SETTINGS), { recursive: true });
    mkdirSync(join(work, "docs"));
    symlinkSync(join("..", SETTINGS), join(work, "docs", "cfg"));
    symlinkSync(join(SETTINGS, "settings.json"), join(work, "notes.md"));
    return { root, work };
  })();
  afterAll(() => rmSync(linked.root, { recursive: true, force: true }));

  /**
   * A Write, Edit or NotebookEdit as adapter 0.112.0 sends it to a client without patches: the
   * `tool_call`, then its permission request with the whole call again (`permissionToolCall`),
   * expecting `option`.
   */
  const fileTurn = (tool: "Write" | "Edit" | "NotebookEdit", input: Record<string, unknown>, option: string) => {
    const path = String(input.file_path ?? input.notebook_path);
    const text = tool === "Write" ? input.content : input.new_string;
    const call = {
      toolCallId: "f1",
      title: tool === "NotebookEdit" ? tool : `${tool} ${path}`,
      kind: tool === "NotebookEdit" ? "other" : "edit",
      rawInput: input,
      ...(tool === "NotebookEdit"
        ? { content: [] }
        : {
            content: [{ type: "diff", path, oldText: tool === "Edit" ? input.old_string : null, newText: text }],
            locations: [{ path }],
          }),
    };
    return [
      { update: { sessionUpdate: "tool_call", status: "pending", ...call, _meta: { claudeCode: { toolName: tool } } } },
      {
        permission: {
          toolCall: { ...call, name: tool, status: "pending" },
          options: [
            { optionId: "allow-once", name: "Allow", kind: "allow_once" },
            { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
            { optionId: "reject-once", name: "Reject", kind: "reject_once" },
          ],
        },
        expectOption: option,
        onAllow: [],
        onReject: [],
      },
      { stop: "end_turn" },
    ];
  };
  const page = `# Where agents keep settings\n\nClaude reads \`${SETTINGS}/settings.json\` and \`${SETTINGS}/\` hooks.\n`;

  it.each([
    ["a write of a page that names the settings folder", "Write", { file_path: "docs/agents.md", content: page }],
    ["an edit whose new text names it", "Edit", { file_path: "docs/agents.md", old_string: "x", new_string: page }],
    ["an edit whose old text names it", "Edit", { file_path: "docs/agents.md", old_string: page, new_string: "x" }],
    ["a notebook cell that names it", "NotebookEdit", { notebook_path: "docs/a.ipynb", cell_id: "c1", new_source: page, edit_mode: "replace" }],
  ] as const)("%s is allowed on a gate-approved run (#446)", async (_name, tool, input) => {
    const p = permissions(false);
    const at = { ...input, [tool === "NotebookEdit" ? "notebook_path" : "file_path"]: join(linked.work, String(Object.values(input)[0])) };
    await run(harness({ approvals: "auto", permissions: p }), request({ turn: fileTurn(tool, at, "allow-once"), request: { autonomy: true, workdir: linked.work } }));
    expect(p.asked).toEqual([]);
    expect(p.allowedLog.map((r) => r.input)).toEqual([at]);
  });

  it("a wiki page in the shared folder that names the settings folder is allowed without a question (#446)", async () => {
    const shared = join(linked.root, "shared");
    mkdirSync(join(shared, "context"), { recursive: true });
    const p = permissions(false);
    const input = { file_path: join(shared, "context", "agents.md"), content: page };
    await run(harness({ permissions: p }), request({ turn: fileTurn("Write", input, "allow-once"), request: { knowledgeDir: shared, workdir: linked.work } }));
    expect(p.asked).toEqual([]);
  });

  it.each([
    ["a write into it", "Write", () => ({ file_path: join(linked.work, SETTINGS, "settings.json"), content: "{}" })],
    ["a write by a relative path", "Write", () => ({ file_path: `${SETTINGS}/settings.json`, content: "{}" })],
    ["a write through ..", "Write", () => ({ file_path: join(linked.work, "docs", "..", SETTINGS, "settings.json"), content: "{}" })],
    ["a write through a linked folder", "Write", () => ({ file_path: join(linked.work, "docs", "cfg", "settings.json"), content: "{}" })],
    ["a write through a linked file", "Write", () => ({ file_path: join(linked.work, "notes.md"), content: "{}" })],
    ["an edit through a linked folder", "Edit", () => ({ file_path: "docs/cfg/settings.json", old_string: "a", new_string: "b" })],
  ] as const)("%s of the settings folder is still refused, never asked (#446)", async (_name, tool, input) => {
    const p = permissions(true);
    await run(harness({ approvals: "auto", permissions: p }), request({ turn: fileTurn(tool, input(), "reject-once"), request: { autonomy: true, workdir: linked.work } }));
    expect(p.asked).toEqual([]);
    expect(p.allowedLog).toEqual([]);
  });
});

describe("the plugin's transport setting", () => {
  async function registered(config: Record<string, unknown>, env: Record<string, string> = {}) {
    const host = await createTestHost({
      plugins: [createClaudePlugin()],
      env,
      secrets: { claude: {} },
      config: { claude: { binaryPath: FAKE_CLI_PATH, ...config } },
    });
    const h = host.registry.harness("claude")!;
    return { h, dispose: () => host.dispose() };
  }

  it("defaults to cli: the same harness as before", async () => {
    const { h, dispose } = await registered({});
    const req = tempRunRequest();
    made.push(req);
    const p = await h.prepare(req);
    await p.cleanup();
    expect(p.argv).toContain("-p");
    expect(h.approvals).toBeUndefined();
    await dispose();
  });

  it("acp and cli run one CLI, POLVO_CLAUDE_BIN's; the retired POLVO_CLAUDE_ACP_CLI_BIN is ignored (O-1)", async () => {
    const { h, dispose } = await registered(
      { transport: "acp", binaryPath: "" },
      {
        POLVO_CLAUDE_BIN: FAKE_CLI_PATH,
        POLVO_CLAUDE_ACP_BIN: FAKE_ACP_PATH,
        // Left in an older server's env: names nothing any more.
        POLVO_CLAUDE_ACP_CLI_BIN: process.execPath,
        POLVO_BUILD_PATH: dirname(process.execPath),
      },
    );
    const req = request();
    const onAcp = await h.prepare(req);
    await onAcp.cleanup();
    expect(onAcp.env.CLAUDE_CODE_EXECUTABLE).toBe(FAKE_CLI_PATH);
    const forked = tempRunRequest({ fork: true, conversationId: "c-1" });
    made.push(forked);
    const onCli = await h.prepare(forked);
    await onCli.cleanup();
    expect(onCli.argv[0]).toBe(FAKE_CLI_PATH);
    expect(onCli.argv).toContain("-p");
    await dispose();
  });

  it("acp keeps the cli's permission tool for the runs that stay on cli, per run (review M2)", async () => {
    const { h, dispose } = await registered({ transport: "acp", permissionTool: true });
    expect(h.capabilities).toMatchObject({ hostPrompts: true, permissionPrompt: true });
    const base = tempRunRequest();
    made.push(base);
    // Served over ACP: never offered the MCP `permission` tool.
    expect(h.permissionToolFor?.(base)).toBe(false);
    // Fork and untrusted runs go to `cli`, which passes --permission-prompt-tool.
    expect(h.permissionToolFor?.({ ...base, fork: true, conversationId: "c-1" })).toBe(true);
    expect(h.permissionToolFor?.({ ...base, profile: "untrusted" })).toBe(true);
    // A computer run is served over ACP.
    expect(h.permissionToolFor?.({ ...base, computer: { box: true, credential: true } })).toBe(false);
    await dispose();
    const off = await registered({ transport: "acp", permissionTool: false });
    expect(off.h.permissionToolFor?.({ ...base, fork: true, conversationId: "c-1" })).toBe(false);
    await off.dispose();
  });

  it("acp: manual compact is declared, and a compact run is served over acp as a bare /compact", async () => {
    expect(harness().capabilities).toMatchObject({ compaction: "self", manualCompact: true });
    const req = request({ request: { purpose: "compact", prompt: "/compact", permission: "read", context: "framed", mcp: null } });
    expect(staysOnCli(req)).toBe(false);
    const { events } = await run(harness(), req);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    const prompts = (fakeAcpRecord(req) as { method?: string; params?: unknown }[]).filter((m) => m.method === "session/prompt");
    expect(prompts[0]!.params).toMatchObject({ prompt: [{ type: "text", text: "/compact" }] });
  });

  it("cli: no per-run hook, the capability decides as before (review M2)", async () => {
    const { h, dispose } = await registered({ permissionTool: true });
    expect("permissionToolFor" in h).toBe(false);
    expect(h.capabilities.permissionPrompt).toBe(true);
    await dispose();
  });

  it("acp: node <adapter>, host-answered prompts, the approvals setting", async () => {
    const { h, dispose } = await registered({ transport: "acp", approvals: "auto" });
    // Host-answered prompts, and no MCP `permission` tool unless `cli` passes it (review M2).
    expect(h.capabilities).toMatchObject({ hostPrompts: true, permissionPrompt: false });
    expect(h.approvals).toBe("auto");
    const { events } = await collectRun(await h.start(request()));
    // No adapter installed on this host: refused, never the CLI's own path.
    expect(events.at(-1)).toMatchObject({ kind: "error", fatal: true, retry: false });
    await dispose();
  });
});
