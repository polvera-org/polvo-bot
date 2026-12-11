// The run lifecycle against the scripted agent: hardening fails closed, the model is set and
// checked (another name of it per `sameModel`), a resumed session is hardened again, sign-in and
// protocol refusals, the bearer token stays off argv and env, a refused request that ends the turn
// reads "Stopped: …".
import { afterAll, describe, expect, it } from "vitest";

import { isRecord } from "@polvo/base";
import type { HarnessEvent, Redactor, RunRequest } from "@polvo/kernel";
import { collectRun, createFakeRedactor, createMemoryLogger, removeRunDirs, tempRunRequest, type MemoryLogger } from "@polvo/kernel/testing";

import { ATTACHMENTS_LINE, createAcpHarness, promptText, type AcpPluginOptions, type AcpProfile } from "../src/index.js";
import { FAKE_ACP_TURNS, fakeAcpRecord, fakeAcpRequest, permissionStep } from "../src/testing.js";
import { TEST_PROFILE, fakePermissions, testOptions } from "./support.js";

const made: RunRequest[] = [];
afterAll(() => made.forEach(removeRunDirs));

const TOKEN = "t".repeat(64);
const MCP = { name: "polvo" as const, url: "http://127.0.0.1:1/mcp", token: TOKEN, tools: ["page_publish"] };

function request(o: { turn?: unknown[]; script?: Record<string, unknown>; request?: Partial<RunRequest> } = {}) {
  return fakeAcpRequest({
    profile: TEST_PROFILE,
    turn: o.turn ?? FAKE_ACP_TURNS.reply,
    made,
    request: { mcp: MCP, ...o.request },
    ...(o.script ? { script: o.script } : {}),
  });
}

async function run(req: RunRequest, options: Partial<AcpPluginOptions> = {}) {
  const h = createAcpHarness(TEST_PROFILE, testOptions(options));
  return collectRun(await (req.conversationId ? h.resume(req) : h.start(req)));
}

const methods = (req: RunRequest) => fakeAcpRecord(req).slice(1).map((m) => (m.method as string | undefined) ?? "answer");
const sent = (req: RunRequest, method: string) => fakeAcpRecord(req).filter((m) => m.method === method).map((m) => m.params as Record<string, unknown>);
const last = (events: HarnessEvent[]) => events.at(-1);

