// The pi harness on the scripted fake CLI: the command line and env each kind of run gets, the
// runs it refuses, resume and fork, the gate end to end, cancel, and the probe. No network.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { CREDENTIAL_PROXY_SPECS } from "@polvo/base";
import type { HarnessEvent, RunRequest } from "@polvo/kernel";
import { buildHarnessEnv } from "@polvo/kernel/harness";
import { collectRun, createMemoryLogger, removeRunDirs } from "@polvo/kernel/testing";

import { fixedAuth } from "../src/auth.js";
import {
  GATE_ALLOWED_TOOLS_ENV,
  GATE_CWD_ENV,
  GATE_DROPPED_ENV,
  GATE_KEY_FILE_ENV,
} from "../src/gate-extension.js";
import { PI_CAPABILITIES, PI_TOOL_CALL_HOLD_MS } from "../src/harness.js";
import {
  API_KEY,
  FAKE_PI,
  FAKE_PI_ROOT,
  KEY_AUTH,
  asComputerRun,
  MCP,
  PROXY,
  commandsOf,
  fakeRecord,
  fakeRequest,
  harness,
  permissions,
  seedSession,
  type FakeScenario,
} from "./support.js";

const made: RunRequest[] = [];
const temps: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  temps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});

const req = (
  scenario: FakeScenario,
  over: Partial<RunRequest> = {},
  env: Record<string, string> = {},
) => fakeRequest(scenario, { made, over, env });
const kinds = (events: HarnessEvent[]) => events.map((e) => e.kind);

interface Loaded {
  commandEnv: Record<string, string>;
  requestHeaders: Record<string, string>;
  keyFileLeft: boolean | null;
}
/** What the fake pi saw once the gate was loaded: its commands' env and a request's headers. */
const loadedOf = (r: RunRequest): Loaded =>
  (fakeRecord(r).find((x) => "loaded" in x) as { loaded: Loaded }).loaded;

/** The flags after `node <pi>`. */
async function argsOf(r: RunRequest, h = harness()) {
  const prepared = await h.prepare(r);
  await prepared.cleanup();
  expect(prepared.argv.slice(0, 2)).toEqual([process.execPath, FAKE_PI]);
  return { args: prepared.argv.slice(2), env: prepared.env };
}

const valueOf = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

/** A refusal before anything starts: one fatal error, never retried, no process. */
async function refusedBeforeSpawn(r: RunRequest, h: ReturnType<typeof harness>, code: string) {
  const { events } = await collectRun(await h.start(r));
  expect(events).toEqual([
    { kind: "error", fatal: true, retry: false, message: expect.any(String) as unknown },
  ]);
  expect(existsSync(r.env.FAKE_PI_RECORD!)).toBe(false);
  await expect(h.prepare(r)).rejects.toMatchObject({ code });
  expect(readdirSync(r.runDir)).toEqual([]);
}

describe("pi harness: capabilities", () => {
  it("as the spec freezes them", () => {
    expect(PI_CAPABILITIES).toEqual({
      resume: true,
      tools: true,
      cost: "none",
      usage: true,
      textDeltas: true,
      images: true,
      hardBudget: false,
      toolCallHoldMs: 45_000,
      contextUsage: true,
      compaction: "self",
      manualCompact: true,
      permissionPrompt: false,
      hostPrompts: true,
      untrusted: false,
      extraDirs: true,
      fork: true,
      autonomy: true,
    });
    expect(PI_TOOL_CALL_HOLD_MS).toBe(45_000);
    const h = harness({ approvals: "auto" });
    expect(h).toMatchObject({
      id: "pi",
      contractVersion: 2,
      billing: { mode: "metered" },
      approvals: "auto",
    });
    expect(h.modelHosts).toEqual(["api.anthropic.com", "api.openai.com", "openrouter.ai"]);
    expect(harness({ approvals: undefined }).approvals).toBe("ask");
  });

  it("lists the provider's models", async () => {
    expect((await harness({ provider: "openai" }).models()).map((m) => m.id)).toContain(
      "gpt-6.2-sol",
    );
  });
});

describe("pi harness: reservedEnv (#394, #417)", () => {
  it("names only what the gate always drops: a granted OpenRouter or OpenAI key's variables are free", () => {
    const reserved = harness().reservedEnv ?? [];
    expect([...reserved].sort()).toEqual([...GATE_DROPPED_ENV].sort());
    expect([...reserved].sort()).toEqual(["ANTHROPIC_API_KEY", "POLVO_MODEL_PROXY_TOKEN"]);
    for (const spec of Object.values(CREDENTIAL_PROXY_SPECS))
      for (const name of [...spec.baseUrlVars, spec.apiKeyVar])
        expect(reserved).not.toContain(name);
  });
});

