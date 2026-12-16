// The RPC driver against an in-memory transport playing pi 1.8.0's side of `--mode rpc`: what it
// writes, in what order, and what it emits. The real child is in harness.test.ts.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type {
  HarnessEvent,
  RunPermissionRequest,
  RunPermissionsService,
  RunRequest,
} from "@polvo/kernel";
import type { HarnessTransport } from "@polvo/kernel/harness";
import {
  createMemoryLogger,
  removeRunDirs,
  tempRunRequest,
  testSpace,
} from "@polvo/kernel/testing";

import { GATE_TITLE, GATE_WHY_TITLE } from "../src/gate-extension.js";
import { createPiDriver, promptImages, type PiDriverOptions } from "../src/rpc.js";

const made: RunRequest[] = [];
const roots: string[] = [];
afterAll(() => {
  made.forEach(removeRunDirs);
  roots.forEach((r) => rmSync(r, { recursive: true, force: true }));
});

/** pi's side: lines pushed by the test, commands written by the driver. */
function fakeTransport() {
  const queue: (string | null)[] = [];
  let wake: (() => void) | null = null;
  const written: Record<string, unknown>[] = [];
  const waiters: {
    pred: (c: Record<string, unknown>) => boolean;
    resolve: (c: Record<string, unknown>) => void;
  }[] = [];
  let killed = 0;
  const push = (v: string | null) => {
    queue.push(v);
    wake?.();
  };
  const t: HarnessTransport = {
    lines: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (queue.length === 0) await new Promise<void>((r) => (wake = r));
          const v = queue.shift()!;
          if (v === null) return;
          yield v;
        }
      },
    },
    write(line) {
      const c = JSON.parse(line) as Record<string, unknown>;
      written.push(c);
      for (const w of [...waiters])
        if (w.pred(c)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(c);
        }
    },
    end() {},
    kill() {
      killed += 1;
      push(null);
      return Promise.resolve();
    },
    closed: new Promise(() => {}),
  };
  return {
    t,
    written,
    killed: () => killed,
    send: (rec: unknown) => push(JSON.stringify(rec)),
    raw: (line: string) => push(line),
    close: () => push(null),
    /** The next command of `type` the driver writes (already written ones count). */
    next(
      type: string,
      pred: (c: Record<string, unknown>) => boolean = () => true,
    ): Promise<Record<string, unknown>> {
      const seen = written.find((c) => c.type === type && pred(c) && !taken.has(c));
      if (seen) {
        taken.add(seen);
        return Promise.resolve(seen);
      }
      return new Promise((resolve) =>
        waiters.push({
          pred: (c) => c.type === type && pred(c),
          resolve: (c) => {
            taken.add(c);
            resolve(c);
          },
        }),
      );
    },
  };
}
const taken = new Set<unknown>();

/** pi's HOME as the gate sees it: never read by these tests, which name no `~` path. */
const PI_HOME = "/nonexistent/pi-home";

interface Perms extends RunPermissionsService {
  asked: RunPermissionRequest[];
}
function perms(allow: boolean): Perms {
  const p: Perms = {
    asked: [],
    ask(_s, _r, request) {
      p.asked.push(request);
      return Promise.resolve({ allow, message: allow ? "" : "no" });
    },
    allowed() {},
  };
  return p;
}

function setup(over: Partial<PiDriverOptions> = {}, reqOver: Partial<RunRequest> = {}) {
  const req = tempRunRequest(reqOver);
  made.push(req);
  const sessionsDir = join(req.runDir, "..", "sessions");
  mkdirSync(sessionsDir, { recursive: true });
  const events: HarnessEvent[] = [];
  const log = createMemoryLogger();
  const driver = createPiDriver({
    req,
    sessionsDir,
    session: "report",
    message: "Say hello.",
    images: [],
    mcpOn: false,
    permissions: { home: PI_HOME, skillsDir: null, permissions: perms(true), space: testSpace() },
    log,
    statsTimeoutMs: 300,
    setupTimeoutMs: 2_000,
    ...over,
  });
  const pi = fakeTransport();
  const done = driver.drive(pi.t, (e) => events.push(e));
  return { req, sessionsDir, events, driver, pi, done, log };
}