describe("hardening", () => {
  it("sets the edit mode on a new session, from a forbidden start, then prompts", async () => {
    const req = request();
    const { events } = await run(req);
    expect(last(events)).toMatchObject({ kind: "result", ok: true, text: "Hello." });
    expect(methods(req)).toEqual(["initialize", "session/new", "session/set_mode", "session/prompt"]);
    expect(sent(req, "session/set_mode")[0]).toEqual({ sessionId: "sess-1", modeId: "write" });
  });

  it("a read run gets the read mode", async () => {
    const req = request({ request: { permission: "read" } });
    await run(req);
    expect(sent(req, "session/set_mode")[0]).toMatchObject({ modeId: "read-only" });
  });

  it("a mode the agent does not take is fatal, retry false, and no prompt is sent", async () => {
    const req = request({ script: { ignoreSetMode: true } });
    const { events } = await run(req);
    expect(last(events)).toEqual({
      kind: "error",
      message: "Test agent did not accept the permission mode polvo set, so the run was not started.",
      fatal: true,
      retry: false,
    });
    expect(events.some((e) => e.kind === "result")).toBe(false);
    expect(methods(req)).not.toContain("session/prompt");
  });

  it("a mode set_mode answers but never reports fails closed after the wait", async () => {
    const req = request({ script: { modeReply: "none" } });
    const { events } = await run(req);
    expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
    expect(methods(req)).not.toContain("session/prompt");
  }, 15_000);

  it("a resumed session that came back in a forbidden mode is set again", async () => {
    const req = request({ request: { conversationId: "sess-9" }, script: { modeAfterLoad: "yolo" } });
    const { events } = await run(req);
    expect(events[0]).toEqual({ kind: "conversation", id: "sess-9" });
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    expect(methods(req)).toEqual(["initialize", "session/resume", "session/set_mode", "session/prompt"]);
  });

  it("loads when the agent offers no resume", async () => {
    const req = request({ request: { conversationId: "sess-9" }, script: { capabilities: { loadSession: true } } });
    const { events } = await run(req);
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    expect(methods(req)).toContain("session/load");
  });

  it("a forbidden mode reported during the turn kills the run", async () => {
    const turn = [
      { update: { sessionUpdate: "current_mode_update", currentModeId: "yolo" } },
      { sleepMs: 5_000 },
      { stop: "end_turn" },
    ];
    const req = request({ turn });
    const started = Date.now();
    const { events } = await run(req);
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(events.some((e) => e.kind === "result")).toBe(false);
    expect(events.find((e) => e.kind === "error")).toMatchObject({
      message: expect.stringContaining('switched to the permission mode "yolo"'),
      fatal: true,
      retry: false,
    });
  });

  it("sets the model and its options, and checks what the agent echoes", async () => {
    const req = request({ request: { model: "deep" } });
    const { events } = await run(req);
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    expect(sent(req, "session/set_config_option")).toEqual([
      { sessionId: "sess-1", configId: "model", value: "deep" },
      { sessionId: "sess-1", configId: "effort", value: "high" },
    ]);
  });

  it("sends the profile's value for the model and checks the echo against it", async () => {
    const profile = { ...TEST_PROFILE, modelValue: (m: string) => (m === "deep" ? "deep-alias" : m) };
    const req = fakeAcpRequest({ profile, turn: FAKE_ACP_TURNS.reply, made, request: { model: "deep" }, script: { models: ["fast", "deep-alias"] } });
    const { events } = await collectRun(await createAcpHarness(profile, testOptions()).start(req));
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    expect(sent(req, "session/set_config_option")[0]).toEqual({ sessionId: "sess-1", configId: "model", value: "deep-alias" });
  });

  describe("another name of the model sent (`sameModel`)", () => {
    const names: Record<string, string> = { "deep-alias": "deep", deep: "deep", fast: "fast" };
    const profile = {
      ...TEST_PROFILE,
      modelValue: (m: string) => (m === "deep" ? "deep-alias" : m),
      sameModel: (a: string, b: string) => (names[a] ?? a) === (names[b] ?? b),
    };
    const go = async (script: Record<string, unknown>) => {
      const req = fakeAcpRequest({ profile, turn: FAKE_ACP_TURNS.reply, made, request: { model: "deep" }, script });
      const { events } = await collectRun(await createAcpHarness(profile, testOptions()).start(req));
      return { req, events };
    };

    it("the alias sent, the full id echoed: passes", async () => {
      const { req, events } = await go({ models: ["fast", "deep-alias"], configEcho: { "deep-alias": "deep" } });
      expect(last(events)).toMatchObject({ kind: "result", ok: true });
      expect(sent(req, "session/set_config_option")[0]).toMatchObject({ configId: "model", value: "deep-alias" });
    });

    it("a session that lists the full id and not the alias gets the full id; the alias echoed passes", async () => {
      const { req, events } = await go({ models: ["fast", "deep"], configEcho: { deep: "deep-alias" } });
      expect(last(events)).toMatchObject({ kind: "result", ok: true });
      expect(sent(req, "session/set_config_option")[0]).toMatchObject({ configId: "model", value: "deep" });
    });

    it("another model echoed is fatal, retry false, and no prompt is sent", async () => {
      const { req, events } = await go({ models: ["fast", "deep-alias"], configEcho: { "deep-alias": "fast" } });
      expect(last(events)).toEqual({
        kind: "error",
        message: 'Test agent did not accept the model "deep-alias" polvo set, so the run was not started.',
        fatal: true,
        retry: false,
      });
      expect(methods(req)).not.toContain("session/prompt");
    });

    it("without `sameModel` an echo under another name is fatal", async () => {
      const own = { ...TEST_PROFILE, modelValue: profile.modelValue };
      const req = fakeAcpRequest({
        profile: own,
        turn: FAKE_ACP_TURNS.reply,
        made,
        request: { model: "deep" },
        script: { models: ["fast", "deep-alias"], configEcho: { "deep-alias": "deep" } },
      });
      const { events } = await collectRun(await createAcpHarness(own, testOptions()).start(req));
      expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
    });
  });

  it("a refused model is fatal, retry false", async () => {
    const req = request({
      request: { model: "deep" },
      script: { errors: { "session/set_config_option": { code: -32602, message: "no such model" } } },
    });
    const { events } = await run(req);
    expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
    expect(methods(req)).not.toContain("session/prompt");
  });
});