describe("pi harness: the command line", () => {
  it("an edit run with polvo's tools through the proxy", async () => {
    const r = req("reply", {
      mcp: MCP,
      modelProxy: PROXY,
      instructions: "Be brief.",
      model: "claude-opus-5-5",
    });
    const { args } = await argsOf(r);
    const run = r.runDir;
    expect(args).toEqual([
      "--mode",
      "rpc",
      "--agent-dir",
      join(run, "pi-agent"),
      "--offline",
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--no-approve",
      "-e",
      "builtin:mcp",
      "-e",
      join(run, "pi-ext", "gate.mjs"),
      "--session-dir",
      join(r.stateDir!, "pi", "sessions"),
      "--append-system-prompt",
      join(run, "pi-agent", "system.md"),
      "--model",
      "anthropic/claude-opus-5-5",
      "--tools",
      "read,bash,edit,write,grep,find,ls,mcp__polvo__*",
    ]);
  });

  it("a read run gets pi's read tools only", async () => {
    const { args } = await argsOf(req("reply", { permission: "read", mcp: MCP }));
    expect(valueOf(args, "--tools")).toBe("read,grep,find,ls,mcp__polvo__*");
  });

  it("without polvo's tools, no MCP and no mcp__ pattern", async () => {
    const { args } = await argsOf(req("reply"));
    expect(args).not.toContain("builtin:mcp");
    expect(valueOf(args, "--tools")).toBe("read,bash,edit,write,grep,find,ls");
  });

  it("a summary run: no tools at all, no context files, no MCP, even with a grant", async () => {
    const { args } = await argsOf(
      req("reply", { purpose: "summary", mcp: MCP, permission: "read" }),
    );
    expect(args).toContain("--no-tools");
    expect(args).not.toContain("--tools");
    expect(args).toContain("--no-context-files");
    expect(args).not.toContain("builtin:mcp");
  });

  it("a trusted standard run keeps the checkout's AGENTS.md", async () => {
    expect((await argsOf(req("reply"))).args).not.toContain("--no-context-files");
  });

  it("the default model of the provider when the run names none", async () => {
    expect(valueOf((await argsOf(req("reply"))).args, "--model")).toBe(
      "anthropic/claude-sonnet-5-5",
    );
    expect(
      valueOf((await argsOf(req("reply"), harness({ provider: "openai" }))).args, "--model"),
    ).toBe("openai/gpt-6.2-sol");
  });

  it("the agent's skills: one --skill folder", async () => {
    const r = req("reply", {
      skills: [{ name: "Review", description: "Review a diff.", body: "# R" }],
    });
    const { args } = await argsOf(r);
    expect(valueOf(args, "--skill")).toMatch(new RegExp(`^${join(r.stateDir!, "pi", "skills")}/`));
  });

  it("no state folder: pi keeps no session", async () => {
    const { args } = await argsOf(req("reply", { stateDir: undefined }));
    expect(args).toContain("--no-session");
    expect(args).not.toContain("--session-dir");
  });

  it("no provider: refused", async () => {
    await expect(harness({ provider: null }).prepare(req("reply"))).rejects.toMatchObject({
      code: "provider",
    });
  });
});

describe("pi harness: the env", () => {
  it("HOME in the run folder, offline, the key file, the grant and the cwd for the gate; no credential (#367)", async () => {
    const r = req("reply", { mcp: MCP, modelProxy: PROXY });
    const { env } = await argsOf(r);
    expect(env).toMatchObject({
      HOME: join(r.runDir, "pi-user"),
      PI_OFFLINE: "1",
      PI_SKIP_VERSION_CHECK: "1",
      [GATE_KEY_FILE_ENV]: join(r.runDir, "pi-key", "key.json"),
      [GATE_ALLOWED_TOOLS_ENV]: "wait",
      [GATE_CWD_ENV]: r.workdir,
    });
    for (const k of GATE_DROPPED_ENV) expect(env).not.toHaveProperty(k);
    expect(Object.values(env).join("\n")).not.toContain(PROXY.token);
    for (const [k, v] of Object.entries(r.env)) if (k !== "HOME") expect(env[k]).toBe(v);
  });

  it("loopback stays off the egress proxy; the engine's own NO_PROXY is kept as it is", async () => {
    const r = req("reply");
    delete r.env.NO_PROXY;
    expect((await argsOf(r)).env.NO_PROXY).toBe("127.0.0.1,localhost");
    const kept = req("reply", {}, { NO_PROXY: "127.0.0.1,::1" });
    expect((await argsOf(kept)).env.NO_PROXY).toBe("127.0.0.1,::1");
  });

  it("no proxy: the stored key goes to the key file, never to pi's env or command line", async () => {
    const r = req("reply");
    const { args, env } = await argsOf(r);
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(env[GATE_KEY_FILE_ENV]).toBe(join(r.runDir, "pi-key", "key.json"));
    expect(Object.values(env).join("\n")).not.toContain(API_KEY);
    expect(args.join(" ")).not.toContain(API_KEY);
  });

  it("no proxy and no key: no key file, no credential", async () => {
    const { env } = await argsOf(req("reply"), harness({ auth: fixedAuth({ kind: "none" }) }));
    expect(env).not.toHaveProperty(GATE_KEY_FILE_ENV);
    for (const k of GATE_DROPPED_ENV) expect(env).not.toHaveProperty(k);
  });

  it("a credential variable in the engine's env is passed on (a computer run's env is the engine's), and the gate drops it", async () => {
    const r = req("reply", { modelProxy: PROXY }, { OPENAI_API_KEY: "sk-engine" });
    expect((await argsOf(r)).env.OPENAI_API_KEY).toBe("sk-engine");
    await collectRun(await harness().start(r));
    expect(loadedOf(r).commandEnv).not.toHaveProperty("OPENAI_API_KEY");
  });

  it.each([
    ["the proxy's token", { modelProxy: PROXY }, PROXY.token],
    ["the lent key, no proxy", {}, API_KEY],
    ["polvo's tools token", { mcp: MCP, modelProxy: PROXY }, MCP.token],
  ])(
    "%s in the run's env refuses the run before pi starts (#367), naming the variable, never the value (#485)",
    async (_l, over: Partial<RunRequest>, secret) => {
      const r = req("reply", over, { LEAK: `x${secret}x`, ALSO: secret });
      const refusal = harness().prepare(r);
      await expect(refusal).rejects.toMatchObject({ code: "refused_run" });
      const message = await refusal.catch((err: Error) => err.message);
      expect(message).toBe(
        "A secret would have reached pi's environment (in ALSO, LEAK), so the run was not started.",
      );
      await refusedBeforeSpawn(r, harness(), "refused_run");
    },
  );
});

