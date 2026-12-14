// The automations contract, live: the composed server (real Postgres, the real runner and
// scheduler, the fake harness, the fake Slack) driven by the web app's own client functions
// (`apps/web/src/api/automations.ts`), every answer parsed with the shared schemas. The
// sentence-starter graph comes from the editor's own model code, not written by hand.
//
// No test here can reach a real Claude CLI: the stack registers the kernel's fake harness under
// the id `claude` in place of the Claude plugin (`startStack`), and `POLVO_CLAUDE_BIN` points at
// the stand-in binary in case anything still looks for one.
import path from "node:path";
import { fileURLToPath } from "node:url";

import { fakeScripts } from "@polvo/kernel/testing";
import { createFakeSlack, createSlackPluginForFake } from "@polvo/plugin-slack/testing";
import type { FakeSlack } from "@polvo/plugin-slack/testing";
import {
  automationRunSchema,
  automationSchema,
  automationNodeTypeSchema,
  automationUpdatePreviewSchema,
  bundledAutomationSchema,
  editorCatalogSchema,
  graphIssueSchema,
} from "@polvo/shared";
import type { AutomationDto, AutomationRunDto, EditorCatalog, GraphIssue } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { Client, ORIGIN, SKIP_MESSAGE, dbReachable, finished as runFinished, removeDir, send, setupOwner, startStack, tempDir, threadOf, throwawayDb, until } from "../e2e/support/stack.js";
import type { Stack } from "../e2e/support/stack.js";

const here = path.dirname(fileURLToPath(import.meta.url));
process.env.POLVO_CLAUDE_BIN = path.join(here, "../e2e/support/fake-claude.mjs");
const WEB = path.resolve(here, "../../../web/src");

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** The web client, as `apps/web/src/api/automations.ts` exports it (loaded at run time, not type-checked here). */
interface WebClient {
  listAutomations(): Promise<unknown[]>;
  listNodeTypes(): Promise<unknown[]>;
  getAutomation(id: string): Promise<unknown>;
  createAutomation(body: unknown): Promise<unknown>;
  updateAutomation(id: string, body: unknown): Promise<unknown>;
  deleteAutomation(id: string): Promise<void>;
  runAutomation(id: string, note?: string): Promise<unknown>;
  listAutomationRuns(id: string): Promise<unknown[]>;
  getAutomationRun(runId: string): Promise<unknown>;
  getEditorCatalog(): Promise<unknown>;
  validateAutomationGraph(graph: unknown): Promise<unknown[]>;
  listBundledAutomations(): Promise<unknown[]>;
  installBundledAutomation(key: string, pluginId?: string): Promise<unknown>;
  getAutomationUpdatePreview(id: string): Promise<unknown>;
  applyAutomationUpdate(id: string, force?: boolean): Promise<unknown>;
  duplicateAutomation(id: string): Promise<unknown>;
  decideAutomationStep(runId: string, nodeId: string, decision: "approve" | "deny"): Promise<unknown>;
  cancelAutomationRun(runId: string): Promise<unknown>;
  retryAutomationRun(runId: string): Promise<unknown>;
  refusedIssues(err: unknown): GraphIssue[] | null;
}
/** The editor's model: "When … ask <agent> to … (and tell me)". */
interface EditorModel {
  sentenceGraph(
    s: { trigger: { type: string; config: Record<string, unknown> }; agentId: string; prompt: string; tellMe: boolean },
    catalog: EditorCatalog,
    agents: { id: string; name: string }[],
  ): { nodes: AutomationDto["nodes"]; edges: AutomationDto["edges"] };
  DEFAULT_AT: string;
}

const auto = (v: unknown) => automationSchema.parse(v);
const run = (v: unknown) => automationRunSchema.parse(v);
const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    return err as Error & { status: number; code: string; details?: unknown };
  }
  throw new Error("expected a refusal");
};

