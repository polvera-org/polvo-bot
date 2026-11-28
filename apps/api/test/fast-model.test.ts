// The host's FastModel service: which key it uses (the agent's own saved key, then a space-wide
// one, then the env), the budget check before the turn, and the spend recorded as `voice` after it.
// A fake credential store, fake grants, the kernel's fake budget and a fake OpenRouter (a fetch
// that answers SSE); no database and no network.
import type { CredentialStore } from "@polvo/engine";
import type { FastModelEvent, FastModelRequest, FastModelService } from "@polvo/kernel";
import { createFakeServices, testSpace } from "@polvo/kernel/testing";
import { createStreamChat } from "@polvo/router";
import { firstWebKeys, staticWebKeys } from "@polvo/web-tools";
import { describe, expect, it } from "vitest";

import { FAST_MODEL_NOT_GRANTED, FAST_MODEL_NO_KEY, FAST_MODEL_TURN_ESTIMATE_MICROUSD, createFastModel } from "../src/fast-model.js";
import { spaceWebKeys, type WebKeyGrants } from "../src/web-keys.js";

const ENV_KEY = "sk-or-env-key-0000000000";
const space = testSpace();

interface Row {
  id: string;
  minute: number;
  secret: string;
}

type Answer = { status: number; text: string | string[] };

/**
 * Answers every request with `body`; records the Authorization header of each. A list of texts is
 * sent as chunks 30 ms apart, so a caller can act between them.
 */
function fakeOpenRouter(body: (auth: string) => Answer) {
  const auths: string[] = [];
  const fetch = ((_url: string, init: RequestInit) => {
    const auth = (init.headers as Record<string, string>).authorization ?? "";
    auths.push(auth);
    const r = body(auth);
    if (typeof r.text === "string") return Promise.resolve(new Response(r.text, { status: r.status }));
    const parts = [...r.text];
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async pull(c) {
        const next = parts.shift();
        if (next === undefined) return c.close();
        await new Promise((t) => setTimeout(t, 30));
        c.enqueue(enc.encode(next));
      },
    });
    return Promise.resolve(new Response(stream, { status: r.status }));
  }) as unknown as typeof globalThis.fetch;
  return { fetch, auths };
}

const sse = (...events: unknown[]) =>
  `${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`;
const said = (text: string, cost?: number) => ({
  status: 200,
  text: sse(
    { choices: [{ delta: { content: text } }] },
    ...(cost === undefined ? [] : [{ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, cost } }]),
  ),
});

function world(o: {
  rows?: Row[];
  grants?: Record<string, string[]>;
  env?: string | null;
  answer?: (auth: string) => Answer;
}) {
  const rows = o.rows ?? [];
  const grants = o.grants ?? {};
  const credentials = {
    configured: true,
    list: () =>
      Promise.resolve(
        rows.map((r) => ({
          id: r.id,
          pluginId: null,
          allowedHosts: ["openrouter.ai"],
          updatedAt: new Date(Date.UTC(2026, 10, 27, 12, r.minute)),
        })),
      ),
    withSecret: <T>(_space: unknown, id: string, fn: (s: { value: string }) => Promise<T>) =>
      fn({ value: rows.find((r) => r.id === id)!.secret }),
  } as unknown as CredentialStore;
  const g: WebKeyGrants = {
    granted: () => Promise.resolve(new Set(Object.values(grants).flat())),
    grantedTo: (_space, agentId) => Promise.resolve(new Set(grants[agentId] ?? [])),
  };
  const keys = firstWebKeys(spaceWebKeys(credentials, undefined, g), staticWebKeys({ openrouter: o.env ?? null }));
  const openrouter = fakeOpenRouter(o.answer ?? (() => said("Hello.", 0.000015)));
  const fakes = createFakeServices();
  const lines: unknown[] = [];
  const log = { warn: (...a: unknown[]) => void lines.push(a), error: (...a: unknown[]) => void lines.push(a) };
  const service: FastModelService = createFastModel({
    keys,
    budget: fakes.budget,
    client: createStreamChat({ fetch: openrouter.fetch }),
    log,
    agentKeys: (_space, agentId) => Promise.resolve(grants[agentId] ?? []),
  });
  return { service, openrouter, budget: fakes.budget, lines };
}