describe("pi harness: the model credential reaches pi's requests, never its commands (#367)", () => {
  it.each([
    ["the proxy's token", true, { "x-api-key": PROXY.token }],
    ["the stored key, no proxy", false, { "x-api-key": API_KEY }],
  ])(
    "%s: on the request, not in the commands' env; the key file gone once the gate loaded",
    async (_l, proxied, headers) => {
      const r = req("reply", proxied ? { modelProxy: PROXY } : {});
      const { events } = await collectRun(await harness().start(r));
      expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
      const [first] = fakeRecord(r) as [{ env: Record<string, string> }];
      const secret = proxied ? PROXY.token : API_KEY;
      // pi's own env (what /proc/<pid>/environ shows its commands) never held it.
      expect(Object.values(first.env).join("\n")).not.toContain(secret);
      const loaded = loadedOf(r);
      expect(loaded.requestHeaders).toEqual(headers);
      expect(Object.values(loaded.commandEnv).join("\n")).not.toContain(secret);
      expect(loaded.commandEnv).not.toHaveProperty(GATE_KEY_FILE_ENV);
      expect(loaded.keyFileLeft).toBe(false);
    },
  );

  it.each([
    ["openrouter through the model proxy", "openrouter", { modelProxy: PROXY }, PROXY.token],
    ["openai through the model proxy", "openai", { modelProxy: PROXY }, PROXY.token],
    ["openrouter on the lent key", "openrouter", {}, API_KEY],
  ] as const)(
    "%s, with granted keys: their proxy variables reach the commands, pi's own credential never (#417)",
    async (_l, provider, over: Partial<RunRequest>, own) => {
      const granted = {
        OPENROUTER_BASE_URL: "http://127.0.0.1:4423/cred/0123456789abcdef/v1",
        OPENROUTER_API_BASE: "http://127.0.0.1:4423/cred/0123456789abcdef/v1",
        OPENROUTER_API_KEY: `polvo-cred-${"a1".repeat(32)}`,
        OPENAI_BASE_URL: "http://127.0.0.1:4423/cred/fedcba9876543210/v1",
        OPENAI_API_BASE: "http://127.0.0.1:4423/cred/fedcba9876543210/v1",
        OPENAI_API_KEY: `polvo-cred-${"b2".repeat(32)}`,
      };
      const r = req("reply", over, granted);
      const h = harness({ provider, auth: fixedAuth({ kind: "key", provider, value: API_KEY }) });
      const { events } = await collectRun(await h.start(r));
      expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
      const loaded = loadedOf(r);
      expect(loaded.commandEnv).toMatchObject(granted);
      expect(Object.values(loaded.commandEnv).join("\n")).not.toContain(own);
      // pi's own requests carry its own credential, never a granted key's token.
      const sent = Object.values(loaded.requestHeaders).join("\n");
      expect(sent).toContain(own);
      expect(sent).not.toContain("polvo-cred-");
    },
  );

  it("openai through the proxy: a bearer", async () => {
    const r = req("reply", { modelProxy: PROXY });
    await collectRun(await harness({ provider: "openai" }).start(r));
    expect(loadedOf(r).requestHeaders).toEqual({
      "x-api-key": "polvo-gate-sets-the-key",
      authorization: `Bearer ${PROXY.token}`,
    });
  });
});

