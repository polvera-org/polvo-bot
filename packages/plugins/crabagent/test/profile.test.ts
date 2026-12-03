// The crabagent profile against the scripted agent: the exact command line and environment, no
// secret on argv, the refusals before a spawn (no backend, no model, no base URL, a computer run),
// the session's folders with the read-only ones named, hardening to `ask`, the model set verbatim,
// permissions, cost, the model-proxy route for Anthropic, and the launch on the host.
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import type { AcpProfile } from "@polvo/acp";
import { asComputerRun, fakeAcpRecord, fakeAcpRequest, FAKE_ACP_TURNS } from "@polvo/acp/testing";
import type { HarnessEvent, RunRequest } from "@polvo/kernel";
import { bindLauncher, bindRunLauncher } from "@polvo/kernel/harness";
import { collectRun, createFakeLauncher, removeRunDirs } from "@polvo/kernel/testing";

import {
  CRABAGENT_KEY_ENV,
  CRABAGENT_MCP_CALL_TIMEOUT_SECS,
  CRABAGENT_PERMISSION_TIMEOUT_SECS,
  CRABAGENT_TOOL_CALL_HOLD_MS,
  NO_BACKEND,
  NO_BASE_URL,
  NO_MODEL,
  capabilitiesOf,
  crabagentAppTool,
  crabagentCost,
  crabagentDescribe,
  crabagentProfile,
  crabagentUpstreamAuth,
  modelHostsOf,
  type CrabagentProfileOptions,
} from "../src/profile.js";
import { CRABAGENT_PROVIDERS } from "../src/models.js";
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
const profileOf = (over: Partial<CrabagentProfileOptions> = {}): AcpProfile => crabagentProfile(options(over));

