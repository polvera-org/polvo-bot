// The gate extension as pi loads it: its source written to a file, imported, and handed a stand-in
// for pi's extension API (`pi.on`, `ctx.ui.confirm`) shaped like 1.8.0's.
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  GATE_ALLOWED_TOOLS_ENV,
  GATE_CWD_ENV,
  GATE_DROPPED_ENV,
  GATE_KEY_FILE_ENV,
  GATE_PROXIED_ENV,
  GATE_TITLE,
  GATE_WHY_TITLE,
  gateExtensionSource,
} from "../src/gate-extension.js";

type Handler = (event: Record<string, unknown>, ctx: unknown) => unknown;

const dir = mkdtempSync(join(tmpdir(), "polvo-pi-gate-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
/** pi's process env just after the last `loadGate`'s gate was loaded (before the test's restore). */
let envAfterLoad: Record<string, string | undefined> = {};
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
    envAfterLoad = { ...process.env };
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

  it("a refusal tells the model why, as the host answers the why dialog (#501)", async () => {
    const h = await loadGate({});
    const seen: { title: string; options: string[] }[] = [];
    const ctx = {
      ui: {
        confirm: () => Promise.resolve(false),
        select: (title: string, options: string[]) => {
          seen.push({ title, options });
          return Promise.resolve("it touches .pi, which can start programs");
        },
      },
    };
    const r = (await h.get("tool_call")!(
      call("write", { path: "a", content: "x" }),
      ctx,
    )) as Record<string, unknown>;
    expect(r).toEqual({
      block: true,
      reason: "polvo refused this tool call: it touches .pi, which can start programs",
    });
    expect(seen).toEqual([{ title: GATE_WHY_TITLE, options: ["call-1"] }]);
  });

  it.each([
    ["no answer", () => Promise.resolve(undefined)],
    ["an empty one", () => Promise.resolve("  ")],
    ["a rejection", () => Promise.reject(new Error("rpc gone"))],
  ])("a refusal the host gives no reason for still blocks: %s", async (_label, why) => {
    const h = await loadGate({});
    const ctx = { ui: { confirm: () => Promise.resolve(false), select: why } };
    expect(await h.get("tool_call")!(call("bash", { command: "x" }), ctx)).toEqual({
      block: true,
      reason: "polvo refused this tool call.",
    });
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

describe("gate extension: the run's model credential (#367)", () => {
  const CREDENTIALS = [
    "POLVO_MODEL_PROXY_TOKEN",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "OPENROUTER_API_KEY",
  ];
  /** A key file as the host writes it. */
  function keyFile(content: string): string {
    const file = join(dir, `key-${++n}.json`);
    writeFileSync(file, content);
    return file;
  }
  const headersEvent = (headers: Record<string, string>) => ({
    type: "before_provider_headers",
    headers,
  });

  it("reads the key file once, removes it, and puts its headers on every model request", async () => {
    const file = keyFile(JSON.stringify({ headers: { "x-api-key": "sk-run" } }));
    const h = await loadGate({ [GATE_KEY_FILE_ENV]: file });
    expect(existsSync(file)).toBe(false);
    expect(envAfterLoad[GATE_KEY_FILE_ENV]).toBeUndefined();
    for (let i = 0; i < 2; i++) {
      // pi's request headers carry the placeholder key under another case; the gate's replace it.
      const event = headersEvent({ "X-Api-Key": "polvo-gate-sets-the-key", "x-other": "kept" });
      await h.get("before_provider_headers")!(event, {});
      expect(event.headers).toEqual({ "x-api-key": "sk-run", "x-other": "kept" });
    }
  });

  it("several headers (a bearer and a key) replace every case of their names", async () => {
    const file = keyFile(
      JSON.stringify({ headers: { authorization: "Bearer tok", "x-api-key": "tok" } }),
    );
    const h = await loadGate({ [GATE_KEY_FILE_ENV]: file });
    const event = headersEvent({ Authorization: "Bearer polvo-gate-sets-the-key" });
    await h.get("before_provider_headers")!(event, {});
    expect(event.headers).toEqual({ authorization: "Bearer tok", "x-api-key": "tok" });
  });

  it("drops every model credential variable from pi's env, so its commands never get one", async () => {
    const file = keyFile(JSON.stringify({ headers: { "x-api-key": "k" } }));
    const env = Object.fromEntries(CREDENTIALS.map((k) => [k, `secret-${k}`]));
    await loadGate({ ...env, [GATE_KEY_FILE_ENV]: file, KEEP_ME: "yes" });
    for (const k of CREDENTIALS) expect(envAfterLoad[k], k).toBeUndefined();
    expect(envAfterLoad.KEEP_ME).toBe("yes");
  });

  it("drops them too when there is no key file", async () => {
    await loadGate({ ANTHROPIC_API_KEY: "a", [GATE_KEY_FILE_ENV]: undefined });
    expect(envAfterLoad.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it.each([
    ["no key file named", undefined],
    ["a missing file", join(tmpdir(), "polvo-pi-gate-missing", "key.json")],
    ["not JSON", "not json"],
    ["no headers object", JSON.stringify({ headers: "x" })],
    ["a header that is not text", JSON.stringify({ headers: { "x-api-key": 1 } })],
    ["no header at all", JSON.stringify({ headers: {} })],
  ])("fails closed with %s: the request goes out as pi built it", async (label, content) => {
    const file = content === undefined || label === "a missing file" ? content : keyFile(content);
    const h = await loadGate({ [GATE_KEY_FILE_ENV]: file });
    const event = headersEvent({ "x-api-key": "polvo-gate-sets-the-key" });
    await h.get("before_provider_headers")?.(event, {});
    expect(event.headers).toEqual({ "x-api-key": "polvo-gate-sets-the-key" });
    if (file && label !== "a missing file") expect(existsSync(file)).toBe(false);
  });

  it("fails closed when the key file cannot be removed (the run could read it later)", async () => {
    // A good file in a folder nobody may write in: it reads, but stays.
    const sub = mkdtempSync(join(dir, "key-dir-"));
    const file = join(sub, "key.json");
    writeFileSync(file, JSON.stringify({ headers: { "x-api-key": "sk-run" } }));
    chmodSync(sub, 0o555);
    try {
      const h = await loadGate({ [GATE_KEY_FILE_ENV]: file });
      expect(existsSync(file)).toBe(true);
      const event = headersEvent({ "x-api-key": "polvo-gate-sets-the-key" });
      await h.get("before_provider_headers")?.(event, {});
      expect(event.headers).toEqual({ "x-api-key": "polvo-gate-sets-the-key" });
    } finally {
      chmodSync(sub, 0o755);
    }
  });

  it("an event without headers does not throw", async () => {
    const file = keyFile(JSON.stringify({ headers: { "x-api-key": "k" } }));
    const h = await loadGate({ [GATE_KEY_FILE_ENV]: file });
    expect(() => h.get("before_provider_headers")!({}, {})).not.toThrow();
  });

  it("the gate still has no import of its own", () => {
    expect(gateExtensionSource()).not.toMatch(/^\s*import\b|\bimport\s*\(|\brequire\s*\(/m);
  });
});

describe("gate extension: a granted key's proxy variables reach pi's commands (#417)", () => {
  const TOKEN_A = `polvo-cred-${"a1".repeat(32)}`;
  const TOKEN_B = `polvo-cred-${"b2".repeat(32)}`;
  const BASES = {
    OPENROUTER_BASE_URL: "http://127.0.0.1:4423/cred/0123456789abcdef/v1",
    OPENROUTER_API_BASE: "http://127.0.0.1:4423/cred/0123456789abcdef/v1",
    OPENAI_BASE_URL: "http://127.0.0.1:4423/cred/fedcba9876543210/v1",
    OPENAI_API_BASE: "http://127.0.0.1:4423/cred/fedcba9876543210/v1",
  };

  it("keeps OPENROUTER_API_KEY and OPENAI_API_KEY when each holds a proxy token, with the base URLs", async () => {
    expect([...GATE_PROXIED_ENV].sort()).toEqual(["OPENAI_API_KEY", "OPENROUTER_API_KEY"]);
    const file = join(dir, `key-${++n}.json`);
    writeFileSync(file, JSON.stringify({ headers: { "x-api-key": "polvo-run-own" } }));
    await loadGate({
      ...BASES,
      OPENROUTER_API_KEY: TOKEN_A,
      OPENAI_API_KEY: TOKEN_B,
      ANTHROPIC_API_KEY: "sk-ant-own",
      POLVO_MODEL_PROXY_TOKEN: "polvo-run-own",
      [GATE_KEY_FILE_ENV]: file,
    });
    expect(envAfterLoad).toMatchObject({
      ...BASES,
      OPENROUTER_API_KEY: TOKEN_A,
      OPENAI_API_KEY: TOKEN_B,
    });
    // What the gate always drops, whatever it holds.
    for (const k of GATE_DROPPED_ENV) expect(envAfterLoad[k], k).toBeUndefined();
    expect(envAfterLoad[GATE_KEY_FILE_ENV]).toBeUndefined();
  });

  it("drops an always-dropped variable even when it holds a proxy token", async () => {
    await loadGate({ ANTHROPIC_API_KEY: TOKEN_A, POLVO_MODEL_PROXY_TOKEN: TOKEN_B });
    for (const k of GATE_DROPPED_ENV) expect(envAfterLoad[k], k).toBeUndefined();
  });

  it.each([
    ["a provider key", "sk-or-v1-0123456789abcdef"],
    ["the model proxy's run token", `polvo-run-${"c3".repeat(32)}`],
    ["a token one character short", TOKEN_A.slice(0, -1)],
    ["a token with one more", `${TOKEN_A}0`],
    ["upper-case hex", TOKEN_A.toUpperCase().replace("POLVO-CRED-", "polvo-cred-")],
    ["a token and a newline", `${TOKEN_A}\n`],
    ["a key, then a token", `sk-real ${TOKEN_A}`],
    ["the prefix alone", "polvo-cred-"],
    ["empty", ""],
  ])("drops OPENROUTER_API_KEY and OPENAI_API_KEY holding %s", async (_l, value) => {
    await loadGate({ ...BASES, OPENROUTER_API_KEY: value, OPENAI_API_KEY: value });
    expect(envAfterLoad.OPENROUTER_API_KEY).toBeUndefined();
    expect(envAfterLoad.OPENAI_API_KEY).toBeUndefined();
    // The base URLs are no secret and stay; without the key they reach nothing.
    expect(envAfterLoad).toMatchObject(BASES);
  });

  it("keeps one provider and drops the other, each by its own value", async () => {
    await loadGate({ OPENROUTER_API_KEY: TOKEN_A, OPENAI_API_KEY: "sk-openai-real" });
    expect(envAfterLoad.OPENROUTER_API_KEY).toBe(TOKEN_A);
    expect(envAfterLoad.OPENAI_API_KEY).toBeUndefined();
  });
});