describe("pi harness: runs it refuses up front", () => {
  it.each([
    ["untrusted", { profile: "untrusted" as const }],
    [
      "untrusted, even as a computer run",
      { profile: "untrusted" as const, computer: { box: true, credential: true }, autonomy: true },
    ],
    ["an unknown permission", { permission: "admin" as unknown as "edit" }],
  ])("%s: a fatal error that is not retried, and no process", async (_l, over) => {
    const r = req("reply", over);
    const { events } = await collectRun(await harness().start(r));
    expect(events).toEqual([
      { kind: "error", fatal: true, retry: false, message: expect.any(String) as unknown },
    ]);
    expect(existsSync(r.env.FAKE_PI_RECORD!)).toBe(false);
    await expect(harness().prepare(r)).rejects.toMatchObject({ code: "refused_run" });
  });
});

describe("pi harness: a computer run", () => {
  const computerReq = (
    scenario: FakeScenario,
    o: { autonomy?: boolean; over?: Partial<RunRequest>; env?: Record<string, string> } = {},
  ) =>
    // Through the model proxy, as pi takes every computer run (below: without it, refused).
    asComputerRun(req(scenario, { modelProxy: PROXY, ...o.over }, o.env ?? {}), {
      ...(o.autonomy !== undefined ? { autonomy: o.autonomy } : {}),
    });
  const onRoot = (over: Parameters<typeof harness>[0] = {}) =>
    harness({ harnessRoot: FAKE_PI_ROOT, ...over });
  const toolRun = (autonomy: boolean) =>
    computerReq("tool", {
      autonomy,
      env: { FAKE_PI_TOOL: "bash", FAKE_PI_TOOL_INPUT: JSON.stringify({ command: "git push" }) },
    });
  const gateOf = (r: RunRequest) => fakeRecord(r).find((x) => "gate" in x)?.gate;

  it("launches with the engine's env unchanged: HOME, the agent's shims first, git, proxy, broker", async () => {
    const log = createMemoryLogger();
    const r = computerReq("reply", { over: { mcp: MCP, modelProxy: PROXY } });
    const { events } = await collectRun(await onRoot({ log }).start(r));
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    const [first] = fakeRecord(r) as [{ env: Record<string, string> }];
    for (const [k, v] of Object.entries(r.env)) expect({ k, v: first.env[k] }).toEqual({ k, v });
    expect(first.env.HOME).toBe(r.home);
    expect(first.env.PATH!.split(":")[0]).toBe("/opt/polvo/agent/bin");
    expect(first.env.POLVO_BROKER_TOKEN_FILE).toBe(join(r.runDir, "broker-token"));
    expect(first.env.HTTPS_PROXY).toBe("http://run-token@127.0.0.1:3128");
    // The proxy's token only on the model's requests, through the gate (#367).
    expect(Object.values(first.env).join("\n")).not.toContain(PROXY.token);
    expect(loadedOf(r).requestHeaders).toEqual({ "x-api-key": PROXY.token });
    expect(log.entries.find((e) => e.msg === "harness run start")?.data).toEqual({
      runId: r.runId,
      harness: "pi",
      transport: "rpc",
      computer: true,
      autonomy: true,
    });
  });

  it("prepare: the pinned entry on the host's node, the computer's HOME, no `pi-user`", async () => {
    const r = computerReq("reply");
    const prepared = await onRoot().prepare(r);
    expect(prepared.argv.slice(0, 2)).toEqual([process.execPath, FAKE_PI]);
    expect(prepared.env.HOME).toBe(r.home);
    for (const [k, v] of Object.entries(r.env)) expect(prepared.env[k]).toBe(v);
    expect(existsSync(join(r.runDir, "pi-user"))).toBe(false);
    expect(readdirSync(join(r.runDir, "pi-agent", "bin"))).toEqual([]);
    await prepared.cleanup();
    expect(existsSync(r.home)).toBe(true);
  });

  it("working without asking: a command is allowed and noted, never asked", async () => {
    const p = permissions(false);
    const r = toolRun(true);
    await collectRun(await onRoot({ permissions: p, approvals: "ask" }).start(r));
    expect(gateOf(r)).toBe("allowed");
    expect(p.asked).toEqual([]);
    expect(p.allowedLog.map((a) => a.toolName)).toEqual(["bash"]);
  });

  it("a ~ path is the computer's HOME, outside the run folder: allowed and noted (#450)", async () => {
    const p = permissions(false);
    const r = computerReq("tool", {
      autonomy: true,
      env: {
        FAKE_PI_TOOL: "write",
        FAKE_PI_TOOL_INPUT: JSON.stringify({ path: "~/notes.md", content: "x" }),
      },
    });
    await collectRun(await onRoot({ permissions: p, approvals: "ask" }).start(r));
    expect(gateOf(r)).toBe("allowed");
    expect(p.allowedLog.map((a) => a.toolName)).toEqual(["write"]);
  });

  it("without autonomy, the owner is asked", async () => {
    const p = permissions(true);
    const r = toolRun(false);
    await collectRun(await onRoot({ permissions: p, approvals: "ask" }).start(r));
    expect(gateOf(r)).toBe("allowed");
    expect(p.asked.map((a) => a.title)).toEqual(["bash git push"]);
    expect(p.allowedLog).toEqual([]);
  });

  it("refuses a computer run without the model proxy: the provider key would reach its commands", async () => {
    const h = onRoot({ auth: fixedAuth(KEY_AUTH) });
    const r = computerReq("reply", { over: { modelProxy: null } });
    await refusedBeforeSpawn(r, h, "refused_run");
    const { events } = await collectRun(await h.start(r));
    expect(events[0]).toMatchObject({ message: expect.stringContaining("model proxy") as unknown });
  });

  it("a computer run through the proxy starts, with no provider key in pi's env", async () => {
    const h = onRoot({ auth: fixedAuth(KEY_AUTH) });
    const r = computerReq("reply");
    const { events } = await collectRun(await h.start(r));
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    const [first] = fakeRecord(r) as [{ env: Record<string, string> }];
    expect(Object.values(first.env)).not.toContain(API_KEY);
    expect(Object.values(first.env)).not.toContain(PROXY.token);
    expect(loadedOf(r).requestHeaders).toEqual({ "x-api-key": PROXY.token });
  });

  it("a standard run without the proxy still starts, with the lent key", async () => {
    const h = harness({ auth: fixedAuth(KEY_AUTH) });
    const r = req("reply");
    const { events } = await collectRun(await h.start(r));
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    const [first] = fakeRecord(r) as [{ env: Record<string, string> }];
    expect(Object.values(first.env)).not.toContain(API_KEY);
    expect(loadedOf(r).requestHeaders).toEqual({ "x-api-key": API_KEY });
  });

  it("refuses pi's entry outside the harness root, or climbing out of it with `..`", async () => {
    await refusedBeforeSpawn(
      computerReq("reply"),
      harness({ harnessRoot: join(FAKE_PI_ROOT, "elsewhere") }),
      "bad_path",
    );
    // The real fake, named through a root it is not in: `..` is folded before the check.
    const sub = join(FAKE_PI_ROOT, "sub");
    await refusedBeforeSpawn(
      computerReq("reply"),
      harness({ harnessRoot: sub, bin: join(sub, "..", "fake-pi.mjs") }),
      "bad_path",
    );
    // The default root is /opt/polvo-harness.
    await refusedBeforeSpawn(computerReq("reply"), harness(), "bad_path");
  });

  it("refuses a node in a folder the run can write", async () => {
    for (const where of ["home", "workdir", "runDir"] as const) {
      const r = computerReq("reply");
      await refusedBeforeSpawn(r, onRoot({ node: join(r[where], "node") }), "bad_path");
    }
  });

  it("a standard run still gets its own HOME and any pi entry", async () => {
    const r = req("reply");
    const { env } = await argsOf(r, harness({ harnessRoot: join(FAKE_PI_ROOT, "elsewhere") }));
    expect(env.HOME).toBe(join(r.runDir, "pi-user"));
  });

  it("a summary is not a computer run: its own HOME, no tools", async () => {
    const r = computerReq("reply", { over: { purpose: "summary" } });
    const { args, env } = await argsOf(r, onRoot());
    expect(env.HOME).toBe(join(r.runDir, "pi-user"));
    expect(args).toContain("--no-tools");
  });
});

