// `search_web` and `ask_web` over the real kernel, engine and credential store, with a fake fetch
// behind them: a freshly made agent is granted both, the editor shows them as always on, a saved
// Tavily key is used, a missing OpenRouter key is a sentence the agent can relay, a key granted to
// an agent serves that agent's web tools only, and a key saved mid-conversation works on the next call.
import { listAgentCredentialIds } from "@polvo/db";
import { intersectGrants } from "@polvo/engine";
import { isTerminalRunState } from "@polvo/kernel";
import { fakeScripts } from "@polvo/kernel/testing";
import { messageCreateResult, runSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld, until, webCalls } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const TAVILY_SECRET = "tvly-test-0123456789-NOT-REAL";

describe.skipIf(!reachable)("web tools", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let userId: string;
  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });

  async function newAgent(name = `Fresh ${Math.random().toString(36).slice(2, 7)}`) {
    const a = await call("POST", "/api/agents", { name, harness: "fake", model: "fake-1", allowedTools: [] });
    expect(a.statusCode).toBe(201);
    return a.json<{ id: string }>().id;
  }

  async function openThread(agentId: string) {
    return (await w.engine.threads.open(await w.spaceRef(space), agentId)).threadId;
  }

  /** One run in `threadId` (default: a fresh agent's new thread). */
  async function runWith(script: Parameters<World["harness"]["script"]>[0], threadId?: string) {
    const thread = threadId ?? (await openThread(await newAgent()));
    w.harness.script(script);
    const sent = await call("POST", `/api/threads/${thread}/messages`, { text: "Look it up", timezone: "UTC" });
    expect(sent.statusCode).toBe(201);
    const { run } = messageCreateResult.parse(sent.json());
    await until(async () => isTerminalRunState(runSchema.parse((await call("GET", `/api/runs/${run!.id}`)).json()).status), "run");
    await w.engine.idle();
    return run!.id;
  }

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    userId = s.userId;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("shows both in the agent editor as always on", async () => {
    const opts = await call("GET", "/api/agent-editor/options");
    const tools = opts.json<{ tools: { id: string; label: string; alwaysOn: boolean }[] }>().tools;
    expect(tools.find((t) => t.id === "search_web")).toMatchObject({ label: "Search the web", alwaysOn: true });
    expect(tools.find((t) => t.id === "ask_web")).toMatchObject({ label: "Ask the web", alwaysOn: true });
    expect(tools.find((t) => t.id === "test_post")).toMatchObject({ alwaysOn: false });
  });

  it("grants a freshly made agent both, and search_web uses the Tavily key saved for the space", async () => {
    const saved = await call("POST", "/api/credentials", { name: "Tavily", type: "api_key", allowedHosts: ["api.tavily.com"], secret: TAVILY_SECRET });
    expect(saved.statusCode).toBe(201);
    webCalls.length = 0;
    const runId = await runWith(fakeScripts.appTool("search_web", { query: "octopus facts" }, "Found it"));

    const req = w.harness.runs.find((r) => r.runId === runId)!;
    expect(req.mcp!.tools).toEqual(expect.arrayContaining(["search_web", "ask_web"]));
    expect(req.instructions).toContain("mcp__polvo__search_web");

    expect(webCalls).toHaveLength(1);
    expect(webCalls[0]).toMatchObject({ url: "https://api.tavily.com/search", authorization: `Bearer ${TAVILY_SECRET}` });
    const result = w.harness.toolResults.at(-1)!;
    expect(result.name).toBe("search_web");
    const text = JSON.stringify(result.response);
    // Untrusted content, and no key in what the model sees.
    expect(text).toMatch(/untrusted-/);
    expect(text).toContain("https://example.com/a");
    expect(text).not.toContain(TAVILY_SECRET);

    const run = runSchema.parse((await call("GET", `/api/runs/${runId}`)).json());
    expect(run.status).toBe("succeeded");
  });

  it("answers ask_web with a sentence to relay when no OpenRouter key is set", async () => {
    webCalls.length = 0;
    await runWith(fakeScripts.appTool("ask_web", { question: "What is new?" }, "Told the owner"));
    expect(webCalls).toHaveLength(0);
    expect(JSON.stringify(w.harness.toolResults.at(-1)!.response)).toContain("Asking the web is not set up");
  });

  it("ask_web uses an OpenRouter key granted to the calling agent, never to another; space-wide it is shared", async () => {
    const holderId = await newAgent("Holder");
    const holderThread = await openThread(holderId);
    const saved = await call("POST", "/api/credentials", { name: "OR", type: "api_key", allowedHosts: ["openrouter.ai"], secret: "sk-or-test-NOT-REAL" });
    expect(saved.statusCode).toBe(201);
    const credId = saved.json<{ id: string }>().id;
    expect((await call("PATCH", `/api/agents/${holderId}`, { credentialIds: [credId] })).statusCode).toBe(200);

    // The agent it was granted to uses it.
    webCalls.length = 0;
    await runWith(fakeScripts.appTool("ask_web", { question: "What is new?" }, "Done"), holderThread);
    expect(webCalls).toHaveLength(1);
    expect(webCalls[0]!.authorization).toBe("Bearer sk-or-test-NOT-REAL");

    // Another agent does not.
    webCalls.length = 0;
    await runWith(fakeScripts.appTool("ask_web", { question: "What is new?" }, "Told the owner"));
    expect(webCalls).toHaveLength(0);
    expect(JSON.stringify(w.harness.toolResults.at(-1)!.response)).toContain("Asking the web is not set up");

    // Ungranted, it is space-wide again: every agent's web tools use it.
    expect((await call("PATCH", `/api/agents/${holderId}`, { credentialIds: [] })).statusCode).toBe(200);
    webCalls.length = 0;
    await runWith(fakeScripts.appTool("ask_web", { question: "What is new?" }, "Done"));
    expect(webCalls).toHaveLength(1);
    expect(webCalls[0]!.authorization).toBe("Bearer sk-or-test-NOT-REAL");
    expect((await call("DELETE", `/api/credentials/${credId}`)).statusCode).toBeLessThan(300);
  });

  it("finds a key saved and granted mid-conversation on the next call in the same thread", async () => {
    const scoutId = await newAgent();
    const thread = await openThread(scoutId);

    webCalls.length = 0;
    await runWith(fakeScripts.appTool("ask_web", { question: "What is new?" }, "Told the owner"), thread);
    expect(webCalls).toHaveLength(0);
    expect(JSON.stringify(w.harness.toolResults.at(-1)!.response)).toContain("Asking the web is not set up");

    const saved = await call("POST", "/api/credentials", { name: "OR mid", type: "api_key", allowedHosts: ["openrouter.ai"], secret: "sk-or-mid-NOT-REAL" });
    expect(saved.statusCode).toBe(201);
    const credId = saved.json<{ id: string }>().id;
    expect((await call("PATCH", `/api/agents/${scoutId}`, { credentialIds: [credId] })).statusCode).toBe(200);

    await runWith(fakeScripts.appTool("ask_web", { question: "And now?" }, "Done"), thread);
    expect(webCalls).toHaveLength(1);
    expect(webCalls[0]!.authorization).toBe("Bearer sk-or-mid-NOT-REAL");
  });

  it("a helper's ask_web uses a key only when both it and its lead hold it (DEL-4)", async () => {
    const leadId = await newAgent();
    const helperId = await newAgent();
    const saved = await call("POST", "/api/credentials", { name: "OR X", type: "api_key", allowedHosts: ["openrouter.ai"], secret: "sk-or-x-NOT-REAL" });
    expect(saved.statusCode).toBe(201);
    const x = saved.json<{ id: string }>().id;
    const ref = await w.spaceRef(space);
    // A helper run as delegation starts it: the grants both the lead and the helper hold.
    const askViaHelper = async (leadCredentials: string[]) => {
      webCalls.length = 0;
      const before = w.harness.toolResults.length;
      const web = ["search_web", "ask_web"];
      const grants = intersectGrants(
        { tools: web, credentials: leadCredentials },
        { tools: web, credentials: await listAgentCredentialIds(ref, helperId) },
      );
      w.harness.script(fakeScripts.appTool("ask_web", { question: "What is new?" }, "Answered"));
      const started = await w.engine.runs.start(ref, { agentId: helperId, prompt: "Ask the web what is new", origin: { kind: "owner", userId } }, { grants });
      await until(async () => isTerminalRunState(runSchema.parse((await call("GET", `/api/runs/${started.runId}`)).json()).status), "helper run");
      await w.engine.idle();
      const asked = w.harness.toolResults.slice(before).find((r) => r.name === "ask_web");
      expect(asked).toBeDefined();
      return asked!;
    };

    // Only the helper holds X: its run may not use it, and there is no space-wide key to fall to.
    expect((await call("PATCH", `/api/agents/${helperId}`, { credentialIds: [x] })).statusCode).toBe(200);
    const refused = await askViaHelper([]);
    expect(webCalls).toHaveLength(0);
    expect(JSON.stringify(refused.response)).toContain("Asking the web is not set up");

    // Lead and helper both hold X (the owner's case: Polvo and Scout): the helper uses it.
    expect((await call("PATCH", `/api/agents/${leadId}`, { credentialIds: [x] })).statusCode).toBe(200);
    await askViaHelper(await listAgentCredentialIds(ref, leadId));
    expect(webCalls).toHaveLength(1);
    expect(webCalls[0]!.authorization).toBe("Bearer sk-or-x-NOT-REAL");
  });
});