const ok = (id: unknown, command: string, data?: unknown) => ({
  id,
  type: "response",
  command,
  success: true,
  ...(data !== undefined ? { data } : {}),
});

/** Answers get_state with a session file, then the prompt as started. */
async function start(
  s: ReturnType<typeof setup>,
  sessionFile = join(s.sessionsDir, "2026-12-07_abc.jsonl"),
) {
  const gs = await s.pi.next("get_state");
  s.pi.send(ok(gs.id, "get_state", { sessionFile, sessionId: "abc", isStreaming: false }));
  const prompt = await s.pi.next("prompt");
  s.pi.send(ok(prompt.id, "prompt", { disposition: "started" }));
  return prompt;
}

function reply(s: ReturnType<typeof setup>, text = "Hello.") {
  s.pi.send({ type: "agent_start" });
  s.pi.send({ type: "turn_start" });
  s.pi.send({
    type: "message_start",
    message: { role: "user", content: [{ type: "text", text: "Say hello." }] },
  });
  s.pi.send({ type: "message_start", message: { role: "assistant", content: [] } });
  s.pi.send({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text },
  });
  s.pi.send({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text }],
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
      stopReason: "stop",
    },
  });
  s.pi.send({ type: "turn_end" });
  s.pi.send({ type: "agent_end" });
  s.pi.send({ type: "agent_settled" });
}

const kinds = (events: HarnessEvent[]) => events.map((e) => e.kind);

describe("pi RPC driver: a compact run", () => {
  const compactReq = { purpose: "compact" as const, prompt: "/compact", permission: "read" as const, mcp: null };
  const result = {
    summary: "s",
    tokensBefore: 9_112,
    estimatedTokensAfter: 620,
    usage: { input: 8_000, output: 300, cacheRead: 0, cacheWrite: 0 },
  };
  async function openCompact(s: ReturnType<typeof setup>, model?: unknown) {
    const gs = await s.pi.next("get_state");
    s.pi.send(ok(gs.id, "get_state", { sessionFile: join(s.sessionsDir, "2026-12-07_abc.jsonl"), sessionId: "abc", ...(model ? { model } : {}) }));
    return s.pi.next("compact");
  }

  it("sends compact, never prompt; the answer reports compacted, context, usage and a result, no stats", async () => {
    const s = setup({}, compactReq);
    const cmd = await openCompact(s, { contextWindow: 200_000 });
    s.pi.send(ok(cmd.id, "compact", result));
    await s.done;
    expect(s.pi.written.map((c) => c.type)).toEqual(["get_state", "compact"]);
    expect(kinds(s.events)).toEqual(["conversation", "compacted", "context", "usage", "result"]);
    expect(s.events[1]).toEqual({ kind: "compacted", trigger: "manual", preTokens: 9_112, postTokens: 620, postTokensEstimated: true });
    expect(s.events[2]).toEqual({ kind: "context", usedTokens: 620, limitTokens: 200_000 });
    expect(s.events.at(-1)).toEqual({ kind: "result", ok: true, text: "", stopReason: "compacted", numTurns: 0 });
  });

  it("the event first, then the answer: compacted once", async () => {
    const s = setup({}, compactReq);
    const cmd = await openCompact(s);
    s.pi.send({ type: "compaction_start", reason: "manual" });
    s.pi.send({ type: "compaction_end", reason: "manual", result, aborted: false, willRetry: false });
    s.pi.send(ok(cmd.id, "compact", result));
    await s.done;
    expect(s.events.filter((e) => e.kind === "compacted")).toHaveLength(1);
    expect(s.events.filter((e) => e.kind === "context")).toHaveLength(1);
    expect(s.events.filter((e) => e.kind === "usage")).toHaveLength(1);
    expect(s.events.at(-1)).toMatchObject({ kind: "result", ok: true, stopReason: "compacted" });
  });

  it("the answer first, then the event: compacted once", async () => {
    const s = setup({}, compactReq);
    const cmd = await openCompact(s);
    s.pi.send(ok(cmd.id, "compact", result));
    s.pi.send({ type: "compaction_end", reason: "manual", result, aborted: false, willRetry: false });
    await s.done;
    expect(s.events.filter((e) => e.kind === "compacted")).toHaveLength(1);
  });

  it("a refused compact is a failed result with pi's reason, and still no prompt", async () => {
    const s = setup({}, compactReq);
    const cmd = await openCompact(s);
    s.pi.send({ id: cmd.id, type: "response", command: "compact", success: false, error: "Nothing to compact" });
    await s.done;
    expect(s.events.at(-1)).toEqual({ kind: "result", ok: false, text: "Nothing to compact", stopReason: "error", numTurns: 0 });
    expect(s.events.some((e) => e.kind === "compacted")).toBe(false);
    expect(s.pi.written.some((c) => c.type === "prompt")).toBe(false);
  });

  it("an answer without a size after still reports compacted", async () => {
    const s = setup({}, compactReq);
    const cmd = await openCompact(s);
    s.pi.send(ok(cmd.id, "compact", { tokensBefore: 40 }));
    await s.done;
    expect(kinds(s.events)).toEqual(["conversation", "compacted", "result"]);
  });
});