describe("pi harness: a run", () => {
  it("replies, with the conversation id first and the context before the result", async () => {
    const r = req("reply", { mcp: MCP, modelProxy: PROXY });
    const { events } = await collectRun(await harness().start(r));
    expect(kinds(events)).toEqual([
      "conversation",
      "turn",
      "text",
      "text",
      "usage",
      "context",
      "result",
    ]);
    const conv = events[0] as { id: string };
    expect(existsSync(join(r.stateDir!, "pi", "sessions", conv.id))).toBe(true);
    expect(events.at(-2)).toEqual({ kind: "context", usedTokens: 4321, limitTokens: 200000 });
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true, text: "Hello from pi." });
    expect(readdirSync(r.runDir)).toEqual([]);
  });

  it("the gate pins the system prompt's cwd to the run's folder", async () => {
    const r = req("reply");
    await collectRun(await harness().start(r));
    expect(fakeRecord(r).find((x) => "cwdInPrompt" in x)).toEqual({ cwdInPrompt: r.workdir });
  });

  it("the prompt carries the run's context first, and image attachments as images", async () => {
    const r = req("reply", {
      context: "It is Monday.",
      attachments: [{ path: "shot.png", mime: "image/png" }],
    });
    writeFileSync(join(r.workdir, "shot.png"), Buffer.from([1, 2, 3]));
    await collectRun(await harness().start(r));
    const prompt = commandsOf(r).find((c) => c.type === "prompt")!;
    const message = prompt.message as string;
    expect(message.indexOf("It is Monday.")).toBeLessThan(message.indexOf("Say hello."));
    expect(message).toContain("shot.png");
    expect(prompt.images).toEqual([
      { type: "image", data: Buffer.from([1, 2, 3]).toString("base64"), mimeType: "image/png" },
    ]);
  });

  it("a failed reply is a failed result", async () => {
    const { events } = await collectRun(await harness().start(req("error")));
    expect(events.at(-1)).toMatchObject({
      kind: "result",
      ok: false,
      stopReason: "error",
      text: "the model refused",
    });
  });

  it("after a compaction: compacted reported, no context event, still a result", async () => {
    const { events } = await collectRun(await harness().start(req("compacted")));
    expect(kinds(events)).toContain("compacted");
    expect(kinds(events)).not.toContain("context");
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });

  it("a refused prompt (no key) is a fatal error with pi's reason", async () => {
    const { events } = await collectRun(await harness().start(req("refuse_prompt")));
    expect(events.at(-1)).toMatchObject({
      kind: "error",
      fatal: true,
      message: expect.stringContaining("No API key found") as unknown,
    });
  });

  it("polvo's tools failing to load stops the run, not retried", async () => {
    const { events } = await collectRun(await harness().start(req("mcp_error", { mcp: MCP })));
    expect(events.find((e) => e.kind === "error")).toMatchObject({ fatal: true, retry: false });
    expect(kinds(events)).not.toContain("result");
  });

  it("another dialog is cancelled and the run goes on", async () => {
    const r = req("dialog");
    const { events } = await collectRun(await harness().start(r));
    expect(fakeRecord(r).find((x) => "dialog" in x)).toMatchObject({ dialog: { cancelled: true } });
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });
});