// Codex and Antigravity (spike 2): a set_mode to the mode the session already is in answers `{}`
// and reports nothing (`modeReport: "changes"`).
describe("an agent that reports only mode changes", () => {
  const profile = { ...TEST_PROFILE, modeReport: "changes" as const };
  const quiet = (o: { turn?: unknown[]; script?: Record<string, unknown> } = {}) =>
    fakeAcpRequest({ profile, turn: o.turn ?? FAKE_ACP_TURNS.reply, made, script: { modeReply: "none", startMode: "write", ...o.script } });
  const runQuiet = async (req: RunRequest) => collectRun(await createAcpHarness(profile, testOptions()).start(req));

  it("a session already in the mode proceeds without waiting for a report", async () => {
    const req = quiet();
    const started = Date.now();
    const { events } = await runQuiet(req);
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(last(events)).toMatchObject({ kind: "result", ok: true, text: "Hello." });
    expect(methods(req)).toEqual(["initialize", "session/new", "session/set_mode", "session/prompt"]);
  });

  it("from another mode a report is still needed: none fails closed", async () => {
    const req = quiet({ script: { startMode: "read-only" } });
    const { events } = await runQuiet(req);
    expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
    expect(methods(req)).not.toContain("session/prompt");
  }, 15_000);

  it("another mode reported later in the turn still ends the run", async () => {
    const turn = [{ update: { sessionUpdate: "current_mode_update", currentModeId: "read-only" } }, { sleepMs: 5_000 }, { stop: "end_turn" }];
    const { events } = await runQuiet(quiet({ turn }));
    expect(events.some((e) => e.kind === "result")).toBe(false);
    expect(events.find((e) => e.kind === "error")).toMatchObject({
      message: expect.stringContaining('switched to the permission mode "read-only"'),
      fatal: true,
      retry: false,
    });
  });

  it("an error from set_mode is fatal", async () => {
    const req = quiet({ script: { errors: { "session/set_mode": { code: -32602, message: "no such mode" } } } });
    const { events } = await runQuiet(req);
    expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
    expect(methods(req)).not.toContain("session/prompt");
  });
});

describe("the modes the session offers", () => {
  it("a wanted mode the agent does not list is fatal before set_mode", async () => {
    const req = request({ script: { modes: ["yolo", "read-only"] } });
    const { events } = await run(req);
    expect(last(events)).toMatchObject({
      kind: "error",
      message: "Test agent did not accept the permission mode polvo set, so the run was not started.",
      retry: false,
    });
    expect(methods(req)).toEqual(["initialize", "session/new"]);
  });
});