describe("pi RPC driver: one prompt", () => {
  it("get_state, the conversation id, the prompt, the reply, the context, then the result", async () => {
    const s = setup();
    const prompt = await start(s);
    expect(s.pi.written.map((c) => c.type)).toEqual(["get_state", "prompt"]);
    expect(prompt.message).toBe("Say hello.");
    expect(prompt).not.toHaveProperty("images");
    expect(typeof prompt.id).toBe("string");
    expect(prompt.id).not.toBe(s.pi.written[0]!.id);
    reply(s);
    const stats = await s.pi.next("get_session_stats");
    s.pi.send(
      ok(stats.id, "get_session_stats", {
        contextUsage: { tokens: 1200, contextWindow: 200000, percent: 1 },
      }),
    );
    await s.done;
    expect(kinds(s.events)).toEqual([
      "conversation",
      "turn",
      "text",
      "text",
      "usage",
      "context",
      "result",
    ]);
    expect(s.events[0]).toEqual({ kind: "conversation", id: "2026-12-07_abc.jsonl" });
    expect(s.events.at(-2)).toEqual({ kind: "context", usedTokens: 1200, limitTokens: 200000 });
    expect(s.events.at(-1)).toMatchObject({
      kind: "result",
      ok: true,
      text: "Hello.",
      stopReason: "stop",
    });
  });

  it("a session file in a folder under the sessions folder keeps its relative path", async () => {
    const s = setup();
    mkdirSync(join(s.sessionsDir, "sub"));
    await start(s, join(s.sessionsDir, "sub", "x.jsonl"));
    reply(s);
    s.pi.send(ok((await s.pi.next("get_session_stats")).id, "get_session_stats", {}));
    await s.done;
    expect(s.events[0]).toEqual({ kind: "conversation", id: "sub/x.jsonl" });
  });

  it("right after compaction (contextUsage.tokens null): no context event, the result still comes", async () => {
    const s = setup();
    await start(s);
    reply(s);
    const stats = await s.pi.next("get_session_stats");
    s.pi.send(
      ok(stats.id, "get_session_stats", {
        contextUsage: { tokens: null, contextWindow: 200000, percent: null },
      }),
    );
    await s.done;
    expect(kinds(s.events)).not.toContain("context");
    expect(s.events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });

  it("no context window: the limit is left to the model's", async () => {
    const s = setup();
    await start(s);
    reply(s);
    const stats = await s.pi.next("get_session_stats");
    s.pi.send(
      ok(stats.id, "get_session_stats", { contextUsage: { tokens: 50, contextWindow: 0 } }),
    );
    await s.done;
    expect(s.events.find((e) => e.kind === "context")).toEqual({
      kind: "context",
      usedTokens: 50,
      limitTokens: null,
    });
  });

  it("stats that never answer: the result comes after the bounded wait", async () => {
    const s = setup({ statsTimeoutMs: 100 });
    await start(s);
    reply(s);
    await s.pi.next("get_session_stats");
    await s.done;
    expect(kinds(s.events).at(-1)).toBe("result");
    expect(kinds(s.events)).not.toContain("context");
  });

  it("a prompt pi handled itself (disposition handled) ends without waiting for agent_settled", async () => {
    const s = setup();
    const gs = await s.pi.next("get_state");
    s.pi.send(ok(gs.id, "get_state", { sessionFile: join(s.sessionsDir, "a.jsonl") }));
    const p = await s.pi.next("prompt");
    s.pi.send(ok(p.id, "prompt", { disposition: "handled" }));
    await s.done;
    expect(s.events.at(-1)).toMatchObject({
      kind: "result",
      ok: true,
      text: "",
      stopReason: "handled",
    });
  });

  it("a refused prompt is a fatal error with pi's reason", async () => {
    const s = setup();
    const gs = await s.pi.next("get_state");
    s.pi.send(ok(gs.id, "get_state", { sessionFile: join(s.sessionsDir, "a.jsonl") }));
    const p = await s.pi.next("prompt");
    s.pi.send({
      id: p.id,
      type: "response",
      command: "prompt",
      success: false,
      error: "No API key found for anthropic",
    });
    await s.done;
    expect(s.events.at(-1)).toMatchObject({
      kind: "error",
      fatal: true,
      message: expect.stringContaining("No API key found") as unknown,
    });
    expect(kinds(s.events)).not.toContain("result");
  });

  it("a response to someone else's id, a parse error and junk lines are ignored", async () => {
    const s = setup();
    s.pi.raw("not json");
    s.pi.raw("[1,2]");
    s.pi.send({ type: "response", command: "parse", success: false, error: "Failed to parse" });
    s.pi.send(ok("nobody", "get_state", { sessionFile: "/elsewhere.jsonl" }));
    await start(s);
    reply(s);
    s.pi.send(ok((await s.pi.next("get_session_stats")).id, "get_session_stats", {}));
    await s.done;
    expect(s.events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });

  it("the prompt carries the images it was given", async () => {
    const images = [{ type: "image" as const, data: "aGk=", mimeType: "image/png" }];
    const s = setup({ images });
    const p = await start(s);
    expect(p.images).toEqual(images);
    s.pi.close();
    await s.done;
  });
});

describe("pi RPC driver: the session", () => {
  it("a session file outside the sessions folder refuses the run before the prompt", async () => {
    const s = setup();
    const gs = await s.pi.next("get_state");
    s.pi.send(ok(gs.id, "get_state", { sessionFile: "/tmp/elsewhere/x.jsonl" }));
    await s.done;
    expect(s.events).toEqual([
      {
        kind: "error",
        fatal: true,
        retry: false,
        message: expect.stringMatching(/outside/) as unknown,
      },
    ]);
    expect(s.pi.written.map((c) => c.type)).toEqual(["get_state"]);
  });

  it("no session file where one is expected is a fatal error", async () => {
    const s = setup();
    const gs = await s.pi.next("get_state");
    s.pi.send(ok(gs.id, "get_state", {}));
    await s.done;
    expect(s.events.at(-1)).toMatchObject({ kind: "error", fatal: true });
  });

  it.each(["fork", "none"] as const)(
    "session %s: no conversation id is reported",
    async (session) => {
      const s = setup({ session });
      const seen: string[] = [];
      await start(s, join(s.sessionsDir, "copy.jsonl"));
      reply(s);
      s.pi.send(ok((await s.pi.next("get_session_stats")).id, "get_session_stats", {}));
      await s.done;
      seen.push(...kinds(s.events));
      expect(seen).not.toContain("conversation");
      expect(seen.at(-1)).toBe("result");
    },
  );

  it("a fork reports its new session file to the harness, which removes it", async () => {
    const files: string[] = [];
    const s = setup({ session: "fork", onSessionFile: (f) => files.push(f) });
    await start(s, join(s.sessionsDir, "copy.jsonl"));
    s.pi.close();
    await s.done;
    expect(files).toEqual([join(s.sessionsDir, "copy.jsonl")]);
  });

  it("get_state that never answers: a fatal error, and the child is stopped", async () => {
    const s = setup({ setupTimeoutMs: 100 });
    await s.done;
    expect(s.events.at(-1)).toMatchObject({
      kind: "error",
      fatal: true,
      message: expect.stringMatching(/did not answer/) as unknown,
    });
    expect(s.pi.killed()).toBe(1);
  });

  it("pi's output ending before agent_settled: no result (the kernel reports the exit)", async () => {
    const s = setup();
    await start(s);
    s.pi.send({ type: "agent_start" });
    s.pi.close();
    await s.done;
    expect(kinds(s.events)).not.toContain("result");
    expect(kinds(s.events)).not.toContain("error");
  });
});

describe("pi RPC driver: the gate's requests", () => {
  const gate = (id: string, toolName: string, input: unknown) => ({
    type: "extension_ui_request",
    id,
    method: "confirm",
    title: GATE_TITLE,
    message: JSON.stringify({ toolCallId: `call-${id}`, toolName, input }),
  });

  it("answers the owner's yes and no through RunPermissions", async () => {
    for (const allow of [true, false]) {
      const p = perms(allow);
      const s = setup({
        permissions: { home: PI_HOME, skillsDir: null, permissions: p, space: testSpace() },
      });
      await start(s);
      s.pi.send(gate("ui-1", "bash", { command: "npm test" }));
      const answer = await s.pi.next("extension_ui_response");
      expect(answer).toEqual({ type: "extension_ui_response", id: "ui-1", confirmed: allow });
      expect(p.asked.map((r) => r.title)).toEqual(["bash npm test"]);
      s.pi.close();
      await s.done;
    }
  });

  it("a refused call's reason goes back when the gate asks why, once, and a stranger gets none (#501)", async () => {
    const refusals: unknown[] = [];
    const space = testSpace();
    const s = setup({
      permissions: {
        home: PI_HOME, skillsDir: null, space,
        permissions: { ...perms(true), refused: (space, runId, refusal) => {
          refusals.push({ space, runId, ...refusal });
        } },
      },
    });
    await start(s);
    s.pi.send(gate("ui-4", "write", { path: ".pi/x.json", content: "x" }));
    expect(await s.pi.next("extension_ui_response")).toMatchObject({
      id: "ui-4",
      confirmed: false,
    });
    expect(refusals).toEqual([{
      space, runId: s.req.runId, toolCallId: "call-ui-4", toolName: "write",
      rule: ".pi", matchedText: ".pi/x.json",
      reason: "it touches .pi, which can start programs",
    }]);
    const why = (id: string, call: string) =>
      s.pi.send({
        type: "extension_ui_request",
        id,
        method: "select",
        title: GATE_WHY_TITLE,
        options: [call],
      });
    why("why-1", "call-ui-4");
    expect(await s.pi.next("extension_ui_response")).toEqual({
      type: "extension_ui_response",
      id: "why-1",
      value: expect.stringMatching(/it touches \.pi, which can start programs/),
    });
    why("why-2", "call-ui-4");
    expect(await s.pi.next("extension_ui_response")).toEqual({
      type: "extension_ui_response",
      id: "why-2",
      cancelled: true,
    });
    why("why-3", "call-never-asked");
    expect(await s.pi.next("extension_ui_response")).toEqual({
      type: "extension_ui_response",
      id: "why-3",
      cancelled: true,
    });
    s.pi.close();
    await s.done;
  });

  it("keeps only the newest refusals for the why dialog", async () => {
    const s = setup();
    await start(s);
    for (let n = 0; n < 105; n++) {
      s.pi.send(gate(`cap-${n}`, "write", { path: ".pi/x.json", content: "x" }));
      await s.pi.next("extension_ui_response");
    }
    for (const [id, call, answer] of [
      ["w-old", "call-cap-0", { cancelled: true }],
      ["w-new", "call-cap-104", { value: expect.stringMatching(/\.pi/) }],
    ] as const) {
      s.pi.send({
        type: "extension_ui_request",
        id,
        method: "select",
        title: GATE_WHY_TITLE,
        options: [call],
      });
      expect(await s.pi.next("extension_ui_response")).toEqual({
        type: "extension_ui_response",
        id,
        ...answer,
      });
    }
    s.pi.close();
    await s.done;
  });

  it("a confined read is allowed without asking", async () => {
    const p = perms(false);
    const s = setup({
      permissions: { home: PI_HOME, skillsDir: null, permissions: p, space: testSpace() },
    });
    await start(s);
    s.pi.send(gate("ui-2", "read", { path: "README.md" }));
    expect(await s.pi.next("extension_ui_response")).toMatchObject({ id: "ui-2", confirmed: true });
    expect(p.asked).toEqual([]);
    s.pi.close();
    await s.done;
  });

  it("a gate request before the run is set up is refused", async () => {
    const p = perms(true);
    const s = setup({
      permissions: { home: PI_HOME, skillsDir: null, permissions: p, space: testSpace() },
    });
    s.pi.send(gate("ui-0", "read", { path: "README.md" }));
    expect(await s.pi.next("extension_ui_response")).toMatchObject({
      id: "ui-0",
      confirmed: false,
    });
    s.pi.close();
    await s.done;
  });

  it("a gate message that is not a call is refused", async () => {
    const s = setup();
    await start(s);
    s.pi.send({
      type: "extension_ui_request",
      id: "ui-3",
      method: "confirm",
      title: GATE_TITLE,
      message: "{oops",
    });
    expect(await s.pi.next("extension_ui_response")).toMatchObject({
      id: "ui-3",
      confirmed: false,
    });
    s.pi.close();
    await s.done;
  });

  it.each([
    { method: "confirm", title: "Trust project?", message: "/work" },
    { method: "select", title: "Pick", options: ["a", "b"] },
    { method: "input", title: "Name?" },
    { method: "editor", title: "Edit", prefill: "x" },
    { method: "somethingNew", title: "?" },
  ])("any other dialog is cancelled so pi never waits: %j", async (req) => {
    const s = setup();
    await start(s);
    s.pi.send({ type: "extension_ui_request", id: "ui-9", ...req });
    expect(await s.pi.next("extension_ui_response")).toEqual({
      type: "extension_ui_response",
      id: "ui-9",
      cancelled: true,
    });
    s.pi.close();
    await s.done;
  });

  it("fire-and-forget requests get no answer", async () => {
    const s = setup();
    await start(s);
    for (const method of ["notify", "setStatus", "setWidget", "setTitle", "set_editor_text"])
      s.pi.send({
        type: "extension_ui_request",
        id: `ff-${method}`,
        method,
        message: "hi",
        notifyType: "info",
      });
    reply(s);
    s.pi.send(ok((await s.pi.next("get_session_stats")).id, "get_session_stats", {}));
    await s.done;
    expect(s.pi.written.filter((c) => c.type === "extension_ui_response")).toEqual([]);
  });
});

describe("pi RPC driver: polvo's tools failing to load", () => {
  it.each([
    { notifyType: "error", message: "MCP failed to load: connect ECONNREFUSED 127.0.0.1:4410" },
    {
      notifyType: "warning",
      message: "MCP servers need attention:\n  polvo: failed (401 Unauthorized)\nRun /mcp to fix.",
    },
  ])(
    "with polvo's tools: a fatal error that is not retried, and the child is stopped (%j)",
    async (n) => {
      const s = setup({ mcpOn: true });
      await start(s);
      s.pi.send({ type: "extension_ui_request", id: "n1", method: "notify", ...n });
      await s.done;
      expect(s.events.at(-1)).toMatchObject({
        kind: "error",
        fatal: true,
        retry: false,
        message: expect.stringMatching(
          /polvo's tools \((MCP failed to load: connect|polvo: failed \(401)/,
        ) as unknown,
      });
      expect(s.pi.killed()).toBe(1);
    },
  );

  it("an error naming polvo's server as its own line is fatal too", async () => {
    const s = setup({ mcpOn: true });
    await start(s);
    s.pi.send({
      type: "extension_ui_request",
      id: "n1",
      method: "notify",
      notifyType: "error",
      message: "Could not start MCP servers:\n  polvo: 401 Unauthorized",
    });
    await s.done;
    expect(s.events.at(-1)).toMatchObject({
      kind: "error",
      fatal: true,
      retry: false,
      message: expect.stringContaining("(polvo: 401 Unauthorized)") as unknown,
    });
    expect(s.pi.killed()).toBe(1);
  });

  it("the notice read before get_state's answer: nothing follows the error, no prompt, gates refused", async () => {
    const p = perms(true);
    const s = setup({
      mcpOn: true,
      permissions: { home: PI_HOME, skillsDir: null, permissions: p, space: testSpace() },
    });
    const gs = await s.pi.next("get_state");
    // All in pi's stdout already, as when the notice and the answer are buffered together.
    s.pi.send({
      type: "extension_ui_request",
      id: "n1",
      method: "notify",
      notifyType: "error",
      message: "MCP failed to load: connect ECONNREFUSED 127.0.0.1:4410",
    });
    s.pi.send(ok(gs.id, "get_state", { sessionFile: join(s.sessionsDir, "a.jsonl") }));
    s.pi.send({
      type: "extension_ui_request",
      id: "ui-late",
      method: "confirm",
      title: GATE_TITLE,
      message: JSON.stringify({ toolCallId: "c1", toolName: "bash", input: { command: "ls" } }),
    });
    await s.done;
    expect(await s.pi.next("extension_ui_response", (c) => c.id === "ui-late")).toMatchObject({
      confirmed: false,
    });
    expect(p.asked).toEqual([]);
    expect(s.events).toEqual([
      {
        kind: "error",
        fatal: true,
        retry: false,
        message: expect.stringContaining("MCP failed to load") as unknown,
      },
    ]);
    expect(s.pi.written.map((c) => c.type)).not.toContain("prompt");
    expect(s.pi.killed()).toBe(1);
  });

  it("an error that only names a path under polvo's folders is not fatal", async () => {
    const s = setup({ mcpOn: true });
    await start(s);
    for (const message of [
      "Extension error (/var/lib/polvo/runs/r1/pi-ext/gate.mjs): boom",
      "Failed to load skill /var/lib/polvo/state/pi/skills/abc/review/SKILL.md",
      "Could not write session /var/lib/polvo/state/pi/sessions/x.jsonl: EACCES",
      "Invalid /var/lib/polvo/runs/r1/pi-agent/mcp.json",
    ])
      s.pi.send({
        type: "extension_ui_request",
        id: "n1",
        method: "notify",
        notifyType: "error",
        message,
      });
    reply(s);
    s.pi.send(ok((await s.pi.next("get_session_stats")).id, "get_session_stats", {}));
    await s.done;
    expect(kinds(s.events)).not.toContain("error");
    expect(s.events.at(-1)).toMatchObject({ kind: "result", ok: true });
    expect(s.pi.killed()).toBe(0);
  });

  it("without polvo's tools such a notice is ignored", async () => {
    const s = setup({ mcpOn: false });
    await start(s);
    s.pi.send({
      type: "extension_ui_request",
      id: "n1",
      method: "notify",
      notifyType: "error",
      message: "MCP failed to load: x",
    });
    reply(s);
    s.pi.send(ok((await s.pi.next("get_session_stats")).id, "get_session_stats", {}));
    await s.done;
    expect(s.events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });

  it("another notice, or another server's trouble, is not fatal", async () => {
    const s = setup({ mcpOn: true });
    await start(s);
    s.pi.send({
      type: "extension_ui_request",
      id: "n1",
      method: "notify",
      notifyType: "error",
      message: "Theme not found",
    });
    s.pi.send({
      type: "extension_ui_request",
      id: "n2",
      method: "notify",
      notifyType: "warning",
      message: "MCP servers need attention:\n  other: failed\nRun /mcp to fix.",
    });
    s.pi.send({
      type: "extension_ui_request",
      id: "n3",
      method: "notify",
      notifyType: "info",
      message: "MCP servers are still connecting",
    });
    reply(s);
    s.pi.send(ok((await s.pi.next("get_session_stats")).id, "get_session_stats", {}));
    await s.done;
    expect(s.events.at(-1)).toMatchObject({ kind: "result", ok: true });
  });
});

describe("pi RPC driver: cancel", () => {
  it("writes clear_queue then abort at once, answers an open gate request, and reports no result", async () => {
    const p: Perms = { asked: [], ask: () => new Promise(() => {}), allowed() {} };
    const s = setup({
      permissions: { home: PI_HOME, skillsDir: null, permissions: p, space: testSpace() },
    });
    await start(s);
    s.pi.send({
      type: "extension_ui_request",
      id: "ui-held",
      method: "confirm",
      title: GATE_TITLE,
      message: JSON.stringify({
        toolCallId: "c1",
        toolName: "bash",
        input: { command: "sleep 100" },
      }),
    });
    await new Promise((r) => setTimeout(r, 50));
    const before = s.pi.written.length;
    s.driver.onCancel();
    // Synchronously, before pi answers anything.
    expect(s.pi.written.slice(before).map((c) => c.type)).toEqual([
      "extension_ui_response",
      "clear_queue",
      "abort",
    ]);
    expect(s.pi.written[before]).toEqual({
      type: "extension_ui_response",
      id: "ui-held",
      cancelled: true,
    });
    // pi settles the aborted run, then answers abort.
    s.pi.send({ type: "agent_end" });
    s.pi.send({ type: "agent_settled", aborted: true });
    s.pi.close();
    await s.done;
    expect(kinds(s.events)).not.toContain("result");
    expect(s.pi.written.filter((c) => c.type === "get_session_stats")).toEqual([]);
  });

  it("a gate request after cancel is refused", async () => {
    const s = setup();
    await start(s);
    s.driver.onCancel();
    s.pi.send({
      type: "extension_ui_request",
      id: "late",
      method: "confirm",
      title: GATE_TITLE,
      message: JSON.stringify({ toolCallId: "c2", toolName: "read", input: { path: "a" } }),
    });
    expect(await s.pi.next("extension_ui_response", (c) => c.id === "late")).toMatchObject({
      confirmed: false,
    });
    s.pi.close();
    await s.done;
  });

  it("cancel twice writes once", async () => {
    const s = setup();
    await start(s);
    s.driver.onCancel();
    s.driver.onCancel();
    expect(s.pi.written.filter((c) => c.type === "abort")).toHaveLength(1);
    s.pi.close();
    await s.done;
  });
});

describe("promptImages", () => {
  const root = mkdtempSync(join(tmpdir(), "polvo-pi-images-"));
  roots.push(root);
  const work = join(root, "work");
  mkdirSync(work);
  writeFileSync(join(work, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(work, "notes.txt"), "x");
  writeFileSync(join(work, "big.png"), Buffer.alloc(64));
  writeFileSync(join(root, "secret.png"), "s");
  symlinkSync(join(root, "secret.png"), join(work, "link.png"));
  const req = (attachments: RunRequest["attachments"]) => ({ workdir: work, attachments });

  it("reads image attachments inside the workdir as base64", async () => {
    const log = createMemoryLogger();
    const images = await promptImages(
      req([
        { path: "shot.png", mime: "image/png" },
        { path: "notes.txt", mime: "text/plain" },
        // Any type may be attached (#718): only pictures go as images, the rest by path.
        { path: "notes.txt", mime: "application/octet-stream" },
        { path: "notes.txt", mime: "application/pdf" },
        { path: "notes.txt", mime: "text/html" },
      ]),
      { log },
    );
    expect(images).toEqual([
      {
        type: "image",
        data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"),
        mimeType: "image/png",
      },
    ]);
  });

  it("skips, with a warning, an image outside the workdir, through a link, missing or too big", async () => {
    const log = createMemoryLogger();
    const images = await promptImages(
      req([
        { path: "../secret.png", mime: "image/png" },
        { path: "link.png", mime: "image/png" },
        { path: "gone.png", mime: "image/png" },
        { path: "big.png", mime: "image/png" },
      ]),
      { log, maxBytes: 32 },
    );
    expect(images).toEqual([]);
    expect(log.entries.filter((e) => e.level === "warn")).toHaveLength(4);
  });
});