describe("pi harness: the gate, end to end", () => {
  const toolRun = (tool: string, input: unknown, over: Partial<RunRequest> = {}) =>
    req("tool", over, { FAKE_PI_TOOL: tool, FAKE_PI_TOOL_INPUT: JSON.stringify(input) });
  const gateOf = (r: RunRequest) => fakeRecord(r).find((x) => "gate" in x)?.gate;

  it("ask: the owner's yes lets the command run", async () => {
    const p = permissions(true);
    const r = toolRun("bash", { command: "npm test" });
    const { events } = await collectRun(await harness({ permissions: p }).start(r));
    expect(gateOf(r)).toBe("allowed");
    expect(p.asked.map((a) => a.title)).toEqual(["bash npm test"]);
    expect(events.filter((e) => e.kind === "tool" && e.phase === "end")).toMatchObject([
      { ok: true, origin: "harness" },
    ]);
  });

  it("ask: the owner's no blocks it", async () => {
    const p = permissions(false);
    const r = toolRun("bash", { command: "rm -rf build" });
    const { events } = await collectRun(await harness({ permissions: p }).start(r));
    expect(gateOf(r)).toBe("blocked");
    expect(events.filter((e) => e.kind === "tool" && e.phase === "end")).toMatchObject([
      { ok: false },
    ]);
    expect(events.at(-1)).toMatchObject({ kind: "result" });
  });

  it("auto (the engine's autonomy): allowed without asking, and noted on the run", async () => {
    const p = permissions(false);
    const r = toolRun("bash", { command: "npm test" }, { autonomy: true });
    await collectRun(await harness({ permissions: p, approvals: "auto" }).start(r));
    expect(gateOf(r)).toBe("allowed");
    expect(p.asked).toEqual([]);
    expect(p.allowedLog.map((a) => a.toolName)).toEqual(["bash"]);
  });

  it("a read run: a command is refused without asking", async () => {
    const p = permissions(true);
    const r = toolRun("bash", { command: "touch x" }, { permission: "read" });
    await collectRun(await harness({ permissions: p }).start(r));
    expect(gateOf(r)).toBe("blocked");
    expect(p.asked).toEqual([]);
  });

  it("a control file is refused without asking", async () => {
    const p = permissions(true);
    const r = toolRun("write", { path: ".pi/settings.json", content: "{}" });
    await collectRun(await harness({ permissions: p }).start(r));
    expect(gateOf(r)).toBe("blocked");
    expect(p.asked).toEqual([]);
  });

  // #450: the host follows the path, against pi's own HOME (the run's, in the run folder).
  it("a write through a link into Claude's folder is refused without asking", async () => {
    const p = permissions(true);
    const r = toolRun("write", { path: "docs/cfg/settings.json", content: "{}" });
    mkdirSync(join(r.workdir, `.${"claude"}`), { recursive: true });
    mkdirSync(join(r.workdir, "docs"), { recursive: true });
    symlinkSync(join("..", `.${"claude"}`), join(r.workdir, "docs", "cfg"));
    await collectRun(await harness({ permissions: p }).start(r));
    expect(gateOf(r)).toBe("blocked");
    expect(p.asked).toEqual([]);
  });

  it("a ~ path lands in pi's HOME, in the run folder: refused without asking", async () => {
    const p = permissions(true);
    const r = toolRun("write", { path: "~/notes.md", content: "x" }, { autonomy: true });
    await collectRun(await harness({ permissions: p, approvals: "auto" }).start(r));
    expect(gateOf(r)).toBe("blocked");
    expect(p.asked).toEqual([]);
    expect(p.allowedLog).toEqual([]);
  });

  it("a write in the agent's memory is allowed without asking", async () => {
    const p = permissions(false);
    const memory = mkdtempSync(join(tmpdir(), "polvo-pi-memory-"));
    temps.push(memory);
    const r = toolRun(
      "write",
      { path: join(memory, "MEMORY.md"), content: "x" },
      { memoryDir: memory },
    );
    await collectRun(await harness({ permissions: p }).start(r));
    expect(gateOf(r)).toBe("allowed");
    expect(p.asked).toEqual([]);
  });

  it("no RunPermissions service: refused", async () => {
    const r = toolRun("bash", { command: "ls" });
    await collectRun(await harness({ permissions: null }).start(r));
    expect(gateOf(r)).toBe("blocked");
  });

  it("polvo's granted tool passes the gate without the host; another is blocked", async () => {
    const granted = toolRun("mcp__polvo__wait", {}, { mcp: MCP });
    const p = permissions(true);
    const { events } = await collectRun(await harness({ permissions: p }).start(granted));
    expect(gateOf(granted)).toBe("allowed");
    expect(events.find((e) => e.kind === "tool")).toMatchObject({ origin: "app", stepKind: "app" });
    const permission = toolRun("mcp__polvo__permission", {}, { mcp: MCP });
    await collectRun(await harness({ permissions: p }).start(permission));
    expect(gateOf(permission)).toBe("blocked");
    expect(p.asked).toEqual([]);
  });
});