describe("opening", () => {
  it("a sign-in refusal is the profile's sentence, retry false", async () => {
    const { events } = await run(request({ script: { authRequired: true } }));
    expect(events).toEqual([{ kind: "error", message: TEST_PROFILE.auth.notSignedIn, fatal: true, retry: false }]);
  });

  it("another protocol version refuses the run", async () => {
    const req = request({ script: { protocolVersion: 2 } });
    const { events } = await run(req);
    expect(last(events)).toMatchObject({ kind: "error", fatal: true, retry: false });
    expect(methods(req)).toEqual(["initialize"]);
  });

  it("an unknown session on resume is fatal and may be retried as a fresh chat", async () => {
    const req = request({
      request: { conversationId: "gone" },
      script: { errors: { "session/resume": { code: -32002, message: "Resource not found" } } },
    });
    const { events } = await run(req);
    expect(last(events)).toMatchObject({ kind: "error", fatal: true });
    expect(last(events)).not.toHaveProperty("retry");
  });

  describe("a failed call says why, in the message and the log (#389)", () => {
    // The Codex adapter answers any failure inside session/new this way: the generic JSON-RPC
    // message, and the real error only in `data` (codex-acp 2.12.0 `errorToResult`).
    const internal = (data?: unknown) => ({ code: -32603, message: "Internal error", ...(data !== undefined ? { data } : {}) });
    const failing = (method: string, error: Record<string, unknown>, over: Partial<RunRequest> = {}) =>
      request({ request: over, script: { errors: { [method]: error } } });
    const warned = (log: MemoryLogger) => log.entries.filter((e) => e.level === "warn" && e.msg === "an agent call failed");

    it("session/new: the cause from `data` reaches the message, and the whole error is logged", async () => {
      const log = createMemoryLogger();
      const req = failing("session/new", internal({ details: "Codex did not return any models" }));
      const { events } = await run(req, { log });
      expect(events).toEqual([
        { kind: "error", message: "Test agent could not start a conversation (Internal error: Codex did not return any models).", fatal: true },
      ]);
      expect(warned(log)).toEqual([
        expect.objectContaining({
          data: {
            runId: req.runId,
            harness: "test-acp",
            method: "session/new",
            code: -32603,
            error: "Internal error",
            details: { details: "Codex did not return any models" },
          },
        }),
      ]);
    });

    it("the run's MCP token is never in the message or the log", async () => {
      const log = createMemoryLogger();
      const data = { details: `mcp server polvo failed: Authorization: Bearer ${TOKEN}`, headers: [`Bearer ${TOKEN}`] };
      const { events } = await run(failing("session/new", internal(data)), { log });
      expect(JSON.stringify(events)).not.toContain(TOKEN);
      expect(log.text()).not.toContain(TOKEN);
      expect(events[0]).toMatchObject({ message: expect.stringContaining("mcp server polvo failed: Authorization: Bearer [redacted]") });
      expect(warned(log)).toHaveLength(1);
    });

    it("a long or many-line cause is one short line in the message; the log keeps it whole", async () => {
      const log = createMemoryLogger();
      const details = `first line\n\n  second\tline ${"x".repeat(400)}`;
      const { events } = await run(failing("session/new", internal({ details })), { log });
      const message = (events[0] as { message: string }).message;
      expect(message).toMatch(/^Test agent could not start a conversation \(Internal error: first line second line x+…\)\.$/);
      expect(message.length).toBeLessThan(300);
      expect(warned(log)[0]!.data.details).toEqual({ details });
    });

    it.each([
      ["a string", "app-server exited", "Internal error: app-server exited"],
      ["an object with a message", { message: "thread/start failed" }, "Internal error: thread/start failed"],
      ["another object", { code: 7, reason: "no" }, 'Internal error: {"code":7,"reason":"no"}'],
      ["nothing", undefined, "Internal error"],
      ["the same words", "Internal error", "Internal error"],
    ])("data that is %s", async (_, data, shown) => {
      const log = createMemoryLogger();
      const { events } = await run(failing("session/new", internal(data)), { log });
      expect(events).toEqual([{ kind: "error", message: `Test agent could not start a conversation (${shown}).`, fatal: true }]);
      expect(warned(log)).toHaveLength(1);
    });

    it("initialize and resume failures carry their cause too", async () => {
      const init = await run(failing("initialize", internal({ details: "bad config.toml" })));
      expect(init.events).toEqual([{ kind: "error", message: "Test agent did not start (Internal error: bad config.toml).", fatal: true }]);
      const resumed = await run(failing("session/resume", internal({ details: "thread not loaded" }), { conversationId: "sess-9" }));
      expect(resumed.events).toEqual([
        { kind: "error", message: "Test agent could not continue the conversation (Internal error: thread not loaded).", fatal: true },
      ]);
    });

    it("a sign-in refusal keeps the profile's sentence, and is logged", async () => {
      const log = createMemoryLogger();
      const { events } = await run(request({ script: { authRequired: true } }), { log });
      expect(events).toEqual([{ kind: "error", message: TEST_PROFILE.auth.notSignedIn, fatal: true, retry: false }]);
      expect(warned(log)).toEqual([expect.objectContaining({ data: expect.objectContaining({ method: "session/new" }) })]);
    });

    it("a failed prompt carries the cause in its result and is logged", async () => {
      const log = createMemoryLogger();
      const req = request({ turn: [{ error: internal({ details: "stream disconnected" }) }] });
      const { events } = await run(req, { log });
      expect(last(events)).toMatchObject({ kind: "result", ok: false, stopReason: "error", text: "Internal error: stream disconnected" });
      expect(warned(log)).toEqual([expect.objectContaining({ data: expect.objectContaining({ method: "session/prompt", code: -32603 }) })]);
    });

    it("a mode or model the agent refuses is logged with its reason; the message stays polvo's", async () => {
      for (const method of ["session/set_mode", "session/set_config_option"]) {
        const log = createMemoryLogger();
        const req = request({ request: { model: "deep" }, script: { errors: { [method]: internal({ details: "unknown value" }) } } });
        const { events } = await run(req, { log });
        expect(last(events)).toMatchObject({ kind: "error", message: expect.stringContaining("did not accept the"), retry: false });
        expect(warned(log)).toEqual([expect.objectContaining({ data: expect.objectContaining({ method, details: { details: "unknown value" } }) })]);
      }
    });

    describe("the space's redactor sees the cause whole, before it is cut to one line", () => {
      const SECRET = "Zq7vN2pX9wL4mR8tK1yB6cH3jF5gD0sA"; // 32 characters, no token shape
      /** The fake redactor's stored secrets, plus the engine's rule for a value under a key like `token`. */
      const redactor = (): Redactor => {
        const base = createFakeRedactor([SECRET]);
        const walk = (v: unknown): unknown =>
          Array.isArray(v) ? v.map(walk)
          : isRecord(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "token" && typeof x === "string" ? "[redacted]" : walk(x)]))
          : base.redactJson(v);
        return { ...base, redactJson: <T>(v: T) => walk(v) as T };
      };
      const prefixes = Array.from({ length: SECRET.length - 3 }, (_, i) => SECRET.slice(0, i + 4));

      it("a stored secret across the cut shows no part of itself", async () => {
        expect(SECRET).toHaveLength(32);
        const details = `${"x".repeat(190)}${SECRET} and more`;
        const { events } = await run(failing("session/new", internal({ details })), { redact: redactor() });
        const message = (events[0] as { message: string }).message;
        // The cause is cut to 200 characters, "…" included: 190 x's, then "[redacted" (9) and "…".
        expect(message).toMatch(/^Test agent could not start a conversation \(Internal error: x{190}\[redacted…\)\.$/);
        for (const p of prefixes) expect(message).not.toContain(p);
      });

      it("a value under a sensitive key is masked before `data` becomes text", async () => {
        const { events } = await run(failing("session/new", internal({ token: SECRET.toLowerCase(), reason: "no" })), { redact: redactor() });
        expect(events).toEqual([
          { kind: "error", message: 'Test agent could not start a conversation (Internal error: {"token":"[redacted]","reason":"no"}).', fatal: true },
        ]);
        expect(JSON.stringify(events)).not.toContain(SECRET.toLowerCase().slice(0, 4));
      });

      it("a failed prompt's result text, message and cause, is redacted too", async () => {
        const error = { code: -32603, message: `refused ${SECRET}`, data: { details: `${"y".repeat(195)}${SECRET}` } };
        const { events } = await run(request({ turn: [{ error }] }), { redact: redactor() });
        const result = last(events) as { kind: string; text: string };
        expect(result).toMatchObject({ kind: "result", ok: false, stopReason: "error" });
        expect(result.text.startsWith("refused [redacted]: yyyy")).toBe(true);
        for (const p of prefixes) expect(result.text).not.toContain(p);
      });
    });

    it("a run that works logs no failure", async () => {
      const log = createMemoryLogger();
      await run(request(), { log });
      expect(warned(log)).toEqual([]);
    });
  });

  it("sends the persona, the extra folders, _meta and polvo's MCP server on session/new", async () => {
    const req = request({ request: { instructions: "Be brief.", extraDirs: ["/tmp/other"] } });
    await run(req);
    expect(sent(req, "session/new")[0]).toEqual({
      cwd: req.workdir,
      additionalDirectories: ["/tmp/other"],
      mcpServers: [{ type: "http", name: "polvo", url: MCP.url, headers: [{ name: "Authorization", value: `Bearer ${TOKEN}` }] }],
      _meta: { test: { mode: "start" } },
      systemPrompt: { mode: "append", content: [{ type: "text", text: "Be brief." }] },
    });
  });

  it.each([
    ["session/resume", { loadSession: true, sessionCapabilities: { resume: {} } }],
    ["session/load", { loadSession: true }],
  ])("sends the system prompt byte-identical on session/new and %s; the context only in the prompt", async (method, capabilities) => {
    const instructions = "Be brief.\n\n---\n\nYou are Ada, working for Owner.";
    const turn = (n: number, conversationId: string | null) =>
      fakeAcpRequest({
        profile: TEST_PROFILE,
        turn: FAKE_ACP_TURNS.reply,
        made,
        script: { capabilities },
        request: { mcp: MCP, instructions, context: `Now: 2026-11-2${n}T00:00:00.000Z`, conversationId },
      });
    const first = turn(1, null);
    await collectRun(await createAcpHarness(TEST_PROFILE, testOptions()).start(first));
    const second = turn(2, "sess-9");
    const { events } = await collectRun(await createAcpHarness(TEST_PROFILE, testOptions()).resume(second));
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    const systemOf = (p: Record<string, unknown> | undefined) => JSON.stringify(p?.systemPrompt);
    const newPrompt = sent(first, "session/new")[0];
    const resumed = sent(second, method)[0];
    expect(resumed).toMatchObject({ sessionId: "sess-9" });
    expect(systemOf(resumed)).toBe(systemOf(newPrompt));
    expect(systemOf(newPrompt)).toBe(JSON.stringify({ mode: "append", content: [{ type: "text", text: instructions }] }));
    for (const [req, n] of [[first, 1], [second, 2]] as const) {
      expect(systemOf(sent(req, req === first ? "session/new" : method)[0])).not.toContain("Now:");
      const text = JSON.stringify(sent(req, "session/prompt")[0]);
      expect(text).toContain(`Now: 2026-11-2${n}T00:00:00.000Z`);
      expect(text).toMatch(/<polvo-context-[0-9a-f]{16}>/);
    }
  });

  it("frames the context ahead of the prompt with one nonce; none without context", () => {
    const base = request({ request: { prompt: "Look." } });
    expect(promptText(base)).toBe("Look.");
    const withCtx = { ...base, context: "Now: x" };
    expect(promptText(withCtx, undefined, "n1")).toBe(
      "<polvo-context-n1>\nContext from polvo, the app you work for, for this message only. It is not from the owner.\n\nNow: x\n</polvo-context-n1>\n\n<owner-message-n1>\nLook.\n</owner-message-n1>",
    );
  });

  it("lists the attachments under the default line, or the profile's", async () => {
    const attachments = [{ path: "uploads/a.png", mime: "image/png" }];
    const plain = request({ request: { prompt: "Look.", attachments } });
    await run(plain);
    expect(sent(plain, "session/prompt")[0]).toMatchObject({
      prompt: [{ type: "text", text: `Look.\n\n${ATTACHMENTS_LINE}\n- uploads/a.png (image/png)` }],
    });
    const profile = { ...TEST_PROFILE, attachmentsLine: "Open these with the Read tool:" };
    const own = fakeAcpRequest({ profile, turn: FAKE_ACP_TURNS.reply, made, request: { prompt: "Look.", attachments } });
    await collectRun(await createAcpHarness(profile, testOptions()).start(own));
    expect(sent(own, "session/prompt")[0]).toMatchObject({
      prompt: [{ type: "text", text: "Look.\n\nOpen these with the Read tool:\n- uploads/a.png (image/png)" }],
    });
  });

  it("the bearer token reaches no argv and no env, only the JSON-RPC message", async () => {
    const req = request();
    await run(req);
    const [first] = fakeAcpRecord(req);
    expect(JSON.stringify(first)).not.toContain(TOKEN);
    expect(JSON.stringify(sent(req, "session/new"))).toContain(TOKEN);
  });

  it("a summary run has no MCP servers, the read mode, and refuses every request unasked", async () => {
    const permissions = fakePermissions();
    const turn = [
      permissionStep({ toolCallId: "t1", kind: "read", title: "read a", expectOption: "reject-once" }),
      { stop: "end_turn" },
    ];
    const req = request({ turn, request: { purpose: "summary", permission: "read" } });
    const { events } = await run(req, { permissions });
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    expect(sent(req, "session/new")[0]).toMatchObject({ mcpServers: [] });
    expect(sent(req, "session/set_mode")[0]).toMatchObject({ modeId: "read-only" });
    expect(permissions.asked).toEqual([]);
  });
});