function request(o: { profile?: AcpProfile; turn?: unknown[]; request?: Partial<RunRequest> } = {}) {
  return fakeAcpRequest({
    profile: o.profile ?? PROFILE,
    turn: o.turn ?? FAKE_ACP_TURNS.reply,
    made,
    request: { mcp: MCP, model: "kimi-k3", ...o.request },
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
  it("is `crabagent --template <template> acp`, with everything else in the environment", async () => {
    const req = request();
    const { events } = await run(req);
    expect(last(events)).toMatchObject({ kind: "result", ok: true, text: "Hello." });
    const { argv, env, cwd } = launched(req);
    expect(argv).toEqual(["--template", "ts-dev", "acp"]);
    expect(cwd).toBe(realpathSync(req.workdir));
    const own = Object.fromEntries(Object.entries(env).filter(([k]) => /^(CRABAGENT_|SANDCRAB_|[A-Z]+_API_KEY$)/.test(k)));
    expect(own).toEqual({
      CRABAGENT_PROVIDER: "opencode",
      CRABAGENT_MODEL: "kimi-k3",
      CRABAGENT_ACP_MODE: "ask",
      CRABAGENT_PERMISSION_TIMEOUT_SECS: String(CRABAGENT_PERMISSION_TIMEOUT_SECS),
      CRABAGENT_MCP_CALL_TIMEOUT_SECS: "240",
      CRABAGENT_SESSIONS_DIR: join(req.runDir, "crabagent-sessions"),
      SANDCRAB_BACKEND: "libkrun",
      OPENCODE_API_KEY: API_KEY,
    });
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
    expect(env.CRABAGENT_PROVIDER).toBe(provider);
    const keys = Object.entries(env).filter(([, v]) => v === API_KEY).map(([k]) => k);
    expect(keys).toEqual([CRABAGENT_KEY_ENV[provider]]);
    expect(env.CRABAGENT_API_KEY_ENV).toBeUndefined();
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
    expect(launched(req).env.CRABAGENT_SESSIONS_DIR).toBe(sessions);
    expect(existsSync(sessions)).toBe(true);
  });

  it("an OpenAI-compatible provider gets its base URL, and that host is the model host", async () => {
    const o = { provider: "openai-compatible", baseUrl: "https://llm.example/v1" } as const;
    const profile = profileOf(o);
    const req = request({ profile, request: { model: "local-model" } });
    await run(req, { profile });
    expect(launched(req).env.CRABAGENT_BASE_URL).toBe("https://llm.example/v1");
    expect(profile.modelHosts).toEqual(["llm.example"]);
  });

  it("the model hosts follow the provider", () => {
    expect(modelHostsOf({ provider: "opencode", baseUrl: null })).toEqual(["opencode.ai"]);
    expect(modelHostsOf({ provider: "openrouter", baseUrl: null })).toEqual(["openrouter.ai"]);
    expect(modelHostsOf({ provider: "openai", baseUrl: null })).toEqual(["api.openai.com"]);
    expect(modelHostsOf({ provider: "anthropic", baseUrl: "https://elsewhere.example" })).toEqual(["api.anthropic.com"]);
    expect(modelHostsOf({ provider: "openai-compatible", baseUrl: null })).toEqual([]);
    expect(modelHostsOf({ provider: "opencode", baseUrl: "https://opencode.ai/inference/go/openai/v1" })).toEqual(["opencode.ai"]);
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

  it("no backend chosen: polvo never picks one", () => refusedWith(profileOf({ backend: null }), NO_BACKEND));

  it("an OpenAI-compatible provider with no base URL", () =>
    refusedWith(profileOf({ provider: "openai-compatible", baseUrl: null }), NO_BASE_URL));

  it("no model, for a provider that has no default", () =>
    refusedWith(profileOf({ provider: "openai-compatible", baseUrl: "https://llm.example/v1" }), NO_MODEL, { model: null }));

  it("a computer run", async () => {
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
    expect(launched(req).env.CRABAGENT_MODEL).toBeUndefined();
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

  it("any other provider reports none, so the engine estimates", async () => {
    expect(capabilitiesOf("opencode").cost).toBe("none");
    expect(capabilitiesOf("anthropic").cost).toBe("exact");
    const req = request({ turn: [usage({ sessionUsd: 0.75, runUsd: 0.25 }), ...FAKE_ACP_TURNS.reply] });
    const { events } = await run(req);
    expect(events.filter((e) => e.kind === "cost")).toEqual([]);
  });
});

describe("the model proxy", () => {
  it("Anthropic: the run gets the proxy's URL and token, never the key", async () => {
    const profile = profileOf({ provider: "anthropic" });
    const proxyToken = "p".repeat(48);
    const req = request({ profile, request: { model: "claude-haiku-5-5", modelProxy: { url: "http://127.0.0.1:4423", token: proxyToken } } });
    const { events } = await run(req, { profile });
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    const { env, argv } = launched(req);
    expect(env).toMatchObject({ ANTHROPIC_BASE_URL: "http://127.0.0.1:4423", ANTHROPIC_API_KEY: proxyToken, NO_PROXY: "127.0.0.1,localhost" });
    expect(env.CRABAGENT_BASE_URL).toBeUndefined();
    expect(JSON.stringify(env)).not.toContain(API_KEY);
    expect(argv.join(" ")).not.toContain(proxyToken);
  });

  it("Anthropic: the key is lent to the proxy for /v1/messages only", () => {
    expect(crabagentUpstreamAuth({ kind: "secret", value: API_KEY })).toEqual({
      baseUrl: "https://api.anthropic.com",
      headers: { "x-api-key": API_KEY },
      routes: ["POST /v1/messages"],
    });
    expect(crabagentUpstreamAuth({ kind: "none" })).toBeNull();
    expect("withUpstreamAuth" in harness({ profile: profileOf({ provider: "anthropic" }) })).toBe(true);
  });

  it("any other provider has no proxy route: the key is in the process's environment", () => {
    expect("withUpstreamAuth" in harness()).toBe(false);
    expect("proxyEnv" in PROFILE).toBe(false);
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