describe("pi harness: resume and fork", () => {
  it("resume opens the session by its path and reports the same id", async () => {
    const r = req("reply", { conversationId: "earlier.jsonl" });
    const file = seedSession(r);
    const { events } = await collectRun(await harness().resume(r));
    expect(valueOf(fakeRecord(r)[0]!.argv as string[], "--session")).toBe(file);
    expect(events[0]).toEqual({ kind: "conversation", id: "earlier.jsonl" });
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });

  it("fork copies the session, reports no id, and the copy goes with the run", async () => {
    const r = req("reply", { conversationId: "earlier.jsonl", fork: true });
    const file = seedSession(r);
    const { events } = await collectRun(await harness().resume(r));
    const args = fakeRecord(r)[0]!.argv as string[];
    expect(valueOf(args, "--fork")).toBe(file);
    expect(args).not.toContain("--session");
    expect(kinds(events)).not.toContain("conversation");
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(readdirSync(join(r.stateDir!, "pi", "sessions"))).toEqual(["earlier.jsonl"]);
  });

  it("a fork writes its copy in the run's own sessions folder, never the kept one", async () => {
    const r = req("reply", { conversationId: "earlier.jsonl", fork: true });
    seedSession(r);
    const { args } = await argsOf(r);
    expect(valueOf(args, "--session-dir")).toBe(join(r.runDir, "pi-sessions"));
    expect(existsSync(join(r.runDir, "pi-sessions"))).toBe(false);
  });

  it("a fork whose get_state never answers leaves no copy behind", async () => {
    const r = req("no_state", { conversationId: "earlier.jsonl", fork: true });
    seedSession(r);
    const { events } = await collectRun(await harness({ setupTimeoutMs: 300 }).resume(r));
    expect(events.find((e) => e.kind === "error")).toMatchObject({
      fatal: true,
      message: expect.stringMatching(/did not answer get_state/) as unknown,
    });
    expect(kinds(events)).not.toContain("result");
    // Started as a fork, the fake wrote its copy at start, before going silent.
    expect(fakeRecord(r)[0]!.argv).toContain("--fork");
    expect(readdirSync(join(r.stateDir!, "pi", "sessions"))).toEqual(["earlier.jsonl"]);
    expect(readdirSync(r.runDir)).toEqual([]);
  });

  it.each([
    ["a session that is gone", "missing.jsonl", {}],
    ["a path out of the folder", "../../etc.jsonl", {}],
    ["no state folder", "earlier.jsonl", { stateDir: undefined }],
  ])("%s: a fatal error that is not retried, and no process", async (_l, id, over) => {
    const r = req("reply", { conversationId: id, ...over });
    const { events } = await collectRun(await harness().resume(r));
    expect(events).toEqual([
      { kind: "error", fatal: true, retry: false, message: expect.any(String) as unknown },
    ]);
    expect(existsSync(r.env.FAKE_PI_RECORD!)).toBe(false);
  });

  it("start with a conversation id, or resume without one, is an error event", async () => {
    const { events } = await collectRun(await harness().resume(req("reply")));
    expect(events).toMatchObject([{ kind: "error", fatal: true }]);
  });
});