describe.skipIf(!reachable)("automations contract (web client against the composed server)", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let slack: FakeSlack;
  const clock = { offsetMs: 0 };
  let c: Client;
  let web: WebClient;
  let model: EditorModel;
  let spaceId: string;
  let agentId: string;

  const finished = (id: string, ms = 20_000) =>
    until(async () => {
      const r = run(await web.getAutomationRun(id));
      return r.status === "running" || r.status === "queued" ? null : r;
    }, `automation run ${id}`, ms);

  const routineThread = (automationId: string) =>
    until(async () => {
      const list = await c.get<{ items: { id: string; kind: string; automationId: string | null; title: string }[] }>("/api/threads");
      return list.json.items.find((t) => t.automationId === automationId);
    }, "the routine thread");

  const threadTexts = async (threadId: string) => {
    const page = await c.get<{ items: { kind: string; message?: { text: string }; run?: AutomationRunDto }[] }>(`/api/threads/${threadId}/messages`);
    expect(page.status, page.text).toBe(200);
    return page.json.items;
  };

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    slack = await createFakeSlack();
    stack = await startStack({ dbUrl: db.url, dataDir, slackPlugin: createSlackPluginForFake(slack), clock });
    c = new Client(stack.urls.api);
    ({ spaceId } = await setupOwner(c));

    // The web client's `fetch("/api/…")` goes to the test server with the owner's cookie.
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: string | URL | Request, init: RequestInit = {}) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith("/api/")) return realFetch(input, init);
      const headers = { ...(init.headers as Record<string, string>), origin: ORIGIN, cookie: c.cookie };
      return realFetch(new URL(url, stack.urls.api), { ...init, headers });
    });
    const state = (await import(/* @vite-ignore */ path.join(WEB, "state/activeSpace.ts"))) as { setActiveSpaceId(id: string): void };
    state.setActiveSpaceId(spaceId);
    web = (await import(/* @vite-ignore */ path.join(WEB, "api/automations.ts"))) as WebClient;
    model = (await import(/* @vite-ignore */ path.join(WEB, "routes/automations/editor/model/steps.ts"))) as EditorModel;

    const made = await c.post<{ id: string }>("/api/agents", { name: "Scout", harness: "claude" });
    expect(made.status, made.text).toBe(201);
    agentId = made.json.id;
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await stack?.stop();
    await slack?.close();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  it("getEditorCatalog: the real catalog, the space's time zone, and why Slack's steps are missing", async () => {
    const cat = editorCatalogSchema.parse(await web.getEditorCatalog());
    const types = cat.nodeTypes.map((t) => t.type);
    expect(types).toEqual(expect.arrayContaining(["core.schedule", "core.manual", "core.prompt_agent", "core.send_message", "core.wait_approval", "core.branch", "core.call_tool"]));
    expect(types.some((t) => t.startsWith("slack."))).toBe(false);
    expect(cat.timeZone).toBe("America/Sao_Paulo");
    const slackOff = cat.unavailable?.find((u) => u.pluginId === "slack");
    expect(slackOff?.reason).toMatch(/Switch Slack on/);
    // Every config schema is something the form can draw.
    for (const t of cat.nodeTypes) expect(t.configSchema.type).toBe("object");
  });

  it("listNodeTypes: the simpler list", async () => {
    const items = z.array(automationNodeTypeSchema).parse(await web.listNodeTypes());
    expect(items.find((t) => t.type === "core.prompt_agent")?.kind).toBe("action");
  });

  it("validateAutomationGraph: issues the editor can place on a step and a field", async () => {
    const issues = z.array(graphIssueSchema).parse(
      await web.validateAutomationGraph({
        nodes: [
          { id: "when", type: "core.manual", kind: "trigger", label: "", config: {}, position: { x: 0, y: 0 } },
          { id: "ask", type: "core.prompt_agent", kind: "action", label: "Ask", config: { agentId: "", prompt: "" }, position: { x: 0, y: 0 } },
        ],
        edges: [{ id: "e1", source: "when", target: "ask" }],
      }),
    );
    const onAsk = issues.filter((i) => i.nodeId === "ask" && i.severity === "error");
    expect(onAsk.map((i) => i.field)).toEqual(expect.arrayContaining(["agentId", "prompt"]));
  });

  it("the sentence starter: saved off, switched on, run with a note, steps light up, the answer lands in the routine's thread", async () => {
    const catalog = editorCatalogSchema.parse(await web.getEditorCatalog());
    const graph = model.sentenceGraph(
      { trigger: { type: "core.schedule", config: { at: model.DEFAULT_AT } }, agentId, prompt: "Give me three headlines about octopuses.", tellMe: true },
      catalog,
      [{ id: agentId, name: "Scout" }],
    );
    // As the editor saves a new one: switched off first.
    const created = auto(await web.createAutomation({ name: "Morning headlines", description: "", enabled: false, nodes: graph.nodes, edges: graph.edges, dailyCapMicrousd: null }));
    expect(created.enabled).toBe(false);
    expect(created.runnable).toBe(true);
    expect(created.issues).toEqual([]);
    expect(created.disabledReason).toBeNull();
    expect(created.nodes.map((n) => [n.kind, n.label !== ""])).toEqual([["trigger", true], ["action", true], ["action", true]]);
    expect(created.triggerSummary).toMatch(/08:00/);
    expect(created.nextRunAt).toBeNull();

    const on = auto(await web.updateAutomation(created.id, { enabled: true }));
    expect(on.enabled).toBe(true);
    expect(on.nextRunAt).not.toBeNull();
    expect(on.timeZone).toBe("America/Sao_Paulo");
    expect(on.threadId).not.toBeNull();

    // The agent takes a moment, so its step is seen working.
    stack.fake.script([{ sleepMs: 1200 }, ...fakeScripts.reply("1. Octopuses have three hearts.\n2. They taste with their arms.\n3. Some use tools.", { costMicrousd: 12_000 })]);
    const started = run(await web.runAutomation(created.id, "Keep it short"));
    expect(started.trigger).toBe("manual");
    expect(started.note).toBe("Keep it short");
    const askId = graph.nodes.find((n) => n.type === "core.prompt_agent")!.id;
    const working = await until(async () => {
      const r = run(await web.getAutomationRun(started.id));
      return r.nodes.find((n) => n.nodeId === askId && n.status === "waiting") ? r : null;
    }, "the agent step to be working");
    const ask = working.nodes.find((n) => n.nodeId === askId)!;
    expect(ask.waitingFor).toBe("agent");
    expect(ask.label).toBe(graph.nodes.find((n) => n.id === askId)!.label);

    const done = await finished(started.id);
    expect(done.status).toBe("succeeded");
    expect(done.nodes.every((n) => n.status === "succeeded")).toBe(true);
    const answered = done.nodes.find((n) => n.nodeId === askId)!;
    expect(answered.summary).toBe("1. Octopuses have three hearts.");
    expect(answered.sessionId).not.toBeNull();
    expect(answered.costMicrousd).toBe(12_000);
    expect((answered.output as { text: string }).text).toMatch(/three hearts/);
    expect(stack.fake.runs.at(-1)?.prompt).toContain("octopuses");

    const thread = await routineThread(created.id);
    expect(thread.id).toBe(on.threadId);
    expect(thread.kind).toBe("routine");
    const items = await threadTexts(thread.id);
    expect(items.some((i) => i.kind === "routine_run" && i.run?.id === started.id)).toBe(true);
    expect(items.some((i) => i.message?.text.includes("Octopuses have three hearts."))).toBe(true);

    const listed = z.array(automationSchema).parse(await web.listAutomations()).find((a) => a.id === created.id)!;
    expect(listed.lastRunId).toBe(started.id);
    expect(listed.lastRunStatus).toBe("succeeded");
    expect(listed.lastRunSummary).toMatch(/three hearts/);
    expect(listed.waitingRunId).toBeNull();

    const runs = z.array(automationRunSchema).parse(await web.listAutomationRuns(created.id));
    expect(runs.map((r) => r.id)).toContain(started.id);
    auto(await web.updateAutomation(created.id, { enabled: false }));
  });

  const waitGraph = {
    nodes: [
      { id: "when", type: "core.manual", kind: "trigger", label: "When I press run", config: {}, position: { x: 0, y: 0 } },
      { id: "ok", type: "core.wait_approval", kind: "action", label: "Wait for my OK", config: { summary: "Post the note for {{automation.name}}?" }, position: { x: 0, y: 120 } },
      { id: "tell", type: "core.send_message", kind: "action", label: "Tell me", config: { text: "Approved and posted." }, position: { x: 0, y: 240 } },
    ],
    edges: [
      { id: "e1", source: "when", target: "ok" },
      { id: "e2", source: "ok", target: "tell" },
    ],
  };

  const waitingOn = (id: string) =>
    until(async () => {
      const r = run(await web.getAutomationRun(id));
      return r.nodes.find((n) => n.nodeId === "ok" && n.status === "waiting") ? r : null;
    }, "the step to wait for the OK");

  it("decideAutomationStep: a step that waits for the OK, answered yes and answered no", async () => {
    const a = auto(await web.createAutomation({ name: "Ask first", enabled: true, ...waitGraph }));

    const first = run(await web.runAutomation(a.id));
    const waiting = await waitingOn(first.id);
    const step = waiting.nodes.find((n) => n.nodeId === "ok")!;
    expect(step.waitingFor).toBe("approval");
    expect(step.summary).toBe("Post the note for Ask first?");
    expect(auto(await web.getAutomation(a.id)).waitingRunId).toBe(first.id);
    run(await web.decideAutomationStep(first.id, "ok", "approve"));
    const yes = await finished(first.id);
    expect(yes.status).toBe("succeeded");
    expect(yes.nodes.find((n) => n.nodeId === "tell")?.status).toBe("succeeded");
    // Answering twice is refused in words.
    const twice = await refusal(web.decideAutomationStep(first.id, "ok", "approve"));
    expect(twice.status).toBe(409);

    const second = run(await web.runAutomation(a.id));
    await waitingOn(second.id);
    run(await web.decideAutomationStep(second.id, "ok", "deny"));
    const no = await finished(second.id);
    expect(no.status).toBe("failed");
    const denied = no.nodes.find((n) => n.nodeId === "ok")!;
    expect(denied.reason).toBe("denied");
    expect(no.nodes.find((n) => n.nodeId === "tell")?.status).toBe("skipped");
    expect(auto(await web.getAutomation(a.id)).waitingRunId).toBeNull();
  });

  it("cancelAutomationRun and retryAutomationRun: stopping a waiting run, then running it again", async () => {
    const a = auto(await web.createAutomation({ name: "Stop me", enabled: false, ...waitGraph }));
    const r = run(await web.runAutomation(a.id));
    await waitingOn(r.id);
    const stopped = run(await web.cancelAutomationRun(r.id));
    expect(stopped.status).toBe("canceled");
    expect(stopped.nodes.find((n) => n.nodeId === "ok")?.reason).toBe("stopped");
    const again = run(await web.retryAutomationRun(r.id));
    expect(again.retryOf).toBe(r.id);
    await waitingOn(again.id);
    run(await web.cancelAutomationRun(again.id));
  });

  it("a step into the agent's busy chat waits its turn, and the run view says so", async () => {
    const thread = await threadOf(c, agentId);
    // The owner is mid-conversation: a reply that takes a while.
    stack.fake.script([{ sleepMs: 4000 }, ...fakeScripts.reply("Still here.")]);
    const owner = await send(c, thread, "Let us talk first.");
    const a = auto(
      await web.createAutomation({
        name: "Brief in my chat",
        enabled: false,
        nodes: [
          { id: "when", type: "core.manual", kind: "trigger", label: "When I press run", config: {}, position: { x: 0, y: 0 } },
          { id: "ask", type: "core.prompt_agent", kind: "action", label: "Brief me", config: { agentId, prompt: "Morning brief.", thread: "agent" }, position: { x: 0, y: 120 } },
        ],
        edges: [{ id: "e1", source: "when", target: "ask" }],
      }),
    );
    const r = run(await web.runAutomation(a.id));
    const waiting = await until(async () => {
      const got = run(await web.getAutomationRun(r.id));
      return got.nodes.find((n) => n.nodeId === "ask" && n.status === "waiting") ? got : null;
    }, "the agent step to wait for the chat");
    const step = waiting.nodes.find((n) => n.nodeId === "ask")!;
    expect(step.summary).toBe("Waiting for the chat to be free.");
    expect(step.waitingFor).toBe("agent");
    expect(waiting.status).toBe("running");
    run(await web.cancelAutomationRun(r.id));
    expect((await runFinished(c, owner.runId)).status).toBe("succeeded");
    // It started nothing in the busy chat: the owner's run is the only one that ran.
    expect(stack.fake.runs.some((x) => x.prompt.includes("Let us talk first."))).toBe(true);
    expect(stack.fake.runs.some((x) => x.prompt.includes("Morning brief."))).toBe(false);
  });

  it("an invalid graph saves while off, is refused when switched on or run, with issues the editor can place", async () => {
    const a = auto(
      await web.createAutomation({
        name: "Half done",
        enabled: false,
        nodes: [
          { id: "when", type: "core.manual", kind: "trigger", label: "", config: {}, position: { x: 0, y: 0 } },
          { id: "ask", type: "core.prompt_agent", kind: "action", label: "", config: { agentId, prompt: "" }, position: { x: 0, y: 0 } },
        ],
        edges: [{ id: "e1", source: "when", target: "ask" }],
      }),
    );
    expect(a.runnable).toBe(false);
    expect(a.disabledReason).toMatchObject({ kind: "needs_fix", text: "1 thing to fix", fixes: 1 });
    expect(a.issues?.[0]).toMatchObject({ nodeId: "ask", field: "prompt", severity: "error" });

    const on = await refusal(web.updateAutomation(a.id, { enabled: true }));
    expect(on.status).toBe(400);
    expect(web.refusedIssues(on)?.[0]).toMatchObject({ nodeId: "ask", field: "prompt" });
    const ran = await refusal(web.runAutomation(a.id));
    expect(web.refusedIssues(ran)?.length).toBe(1);

    // Fixed, switched on, then saving errors while on is refused too.
    const fixed = auto(await web.updateAutomation(a.id, { nodes: [a.nodes[0], { ...a.nodes[1], config: { agentId, prompt: "Hi" } }], enabled: true }));
    expect(fixed.enabled).toBe(true);
    const whileOn = await refusal(web.updateAutomation(a.id, { nodes: a.nodes }));
    expect(web.refusedIssues(whileOn)?.[0]?.field).toBe("prompt");
    auto(await web.updateAutomation(a.id, { enabled: false }));
  });

  it("a schedule fires at its slot (fake clock), then a slot missed by more than 30 minutes is recorded, not run", async () => {
    const a = auto(
      await web.createAutomation({
        name: "Hourly note",
        enabled: true,
        nodes: [
          { id: "every", type: "core.schedule", kind: "trigger", label: "", config: { at: "every 1h" }, position: { x: 0, y: 0 } },
          { id: "tell", type: "core.send_message", kind: "action", label: "", config: { text: "Tick at {{trigger.scheduledFor}}" }, position: { x: 0, y: 0 } },
        ],
        edges: [{ id: "e1", source: "every", target: "tell" }],
      }),
    );
    expect(a.triggerSummary).toBe("Every hour");
    expect(z.array(automationRunSchema).parse(await web.listAutomationRuns(a.id))).toHaveLength(0);
    const now = Date.now() + clock.offsetMs;
    const nextHour = Math.ceil((now + 1) / 3_600_000) * 3_600_000;
    expect(new Date(a.nextRunAt!).getTime()).toBe(nextHour);

    clock.offsetMs = nextHour + 60_000 - Date.now();
    await stack.composed.automations.tick();
    const fired = await until(async () => {
      const runs = z.array(automationRunSchema).parse(await web.listAutomationRuns(a.id));
      return runs.find((r) => r.status === "succeeded");
    }, "the scheduled run");
    expect(fired.trigger).toBe("schedule");

    // Two hours and three quarters later: the next slots were missed while "polvo was closed".
    clock.offsetMs = nextHour + 2 * 3_600_000 + 45 * 60_000 - Date.now();
    await stack.composed.automations.tick();
    const missed = await until(async () => {
      const runs = z.array(automationRunSchema).parse(await web.listAutomationRuns(a.id));
      return runs.find((r) => r.skipReason === "missed");
    }, "the missed run");
    expect(missed.status).toBe("canceled");
    expect(missed.missedReason).toMatch(/not running then/);
    expect(missed.nodes.every((n) => n.status === "skipped")).toBe(true);
    auto(await web.updateAutomation(a.id, { enabled: false }));
    clock.offsetMs = 0;
  });

  it("the six ready-made automations install switched off, with their agents, and run their first step", async () => {
    const bundled = z.array(bundledAutomationSchema).parse(await web.listBundledAutomations());
    const core = bundled.filter((b) => b.pluginId === "bundles");
    expect(core.map((b) => b.key).sort()).toEqual([
      "core/friday-changelog", "core/hourly-work-loop", "core/morning-brief", "core/morning-summary", "core/plan-my-day", "core/weekly-memory-tidy",
    ]);
    expect(core.every((b) => b.whenOn.length > 0 && b.nodes.length > 1)).toBe(true);

    for (const b of core) {
      const a = auto(await web.installBundledAutomation(b.key, b.pluginId));
      expect(a.enabled).toBe(false);
      expect(a.runnable, JSON.stringify(a.issues)).toBe(true);
      // No warning either: every step type resolves, and every reference has a field.
      expect(a.issues, b.key).toEqual([]);
      expect(a.source).toMatchObject({ plugin: "bundles", key: b.key, edited: false, updateAvailable: false });
      const r = run(await web.runAutomation(a.id));
      const done = await finished(r.id);
      const firstStep = done.nodes.find((n) => n.status !== "skipped" && n.type !== "core.schedule" && n.type !== "core.manual");
      expect(firstStep?.status, JSON.stringify(done.nodes)).toBe("succeeded");
    }
    const agents = await c.get<{ items: { name: string }[] }>("/api/agents");
    expect(agents.json.items.map((x) => x.name)).toEqual(expect.arrayContaining(["Ori", "Pena"]));
    const again = z.array(bundledAutomationSchema).parse(await web.listBundledAutomations());
    expect(again.filter((b) => b.pluginId === "bundles").every((b) => b.installedId !== null)).toBe(true);
  });

  it("a ready-made one with slots to fill says so, and is not installed from here", async () => {
    expect((await c.call("PATCH", "/api/plugins/github", { enabled: true })).status).toBe(200);
    const bundled = z.array(bundledAutomationSchema).parse(await web.listBundledAutomations());
    const github = bundled.filter((b) => b.pluginId === "github");
    expect(github.map((b) => b.key).sort()).toEqual(["github/review-fix-prs", "github/review-prs", "github/review-resolve-prs"]);
    expect(github.every((b) => b.needsSetup)).toBe(true);
    expect(bundled.filter((b) => b.pluginId === "bundles").every((b) => !b.needsSetup)).toBe(true);

    const res = await c.call<{ error: { code: string; message: string } }>("POST", "/api/automations/bundled/install", {
      key: "github/review-resolve-prs",
      pluginId: "github",
    });
    expect(res.status).toBe(409);
    expect(res.json.error.message).toMatch(/set up per repository/);
  });

  it("getAutomationUpdatePreview and applyAutomationUpdate: the plugin's version, and an edited copy needs force", async () => {
    const list = z.array(automationSchema).parse(await web.listAutomations());
    const a = list.find((x) => x.marketEntryId === "core/plan-my-day")!;
    const preview = automationUpdatePreviewSchema.parse(await web.getAutomationUpdatePreview(a.id));
    expect(preview.diff).toEqual({ added: [], removed: [], changed: [], edgesChanged: false });
    expect(preview.incoming.nodes.map((n) => n.id)).toEqual(a.nodes.map((n) => n.id));

    const step = a.nodes.find((n) => n.type === "core.prompt_agent")!;
    const edited = auto(await web.updateAutomation(a.id, { nodes: a.nodes.map((n) => (n.id === step.id ? { ...n, config: { ...n.config, prompt: "Plan only the morning." } } : n)) }));
    expect(edited.source?.edited).toBe(true);
    const changed = automationUpdatePreviewSchema.parse(await web.getAutomationUpdatePreview(a.id));
    expect(changed.diff.changed).toEqual([step.id]);
    const refused = await refusal(web.applyAutomationUpdate(a.id));
    expect(refused.status).toBe(409);
    const back = auto(await web.applyAutomationUpdate(a.id, true));
    expect(back.source?.edited).toBe(false);
  });

  it("a Slack-started automation says why it cannot run while Slack is off", async () => {
    const a = auto(
      await web.createAutomation({
        name: "From Slack",
        enabled: false,
        nodes: [
          { id: "when", type: "slack.message", label: "", config: {}, position: { x: 0, y: 0 } },
          { id: "tell", type: "core.send_message", label: "", config: { text: "Got: {{trigger.text}}" }, position: { x: 0, y: 0 } },
        ],
        edges: [{ id: "e1", source: "when", target: "tell" }],
      }),
    );
    expect(a.runnable).toBe(false);
    expect(a.disabledReason).toMatchObject({ kind: "needs_plugin", pluginId: "slack", pluginName: "Slack", text: "Needs Slack turned on" });
    expect(a.issues?.find((i) => i.code === "unknown_type")?.message).toMatch(/Slack/);
    const on = await refusal(web.updateAutomation(a.id, { enabled: true }));
    expect(web.refusedIssues(on)?.some((i) => i.code === "unknown_type")).toBe(true);
    const ran = await refusal(web.runAutomation(a.id));
    expect(ran.status).toBe(400);
  });

  it("the read steps: in the step picker as free logic steps, and a routine branches on them (#643)", async () => {
    const catalog = editorCatalogSchema.parse(await web.getEditorCatalog());
    for (const type of ["core.read_agent_runs", "core.read_agents_working", "core.read_waiting_on_owner"])
      expect(catalog.nodeTypes.find((n) => n.type === type), type).toMatchObject({ pluginId: "core", category: "logic" });
    expect(catalog.tools.find((t) => t.name === "work_status")).toBeUndefined();
    const a = auto(
      await web.createAutomation({
        name: "Work gate",
        enabled: true,
        nodes: [
          { id: "when", type: "core.manual", kind: "trigger", label: "When I press run", config: {}, position: { x: 0, y: 0 } },
          { id: "working", type: "core.read_agents_working", kind: "action", label: "Who is working", config: {}, position: { x: 0, y: 120 } },
          { id: "runs", type: "core.read_agent_runs", kind: "action", label: "Today's runs", config: {}, position: { x: 0, y: 240 } },
          { id: "waiting", type: "core.read_waiting_on_owner", kind: "action", label: "Waiting on me", config: {}, position: { x: 0, y: 360 } },
          { id: "go", type: "core.branch", kind: "action", label: "Idle?", config: { left: "{{working.output.idle}}", op: "eq", right: "true" }, position: { x: 0, y: 480 } },
          { id: "tell", type: "core.send_message", kind: "action", label: "Tell me", config: { text: "{{runs.output.started}} runs today, {{waiting.output.count}} waiting" }, position: { x: 0, y: 600 } },
        ],
        edges: [
          { id: "e1", source: "when", target: "working" },
          { id: "e2", source: "working", target: "runs" },
          { id: "e3", source: "runs", target: "waiting" },
          { id: "e4", source: "waiting", target: "go" },
          { id: "e5", source: "go", sourcePort: "true", target: "tell" },
        ],
      }),
    );
    expect(a.issues).toEqual([]);
    const done = await finished(run(await web.runAutomation(a.id)).id);
    expect(done.status).toBe("succeeded");
    const working = done.nodes.find((n) => n.nodeId === "working")!;
    expect(working.status).toBe("succeeded");
    const out = working.output as { idle: boolean; agents: string[] };
    expect(typeof out.idle).toBe("boolean");
    expect(Array.isArray(out.agents)).toBe(true);
    expect((done.nodes.find((n) => n.nodeId === "runs")!.output as { localDate: string }).localDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof (done.nodes.find((n) => n.nodeId === "waiting")!.output as { count: number }).count).toBe("number");
    // The branch follows the read: "tell" runs only when nobody is working.
    expect(done.nodes.find((n) => n.nodeId === "tell")?.status ?? "skipped").toBe(out.idle ? "succeeded" : "skipped");
    auto(await web.updateAutomation(a.id, { enabled: false }));
  });

  /** manual → today's agent runs → branch on `left` → "tell" on true, "held" on false. */
  const gateGraph = (left: string, op = "eq", right = "true") => ({
    nodes: [
      { id: "when", type: "core.manual", kind: "trigger", label: "When I press run", config: {}, position: { x: 0, y: 0 } },
      { id: "runs", type: "core.read_agent_runs", kind: "action", label: "Today's runs", config: {}, position: { x: 0, y: 120 } },
      { id: "go", type: "core.branch", kind: "action", label: "Go?", config: { left, op, right }, position: { x: 0, y: 240 } },
      { id: "tell", type: "core.send_message", kind: "action", label: "Start", config: { text: "{{runs.output.started}} runs today" }, position: { x: -120, y: 360 } },
      { id: "held", type: "core.send_message", kind: "action", label: "Hold", config: { text: "Held at {{runs.output.localHour}}" }, position: { x: 120, y: 360 } },
    ],
    edges: [
      { id: "e1", source: "when", target: "runs" },
      { id: "e2", source: "runs", target: "go" },
      { id: "e3", source: "go", sourcePort: "true", target: "tell" },
      { id: "e4", source: "go", sourcePort: "false", target: "held" },
    ],
  });
  const nodeOf = (r: AutomationRunDto, id: string) => r.nodes.find((n) => n.nodeId === id);

  it("a branch on a read that says no takes the false path, and the next step does not run", async () => {
    // No count is below zero, whatever else the space is doing.
    const a = auto(await web.createAutomation({ name: "Work gate, capped", enabled: true, ...gateGraph("{{runs.output.childrenStarted}}", "lt", "0") }));
    expect(a.issues).toEqual([]);
    const done = await finished(run(await web.runAutomation(a.id)).id);
    expect(done.status).toBe("succeeded");
    expect(nodeOf(done, "go")).toMatchObject({ status: "succeeded", output: { result: false } });
    expect(nodeOf(done, "held")?.status).toBe("succeeded");
    expect(nodeOf(done, "tell")?.status ?? "skipped").toBe("skipped");
    auto(await web.updateAutomation(a.id, { enabled: false }));
  });

  it("a branch on a reference that has no value fails, and nothing after it runs", async () => {
    // A field the read step does not have is caught before any run.
    const typo = auto(await web.createAutomation({ name: "Work gate, typo", enabled: false, ...gateGraph("{{runs.output.startd}}") }));
    expect(typo.issues?.some((i) => i.code === "unknown_field" && i.nodeId === "go" && i.severity === "error")).toBe(true);
    expect((await refusal(web.runAutomation(typo.id))).status).toBe(400);
    // A value that is absent only at run time (no note typed with the run): the branch fails.
    const a = auto(await web.createAutomation({ name: "Work gate, no note", enabled: true, ...gateGraph("{{trigger.note}}") }));
    expect(a.issues?.filter((i) => i.severity === "error")).toEqual([]);
    const done = await finished(run(await web.runAutomation(a.id)).id);
    expect(done.status).not.toBe("succeeded");
    expect(nodeOf(done, "runs")?.status).toBe("succeeded");
    expect(nodeOf(done, "go")?.status).toBe("failed");
    for (const id of ["tell", "held"]) expect(nodeOf(done, id)?.status ?? "skipped", id).not.toBe("succeeded");
    auto(await web.updateAutomation(a.id, { enabled: false }));
  });

  it("duplicateAutomation and deleteAutomation", async () => {
    const list = z.array(automationSchema).parse(await web.listAutomations());
    const from = list.find((x) => x.name === "Morning headlines")!;
    const copy = auto(await web.duplicateAutomation(from.id));
    expect(copy.name).toBe("Morning headlines (copy)");
    expect(copy.enabled).toBe(false);
    expect(copy.source).toBeNull();
    expect(copy.nodes.map((n) => n.id)).toEqual(from.nodes.map((n) => n.id));
    await web.deleteAutomation(copy.id);
    const gone = await refusal(web.getAutomation(copy.id));
    expect(gone.status).toBe(404);
  });
});
