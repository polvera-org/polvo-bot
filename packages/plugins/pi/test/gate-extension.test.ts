// The gate extension as pi loads it: its source written to a file, imported, and handed a stand-in
// for pi's extension API (`pi.on`, `ctx.ui.confirm`) shaped like 1.8.0's.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  GATE_ALLOWED_TOOLS_ENV,
  GATE_CWD_ENV,
  GATE_TITLE,
  gateExtensionSource,
} from "../src/gate-extension.js";

type Handler = (event: Record<string, unknown>, ctx: unknown) => unknown;

const dir = mkdtempSync(join(tmpdir(), "polvo-pi-gate-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
/** Loads a fresh copy of the gate with `env` as pi's process env, and returns its handlers. */
async function loadGate(env: Record<string, string | undefined>): Promise<Map<string, Handler>> {
  const file = join(dir, `gate-${++n}.mjs`);
  writeFileSync(file, gateExtensionSource());
  const saved = { ...process.env };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    const mod = (await import(pathToFileURL(file).href)) as {
      default: (pi: { on(ev: string, h: Handler): void }) => void;
    };
    const handlers = new Map<string, Handler>();
    mod.default({ on: (ev, h) => handlers.set(ev, h) });
    return handlers;
  } finally {
    for (const k of Object.keys(env)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

function ctxAnswering(answer: () => Promise<unknown>) {
  const asked: { title: string; message: string }[] = [];
  return {
    asked,
    ctx: {
      ui: {
        confirm: (title: string, message: string) => {
          asked.push({ title, message });
          return answer();
        },
      },
    },
  };
}

const call = (toolName: string, input: unknown = {}) => ({
  type: "tool_call",
  toolCallId: "call-1",
  toolName,
  input,
});

describe("gate extension: polvo's tools", () => {
  it("allows a granted mcp__polvo__ tool without asking the host", async () => {
    const h = await loadGate({ [GATE_ALLOWED_TOOLS_ENV]: "wait,delegate" });
    const { asked, ctx } = ctxAnswering(() => Promise.resolve(false));
    expect(await h.get("tool_call")!(call("mcp__polvo__delegate"), ctx)).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it("blocks a polvo tool the run was not granted, without asking", async () => {
    const h = await loadGate({ [GATE_ALLOWED_TOOLS_ENV]: "wait" });
    const { asked, ctx } = ctxAnswering(() => Promise.resolve(true));
    const r = (await h.get("tool_call")!(call("mcp__polvo__merge"), ctx)) as Record<
      string,
      unknown
    >;
    expect(r).toMatchObject({ block: true });
    expect(String(r.reason)).toMatch(/polvo/);
    expect(asked).toEqual([]);
  });

  it("never allows the `permission` tool, even when listed", async () => {
    const h = await loadGate({ [GATE_ALLOWED_TOOLS_ENV]: "permission,wait" });
    const { ctx } = ctxAnswering(() => Promise.resolve(true));
    expect(await h.get("tool_call")!(call("mcp__polvo__permission"), ctx)).toMatchObject({
      block: true,
    });
  });

  it("no grant list: every polvo tool is blocked", async () => {
    const h = await loadGate({ [GATE_ALLOWED_TOOLS_ENV]: undefined });
    const { ctx } = ctxAnswering(() => Promise.resolve(true));
    expect(await h.get("tool_call")!(call("mcp__polvo__wait"), ctx)).toMatchObject({ block: true });
  });

  it("another MCP server's tool goes to the host like any other tool", async () => {
    const h = await loadGate({ [GATE_ALLOWED_TOOLS_ENV]: "wait" });
    const { asked, ctx } = ctxAnswering(() => Promise.resolve(false));
    expect(await h.get("tool_call")!(call("mcp__other__wait"), ctx)).toMatchObject({ block: true });
    expect(asked).toHaveLength(1);
  });
});

describe("gate extension: pi's own tools go to the host", () => {
  it("asks with the polvo-gate title and the call as JSON", async () => {
    const h = await loadGate({});
    const { asked, ctx } = ctxAnswering(() => Promise.resolve(true));
    const input = { command: "ls -la" };
    expect(await h.get("tool_call")!(call("bash", input), ctx)).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.title).toBe(GATE_TITLE);
    expect(JSON.parse(asked[0]!.message)).toEqual({
      toolCallId: "call-1",
      toolName: "bash",
      input,
    });
  });

  it.each([
    ["false", () => Promise.resolve(false)],
    ["undefined (cancelled)", () => Promise.resolve(undefined)],
    ["a truthy non-true value", () => Promise.resolve("yes")],
    ["a rejection", () => Promise.reject(new Error("rpc gone"))],
  ])("blocks unless the answer is strictly true: %s", async (_label, answer) => {
    const h = await loadGate({});
    const { ctx } = ctxAnswering(answer);
    const r = (await h.get("tool_call")!(
      call("write", { path: "a", content: "x" }),
      ctx,
    )) as Record<string, unknown>;
    expect(r).toMatchObject({ block: true });
    expect(String(r.reason)).toMatch(/polvo refused/);
  });

  it("a confirm that throws synchronously blocks too", async () => {
    const h = await loadGate({});
    const ctx = {
      ui: {
        confirm: () => {
          throw new Error("no ui");
        },
      },
    };
    expect(await h.get("tool_call")!(call("bash", { command: "x" }), ctx)).toMatchObject({
      block: true,
    });
  });

  it("an input that cannot be sent as JSON blocks without asking", async () => {
    const h = await loadGate({});
    const { asked, ctx } = ctxAnswering(() => Promise.resolve(true));
    const input: Record<string, unknown> = {};
    input.self = input;
    expect(await h.get("tool_call")!(call("bash", input), ctx)).toMatchObject({ block: true });
    expect(asked).toEqual([]);
  });
});

describe("gate extension: the cwd in pi's system prompt", () => {
  it("pins systemPromptOptions.cwd to the session's folder", async () => {
    const h = await loadGate({ [GATE_CWD_ENV]: "/work/session" });
    const event = { systemPromptOptions: { cwd: "/tmp/run-123/work" } };
    await h.get("before_agent_start")!(event, {});
    expect(event.systemPromptOptions.cwd).toBe("/work/session");
  });

  it("leaves it alone when no folder is given", async () => {
    const h = await loadGate({ [GATE_CWD_ENV]: undefined });
    const event = { systemPromptOptions: { cwd: "/tmp/run-123/work" } };
    await h.get("before_agent_start")?.(event, {});
    expect(event.systemPromptOptions.cwd).toBe("/tmp/run-123/work");
  });

  it("an event without systemPromptOptions does not throw", async () => {
    const h = await loadGate({ [GATE_CWD_ENV]: "/work/session" });
    expect(() => h.get("before_agent_start")!({}, {})).not.toThrow();
  });
});