const req = (over: Partial<FastModelRequest> = {}): FastModelRequest => ({
  agentId: "agent-scout",
  model: "fast/model",
  reasoning: false,
  messages: [{ role: "user", content: "hi" }],
  ...over,
});

async function collect(it: AsyncIterable<FastModelEvent>): Promise<FastModelEvent[]> {
  const out: FastModelEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe("createFastModel: the key", () => {
  it("uses the agent's own saved key first, then a space-wide one, then the env", async () => {
    const rows = [
      { id: "shared", minute: 9, secret: "sk-or-shared" },
      { id: "mine", minute: 1, secret: "sk-or-mine" },
      { id: "theirs", minute: 10, secret: "sk-or-theirs" },
    ];
    const grants = { "agent-scout": ["mine"], "agent-other": ["theirs"] };
    const w = world({ rows, grants, env: ENV_KEY });
    await collect(w.service.stream(space, req()));
    await collect(w.service.stream(space, req({ agentId: "agent-new" })));
    expect(w.openrouter.auths).toEqual(["Bearer sk-or-mine", "Bearer sk-or-shared"]);

    const envOnly = world({ rows: [{ id: "theirs", minute: 1, secret: "sk-or-theirs" }], grants: { "agent-other": ["theirs"] }, env: ENV_KEY });
    await collect(envOnly.service.stream(space, req()));
    expect(envOnly.openrouter.auths).toEqual([`Bearer ${ENV_KEY}`]);
  });

  it("no key anywhere: a no_key error, no request, nothing spent, and ready says so", async () => {
    const w = world({ env: null });
    const events = await collect(w.service.stream(space, req()));
    expect(events).toEqual([
      expect.objectContaining({ type: "error", code: "no_key", message: FAST_MODEL_NO_KEY, costMicrousd: 0 }),
    ]);
    expect(w.openrouter.auths).toHaveLength(0);
    expect(w.budget.recorded).toHaveLength(0);
    await expect(w.service.ready(space, { agentId: "agent-scout" })).resolves.toEqual({
      ok: false,
      code: "no_key",
      message: FAST_MODEL_NO_KEY,
    });
    await expect(world({ env: ENV_KEY }).service.ready(space, {})).resolves.toEqual({ ok: true });
  });

  it("ready without an agent counts a key granted to some agents only; with one, only that agent's keys", async () => {
    const w = world({ rows: [{ id: "theirs", minute: 1, secret: "sk-or-theirs" }], grants: { "agent-a": ["theirs"], "agent-b": ["theirs"] }, env: null });
    await expect(w.service.ready(space, {})).resolves.toEqual({ ok: true, someAgentsOnly: true });
    await expect(w.service.ready(space, { agentId: "agent-a" })).resolves.toEqual({ ok: true });
    await expect(w.service.ready(space, { agentId: "agent-new" })).resolves.toEqual({
      ok: false,
      code: "no_key",
      message: FAST_MODEL_NOT_GRANTED,
    });
    // A turn for the agent without the grant still finds no key: the key stays theirs.
    const events = await collect(w.service.stream(space, req({ agentId: "agent-new" })));
    expect(events).toEqual([expect.objectContaining({ type: "error", code: "no_key" })]);
    expect(w.openrouter.auths).toHaveLength(0);

    // A space-wide key: found for everyone, no "some agents" note.
    const shared = world({ rows: [{ id: "shared", minute: 1, secret: "sk-or-shared" }], env: null });
    await expect(shared.service.ready(space, {})).resolves.toEqual({ ok: true });
  });

  it("never puts the key in an event or a log line", async () => {
    const w = world({
      env: ENV_KEY,
      answer: (auth) => ({ status: 401, text: `rejected ${auth}` }),
    });
    const events = await collect(w.service.stream(space, req({ fallbackModel: "fast/other" })));
    expect(events.at(-1)).toMatchObject({ type: "error", code: "http" });
    expect(JSON.stringify(events)).not.toContain(ENV_KEY);
    expect(JSON.stringify(w.lines)).not.toContain(ENV_KEY);
  });
});

describe("createFastModel: the budget", () => {
  it("checks the agent's budget before the turn and refuses without asking the model", async () => {
    const w = world({ env: ENV_KEY });
    w.budget.refuse("agent_week", "2026-11-30T00:00:00.000Z");
    const events = await collect(w.service.stream(space, req()));
    expect(events).toEqual([
      expect.objectContaining({
        type: "error",
        code: "budget",
        cap: "agent_week",
        resetsAt: "2026-11-30T00:00:00.000Z",
        costMicrousd: 0,
      }),
    ]);
    expect((events[0] as { message: string }).message).toMatch(/This agent has used its budget for the week/);
    expect(w.budget.checks).toEqual([expect.objectContaining({ spaceId: space.id, agentId: "agent-scout" })]);
    expect(w.openrouter.auths).toHaveLength(0);
    expect(w.budget.recorded).toHaveLength(0);
  });

  it("records the turn's cost as spend voice against the agent, before done arrives", async () => {
    const w = world({ env: ENV_KEY, answer: () => said("Hello there.", 0.000015) });
    const events: FastModelEvent[] = [];
    let recordedAtDone = -1;
    for await (const e of w.service.stream(space, req({ ref: "call-1:turn-3" }))) {
      events.push(e);
      if (e.type === "done") recordedAtDone = w.budget.recorded.length;
    }
    expect(events.map((e) => e.type)).toEqual(["text", "usage", "done"]);
    expect(recordedAtDone).toBe(1);
    expect(w.budget.recorded).toEqual([
      {
        spaceId: space.id,
        kind: "voice",
        microusd: 15,
        estimated: false,
        agentId: "agent-scout",
        ref: "call-1:turn-3",
      },
    ]);
  });

  it("records nothing when the provider reported no usage", async () => {
    const w = world({ env: ENV_KEY, answer: () => said("Hello.") });
    const events = await collect(w.service.stream(space, req()));
    expect(events.at(-1)).toMatchObject({ type: "done", usageKnown: false });
    expect(w.budget.recorded).toHaveLength(0);
  });

  it("records the cost of a turn the caller aborted after usage arrived", async () => {
    // usage first, then text: the stop lands after the cost is known
    const w = world({
      env: ENV_KEY,
      answer: () => ({
        status: 200,
        text: [
          sse({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 1, cost: 0.000009 } }).replace("data: [DONE]\n\n", ""),
          sse({ choices: [{ delta: { content: "Sure, " } }] }).replace("data: [DONE]\n\n", ""),
          sse({ choices: [{ delta: { content: "let me look." } }] }),
        ],
      }),
    });
    const stop = new AbortController();
    const events: FastModelEvent[] = [];
    for await (const e of w.service.stream(space, req({ signal: stop.signal }))) {
      events.push(e);
      if (e.type === "text") stop.abort();
    }
    expect(events.at(-1)).toMatchObject({ type: "error", code: "aborted", costMicrousd: 9 });
    expect(w.budget.recorded).toEqual([expect.objectContaining({ kind: "voice", microusd: 9, agentId: "agent-scout" })]);
  });

  it("records the estimate for a turn aborted after the request went out with no usage known", async () => {
    const w = world({
      env: ENV_KEY,
      answer: () => ({
        status: 200,
        text: [
          sse({ choices: [{ delta: { content: "Sure, " } }] }).replace("data: [DONE]\n\n", ""),
          sse({ choices: [{ delta: { content: "let me look." } }] }),
        ],
      }),
    });
    const stop = new AbortController();
    const events: FastModelEvent[] = [];
    for await (const e of w.service.stream(space, req({ signal: stop.signal, ref: "call-1:turn-9" }))) {
      events.push(e);
      if (e.type === "text") stop.abort();
    }
    expect(events.at(-1)).toMatchObject({ type: "error", code: "aborted", usageKnown: false });
    expect(w.budget.recorded).toEqual([
      {
        spaceId: space.id,
        kind: "voice",
        microusd: FAST_MODEL_TURN_ESTIMATE_MICROUSD,
        estimated: true,
        agentId: "agent-scout",
        ref: "call-1:turn-9",
      },
    ]);
  });

  it("records nothing for a turn aborted before the request went out", async () => {
    const w = world({ env: ENV_KEY });
    const stop = new AbortController();
    stop.abort();
    const events = await collect(w.service.stream(space, req({ signal: stop.signal })));
    expect(events.at(-1)).toMatchObject({ type: "error", code: "aborted" });
    expect(w.openrouter.auths).toHaveLength(0);
    expect(w.budget.recorded).toHaveLength(0);
  });
});