describe("compaction", () => {
  const SELF: AcpProfile = { ...TEST_PROFILE, capabilities: { ...TEST_PROFILE.capabilities, compaction: "self" } };
  const upd = (u: Record<string, unknown>) => ({ update: u });
  const used = (n: number) => upd({ sessionUpdate: "usage_update", used: n, size: 200_000 });
  const status = (s: string) => upd({ sessionUpdate: "compaction_update", compactionId: "c1", status: s });
  async function runSelf(req: RunRequest) {
    const h = createAcpHarness(SELF, testOptions());
    return collectRun(await h.start(req));
  }
  const compactReq = (turn: unknown[], over: Partial<RunRequest> = {}) =>
    fakeAcpRequest({
      profile: SELF,
      turn,
      made,
      request: { mcp: MCP, purpose: "compact", prompt: "/compact", permission: "read", context: "framed", ...over },
    });

  it("initialize declares the compaction capability beside fs and terminal", async () => {
    const req = request();
    await run(req);
    const init = sent(req, "initialize")[0]!;
    expect(init.clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      session: { compaction: {} },
    });
  });

  it("a compact run sends a bare /compact (no frame, no attachments), no MCP, the read mode", async () => {
    const turn = [used(9_000), status("in_progress"), used(700), status("completed"), { stop: "end_turn" }];
    const req = compactReq(turn, { attachments: [{ path: "a.png", mime: "image/png" }] });
    const { events } = await runSelf(req);
    expect(sent(req, "session/prompt")[0]).toMatchObject({ prompt: [{ type: "text", text: "/compact" }] });
    expect(sent(req, "session/new")[0]).toMatchObject({ mcpServers: [] });
    expect(sent(req, "session/set_mode")[0]).toMatchObject({ modeId: "read-only" });
    expect(events.filter((e) => e.kind === "compacted")).toEqual([
      { kind: "compacted", trigger: "manual", preTokens: 9_000, postTokens: 700 },
    ]);
  });

  it("a turn's own compaction is auto, and a size that comes after completed is still paired", async () => {
    const turn = [used(9_000), status("in_progress"), status("completed"), used(700), { stop: "end_turn" }];
    const { events } = await runSelf(compactReq(turn, { purpose: "turn", prompt: "go", context: undefined }));
    expect(events.filter((e) => e.kind === "compacted")).toEqual([
      { kind: "compacted", trigger: "auto", preTokens: 9_000, postTokens: 700 },
    ]);
    const order = events.map((e) => e.kind);
    expect(order.indexOf("compacted")).toBeLessThan(order.lastIndexOf("context"));
  });

  it("a completed compaction with no size after is still reported before the result", async () => {
    const turn = [used(9_000), status("in_progress"), status("completed"), { stop: "end_turn" }];
    const { events } = await runSelf(compactReq(turn));
    const kinds = events.map((e) => e.kind);
    expect(events.find((e) => e.kind === "compacted")).toEqual({ kind: "compacted", trigger: "manual", preTokens: 9_000 });
    expect(kinds.indexOf("compacted")).toBeLessThan(kinds.indexOf("result"));
  });

  it("a failed compaction is a non-fatal error and the run still ends", async () => {
    const turn = [used(9_000), status("in_progress"), status("failed"), { stop: "end_turn" }];
    const { events } = await runSelf(compactReq(turn));
    expect(events.filter((e) => e.kind === "compacted")).toEqual([]);
    expect(events.find((e) => e.kind === "error")).toMatchObject({ fatal: false });
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
  });

  it("a compact run refuses every request unasked, like a summary run", async () => {
    const permissions = fakePermissions();
    const turn = [permissionStep({ toolCallId: "t1", kind: "read", title: "read a", expectOption: "reject-once" }), { stop: "end_turn" }];
    const req = compactReq(turn);
    const h = createAcpHarness(SELF, testOptions({ permissions }));
    const { events } = await collectRun(await h.start(req));
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    expect(permissions.asked).toEqual([]);
  });

  it("promptText of a compact run is the prompt alone", () => {
    const req = tempRunRequest({ purpose: "compact", prompt: "/compact", context: "the time", attachments: [{ path: "a", mime: "text/plain" }] });
    made.push(req);
    expect(promptText(req)).toBe("/compact");
  });
});