describe("pi harness: cancel", () => {
  it("clear_queue then abort reach pi, and no result is reported", async () => {
    const r = req("hang");
    const handle = await harness().start(r);
    const seen: HarnessEvent[] = [];
    let first = () => {};
    const got = new Promise<void>((res) => (first = res));
    const reading = (async () => {
      for await (const e of handle.events) {
        seen.push(e);
        if (e.kind === "turn") first();
      }
    })();
    await got;
    await handle.cancel(500);
    await reading;
    const types = commandsOf(r).map((c) => c.type);
    expect(types.slice(-2)).toEqual(["clear_queue", "abort"]);
    expect(kinds(seen)).not.toContain("result");
  });
});

describe("pi harness: probe", () => {
  const env = () => {
    const home = mkdtempSync(join(tmpdir(), "polvo-pi-probe-"));
    temps.push(home);
    return buildHarnessEnv({ home });
  };

  it("ok with the pinned CLI, a recent Node and a key pi accepts", async () => {
    const health = await harness().probe({ env: env() });
    expect(health).toMatchObject({ status: "ok", version: "1.8.0" });
    expect(health.message).toMatch(/Anthropic/);
  });

  it("the key reaches the check in its variable, never on the command line", async () => {
    const recordDir = mkdtempSync(join(tmpdir(), "polvo-pi-probe-record-"));
    temps.push(recordDir);
    const record = join(recordDir, "r.jsonl");
    await harness().probe({ env: { ...env(), FAKE_PI_RECORD: record } });
    const lines = readFileSync(record, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    const check = lines.find((l) => (l.argv as string[]).includes("check"))!;
    expect((check.argv as string[]).join(" ")).not.toContain(API_KEY);
    expect((check.argv as string[]).slice(0, 4)).toEqual([
      "auth",
      "check",
      "--provider",
      "anthropic",
    ]);
    expect(check.argv).toContain("--agent-dir");
    expect((check.env as Record<string, string>).ANTHROPIC_API_KEY).toBe(API_KEY);
    expect((check.env as Record<string, string>).PI_OFFLINE).toBe("1");
    for (const bad of ["--credentials", "print-api-key", "print-bearer-token"])
      expect(check.argv).not.toContain(bad);
  });

  it("no key: unavailable, saying what to do", async () => {
    const health = await harness({ auth: fixedAuth({ kind: "none" }) }).probe({ env: env() });
    expect(health.status).toBe("unavailable");
    expect(health.message).toMatch(/API key/);
  });

  it("no provider: unavailable", async () => {
    expect((await harness({ provider: null }).probe({ env: env() })).status).toBe("unavailable");
  });

  it("a missing CLI: unavailable", async () => {
    const health = await harness().probe({ binary: "/nonexistent/pi/cli.js", env: env() });
    expect(health).toMatchObject({ status: "unavailable" });
    expect(health.message).toMatch(/install/i);
  });

  it("a Node older than pi's minimum: unavailable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "polvo-pi-old-node-"));
    temps.push(dir);
    const node = join(dir, "node");
    writeFileSync(node, "#!/bin/sh\necho v20.11.0\n");
    chmodSync(node, 0o755);
    const health = await harness({ node }).probe({ env: env() });
    expect(health.status).toBe("unavailable");
    expect(health.message).toMatch(/22\.19\.0/);
  });

  it("a key pi does not take: unavailable", async () => {
    const health = await harness({
      provider: "openrouter",
      auth: fixedAuth({ kind: "key", provider: "openrouter", value: "" }),
    }).probe({ env: env() });
    expect(health.status).toBe("unavailable");
  });
});

describe("pi harness: withUpstreamAuth", () => {
  it("lends the provider's upstream for the stored key", async () => {
    const got = await harness().withUpstreamAuth!((u) => ({
      base: u.baseUrl,
      routes: u.routes,
      hasKey: u.headers["x-api-key"] === API_KEY,
    }));
    expect(got).toEqual({
      base: "https://api.anthropic.com",
      routes: ["POST /v1/messages", "POST /v1/messages/count_tokens"],
      hasKey: true,
    });
  });

  it("null without a key or a provider", async () => {
    expect(
      await harness({ auth: fixedAuth({ kind: "none" }) }).withUpstreamAuth!(() => 1),
    ).toBeNull();
    expect(await harness({ provider: null }).withUpstreamAuth!(() => 1)).toBeNull();
  });
});