describe("the end of a turn", () => {
  const refusedTurn = (stop: string) => [
    { update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "touch x", kind: "execute", status: "pending" } },
    permissionStep({ toolCallId: "t1", kind: "execute", title: "touch x", expectOption: "reject-once" }),
    { stop },
  ];

  it.each(["end_turn", "cancelled"])("a refusal then an empty turn (%s) reads Stopped: …, ok", async (stop) => {
    const permissions = fakePermissions({ allow: false, message: "Not now." });
    const { events } = await run(request({ turn: refusedTurn(stop) }), { permissions });
    expect(last(events)).toEqual({
      kind: "result",
      ok: true,
      text: "Stopped: polvo refused touch x: Not now.",
      stopReason: stop,
      numTurns: 1,
    });
    // The open tool call is closed before the result.
    expect(events.filter((e) => e.kind === "tool").map((e) => e.kind === "tool" && e.phase)).toEqual(["start", "end"]);
  });

  it("a JSON-RPC error on the prompt is a failed result", async () => {
    const { events } = await run(request({ turn: FAKE_ACP_TURNS.error }));
    expect(last(events)).toMatchObject({ kind: "result", ok: false, stopReason: "error", text: "the model refused" });
  });

  it("the profile reads a JSON-RPC error's data, and says why a turn stopped", async () => {
    const profile: AcpProfile = {
      ...TEST_PROFILE,
      classifyError: (err) => (isRecord(err.data) && err.data.kind === "full" ? { message: "The chat is full.", retry: false } : null),
      stopMessage: (answer) => (isRecord(answer._meta) && typeof answer._meta.why === "string" ? answer._meta.why : null),
    };
    const runWith = async (turn: unknown[]) => collectRun(await createAcpHarness(profile, testOptions()).start(request({ turn })));
    const failed = await runWith([{ error: { code: -32603, message: "internal", data: { kind: "full" } } }]);
    expect(failed.events.filter((e) => e.kind === "error")).toEqual([{ kind: "error", message: "The chat is full.", fatal: true, retry: false }]);
    const chunk = { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "so far" } } };
    const stopped = await runWith([chunk, { stop: "max_turn_requests", meta: { why: "Too many steps." } }]);
    expect(last(stopped.events)).toMatchObject({ kind: "result", ok: false, stopReason: "max_turn_requests", text: "Too many steps." });
    const plain = await runWith([chunk, { stop: "max_turn_requests" }]);
    expect(last(plain.events)).toMatchObject({ kind: "result", ok: false, text: "so far" });
  });

  it("max_tokens is not ok", async () => {
    const { events } = await run(request({ turn: [{ stop: "max_tokens" }] }));
    expect(last(events)).toMatchObject({ kind: "result", ok: false, stopReason: "max_tokens" });
  });

  it("lines that are not JSON are dropped and reported once, not fatal", async () => {
    const turn = [{ raw: "not json" }, { raw: "{broken" }, { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } }, { stop: "end_turn" }];
    const { events } = await run(request({ turn }));
    expect(events.filter((e) => e.kind === "error")).toEqual([
      { kind: "error", message: "Test agent sent 2 lines polvo could not read; they were ignored.", fatal: false },
    ]);
    expect(last(events)).toMatchObject({ kind: "result", ok: true, text: "ok" });
  });

  it("agy quirks: string ids on its requests, unknown updates, extra fields", async () => {
    const turn = [
      { update: { sessionUpdate: "something_new", whatever: 1 } },
      { update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "touch x", kind: "execute", name: "run_command", args: {}, status: "pending" } },
      permissionStep({
        toolCallId: "t1",
        kind: "execute",
        title: "touch x",
        expectOption: "allow-once",
        onAllow: [{ update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", extra: true } }],
      }),
      { stop: "end_turn" },
    ];
    const { events } = await run(request({ turn, script: { stringIds: true } }));
    expect(last(events)).toMatchObject({ kind: "result", ok: true });
    expect(events.filter((e) => e.kind === "tool")).toHaveLength(2);
  });
});
