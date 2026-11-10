// The product end to end, through the composed process over real HTTP: setup, chat with SSE,
// permission approvals, /new with unsaved work, skills reaching a run, delegation, pages built
// and published, automations by hand and on schedule, the marketplace, the research plugin, and
// Slack. Harness and Slack are fakes; everything else is the real composition.
import { fakeScripts } from "@polvo/kernel/testing";
import { createFakeSlack, createSlackPluginForFake } from "@polvo/plugin-slack/testing";
import type { FakeSlack } from "@polvo/plugin-slack/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  Client,
  SKIP_MESSAGE,
  dbReachable,
  finished,
  gitRepo,
  removeDir,
  send,
  setupOwner,
  signIn,
  startStack,
  tempDir,
  threadOf,
  throwawayDb,
  until,
} from "./support/stack.js";
import type { Stack } from "./support/stack.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const SITE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Hello</title></head><body><h1>Hello from the e2e page</h1></body></html>`;

describe.skipIf(!reachable)("the composed product", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let slack: FakeSlack;
  let slackApp: ReturnType<FakeSlack["addApp"]>;
  const clock = { offsetMs: 0 };
  let c: Client;
  let pixelId: string;

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    slack = await createFakeSlack();
    slackApp = slack.addApp();
    stack = await startStack({ dbUrl: db.url, dataDir, slackPlugin: createSlackPluginForFake(slack), clock });
    c = new Client(stack.urls.api);
  });
  afterAll(async () => {
    await stack?.stop();
    await slack?.close();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  const createAgent = async (name: string, over: Record<string, unknown> = {}) => {
    const res = await c.post<{ id: string }>("/api/agents", { name, harness: "claude", ...over });
    expect(res.status, res.text).toBe(201);
    return res.json.id;
  };

  it("fresh install: setup creates the owner, a space and a starter; sign in; chat streams to the end", async () => {
    const status = await c.get<{ needed: boolean; tokenRequired: boolean; harnesses: unknown[]; starters: { id: string }[] }>("/api/setup");
    expect(status.json).toMatchObject({ needed: true, tokenRequired: false });
    expect(status.json.starters.map((s) => s.id)).toContain("core/pixel");

    const s = await setupOwner(c, "core/pixel");
    expect(s.agentId).toBeTruthy();
    pixelId = s.agentId!;
    expect((await c.get<{ needed: boolean }>("/api/setup")).json.needed).toBe(false);

    // Sign out, then in again.
    expect((await c.post("/api/auth/sign-out")).status).toBe(204);
    expect((await c.get("/api/threads")).status).toBe(401);
    await signIn(c);

    const thread = await threadOf(c, pixelId);
    stack.fake.script(fakeScripts.reply("Hello, I am Pixel."));
    const { runId } = await send(c, thread, "Hi Pixel");
    const { frames } = await c.stream(runId);
    expect(frames[0]).toMatchObject({ event: "run.status", data: { status: "queued" } });
    expect(frames.at(-1)).toMatchObject({ event: "run.status", data: { status: "succeeded" } });
    // Ids are the run's own seq, rising; internal notices (router_skipped) are not sent, so gaps are fine.
    const ids = frames.map((f) => Number(f.id));
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(new Set(ids).size).toBe(ids.length);
    expect(frames.filter((f) => f.event === "text.delta").map((f) => f.data.text).join("")).toBe("Hello, I am Pixel.");

    const page = await c.get<{ items: { kind: string }[]; events: { type: string; text?: string }[] }>(`/api/threads/${thread}/messages`);
    expect(page.status).toBe(200);
    expect(page.json.events.filter((e) => e.type === "text.delta").map((e) => e.text).join("")).toBe("Hello, I am Pixel.");
    const listed = (await c.get<{ items: { id: string; lastMessage: unknown }[] }>("/api/threads")).json.items.find((t) => t.id === thread);
    expect(listed?.lastMessage).not.toBeNull();
  });

  it("a run that asks permission waits for the owner, then completes", async () => {
    const agentId = await createAgent("Asker");
    const thread = await threadOf(c, agentId);
    stack.fake.script([
      { callTool: { name: "permission", input: { tool_name: "Bash", input: { command: "make deploy-check" }, tool_use_id: "tu_1" } } },
      ...fakeScripts.reply("Ran it."),
    ]);
    const { runId } = await send(c, thread, "Run the deploy check");
    const approval = await until(async () => {
      const list = await c.get<{ items: { id: string; runId: string | null; status: string; summary: string }[] }>("/api/approvals?status=pending");
      return list.json.items.find((a) => a.runId === runId);
    }, "the permission approval");
    expect(approval.summary).toContain("make deploy-check");
    const decided = await c.post(`/api/approvals/${approval.id}/decision`, { decision: "approve" });
    expect(decided.status, decided.text).toBe(200);
    expect((await finished(c, runId)).status).toBe("succeeded");
    const answer = stack.fake.toolResults.find((r) => r.name === "permission");
    expect(JSON.stringify(answer)).toContain('"behavior":"allow"');
  });

  it("/new with unsaved work asks, commits on the answer and opens a new segment", async () => {
    const repo = gitRepo(dataDir);
    const ws = await c.post<{ id: string; status: string }>("/api/workspaces", { name: "Repo", source: { kind: "path", path: repo } });
    expect(ws.status, ws.text).toBe(201);
    await until(async () => (await c.get<{ items: { id: string; status: string }[] }>("/api/workspaces")).json.items.find((w) => w.id === ws.json.id && w.status === "ready"), "workspace ready");
    const agentId = await createAgent("Coder", { defaultWorkspaceId: ws.json.id });
    const thread = await threadOf(c, agentId);
    stack.fake.script([{ writeFile: { path: "notes.md", content: "new work\n" } }, ...fakeScripts.reply("Wrote notes")]);
    const { runId, sessionId } = await send(c, thread, "Write notes");
    await finished(c, runId);

    const ask = await c.post<{ error: { details: { reason: string; files: number } } }>(`/api/threads/${thread}/reset`, { mode: "new" });
    expect(ask.status).toBe(409);
    expect(ask.json.error.details).toMatchObject({ reason: "unsaved_work", files: 1 });
    const done = await c.post<{ segment: { index: number } }>(`/api/threads/${thread}/reset`, { mode: "new", decision: "commit", commitMessage: "Save notes" });
    expect(done.status, done.text).toBe(200);
    expect(done.json.segment.index).toBe(1);
    const before = await c.get<{ session: { changes: string } }>(`/api/sessions/${sessionId}`);
    expect(before.json.session.changes).toBe("committed");
  });

  it("a skill made in the app and attached to a new agent reaches the run", async () => {
    const skill = await c.post<{ id: string }>("/api/skills", {
      name: "house-rules",
      description: "Use this when answering the owner.",
      body: "# House rules\n\nAlways sign with SENTINEL-4242.",
    });
    expect(skill.status, skill.text).toBe(201);
    const agentId = await createAgent("Ruled", { skills: [skill.json.id] });
    const thread = await threadOf(c, agentId);
    const { runId } = await send(c, thread, "Hello");
    await finished(c, runId);
    const launch = stack.fake.runs.at(-1)!;
    expect(JSON.stringify(launch.skills)).toContain("SENTINEL-4242");
    expect(JSON.stringify(launch.skills)).toContain("house-rules");
  });

  it("delegates to another agent over a line", async () => {
    const lead = await createAgent("Lead");
    const helper = await createAgent("Helper", { job: "Answers questions for the lead." });
    expect((await c.post("/api/team/edges", { fromAgentId: lead, toAgentId: helper })).status).toBe(201);
    const thread = await threadOf(c, lead);
    stack.fake.script(fakeScripts.delegation(helper, "Find the answer", "Lead is done."));
    stack.fake.script(fakeScripts.reply("The helper found 42."));
    const { runId } = await send(c, thread, "Ask the helper");
    expect((await finished(c, runId)).status).toBe("succeeded");
    const { frames } = await c.stream(runId);
    const started = frames.find((f) => f.event === "delegation.started");
    const ended = frames.find((f) => f.event === "delegation.finished");
    expect(started?.data).toMatchObject({ toAgentId: helper });
    expect(ended?.data).toMatchObject({ state: "succeeded" });
    expect(String(ended?.data.summary)).toContain("42");
  });

  it("builds and publishes a page with approval; the pages listener serves it to the owner only", async () => {
    const thread = await threadOf(c, pixelId);
    stack.fake.script([
      { writeFile: { path: ".polvo/out/site/index.html", content: SITE } },
      { callTool: { name: "page_deploy", input: { name: "hello", title: "Hello" } } },
      { callTool: { name: "page_publish", input: { name: "hello" } } },
      ...fakeScripts.reply("It is live."),
    ]);
    const { runId } = await send(c, thread, "Build and publish a hello page");
    const approval = await until(async () => {
      const list = await c.get<{ items: { id: string; runId: string | null; action: string }[] }>("/api/approvals?status=pending");
      return list.json.items.find((a) => a.runId === runId);
    }, "the publish approval");
    expect((await c.post(`/api/approvals/${approval.id}/decision`, { decision: "approve" })).status).toBe(200);
    expect((await finished(c, runId)).status).toBe("succeeded");

    const pages = await c.get<{ pages: { name: string; status: string; liveUrl: string | null }[] }>("/api/pages");
    const page = pages.json.pages.find((p) => p.name === "hello");
    expect(page?.status).toBe("live");
    expect(page?.liveUrl).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${stack.pagesPort}/`));

    // Without the session cookie: refused.
    const anon = await fetch(page!.liveUrl!, { redirect: "manual" });
    expect(anon.status).toBe(401);
    // With it: a redirect to a signed link, then the page.
    const entry = await fetch(page!.liveUrl!, { redirect: "manual", headers: { cookie: c.cookie } });
    expect(entry.status).toBe(302);
    const html = await fetch(new URL(entry.headers.get("location")!, page!.liveUrl!), { redirect: "manual" });
    expect(html.status).toBe(200);
    expect(await html.text()).toContain("Hello from the e2e page");
  });

  it("an automation: press run → ask an agent → send me the answer, lands in the routine's thread", async () => {
    const agentId = await createAgent("Answerer");
    stack.fake.script(fakeScripts.reply("The answer is blue."));
    const created = await c.post<{ id: string }>("/api/automations", {
      name: "Ask and tell",
      enabled: true,
      nodes: [
        { id: "start", type: "core.manual", kind: "trigger", label: "When I press run", config: {}, position: { x: 0, y: 0 } },
        { id: "ask", type: "core.prompt_agent", kind: "action", label: "Ask", config: { agentId, prompt: "What colour is the sky?" }, position: { x: 200, y: 0 } },
        { id: "tell", type: "core.send_message", kind: "action", label: "Tell me", config: { text: "{{ask.output.text}}" }, position: { x: 400, y: 0 } },
      ],
      edges: [
        { id: "e1", source: "start", target: "ask" },
        { id: "e2", source: "ask", target: "tell" },
      ],
    });
    expect(created.status, created.text).toBe(201);
    const run = await c.post<{ id: string }>(`/api/automations/${created.json.id}/run`, {});
    expect(run.status, run.text).toBe(201);
    const done = await until(async () => {
      const r = await c.get<{ status: string }>(`/api/automation-runs/${run.json.id}`);
      return ["succeeded", "failed", "partial", "cancelled"].includes(r.json.status) ? r.json : null;
    }, "the automation run", 30_000);
    expect(done.status).toBe("succeeded");

    const routine = await until(async () => {
      const list = await c.get<{ items: { id: string; kind: string; automationId: string | null }[] }>("/api/threads");
      return list.json.items.find((t) => t.automationId === created.json.id);
    }, "the routine thread");
    const page = await c.get<{ items: { kind: string; message?: { text: string } }[] }>(`/api/threads/${routine.id}/messages`);
    expect(page.json.items.some((i) => i.message?.text.includes("The answer is blue."))).toBe(true);
  });

  it("a schedule fires when the (fake) clock reaches its slot", async () => {
    const created = await c.post<{ id: string }>("/api/automations", {
      name: "Hourly note",
      enabled: true,
      nodes: [
        { id: "every", type: "core.schedule", kind: "trigger", label: "Every hour", config: { at: "every 1h" }, position: { x: 0, y: 0 } },
        { id: "tell", type: "core.send_message", kind: "action", label: "Note", config: { text: "Tick at {{trigger.scheduledFor}}" }, position: { x: 200, y: 0 } },
      ],
      edges: [{ id: "e1", source: "every", target: "tell" }],
    });
    expect(created.status, created.text).toBe(201);
    const id = created.json.id;
    // Nothing yet; then jump to one minute past the next full hour.
    expect((await c.get<{ items: unknown[] }>(`/api/automations/${id}/runs`)).json.items).toHaveLength(0);
    const now = Date.now();
    const nextHour = Math.ceil((now + 1) / 3_600_000) * 3_600_000;
    clock.offsetMs = nextHour + 60_000 - now;
    await stack.composed.automations.tick();
    const runs = await until(async () => {
      const r = await c.get<{ items: { trigger: string; status: string }[] }>(`/api/automations/${id}/runs`);
      return r.json.items.find((x) => x.status === "succeeded") ? r.json.items : null;
    }, "the scheduled run");
    expect(runs[0]!.trigger).toBe("schedule");
    clock.offsetMs = 0;
    expect((await c.patch(`/api/automations/${id}`, { enabled: false })).status).toBe(200);
  });

  it("installs a marketplace set: the routine with its agent and skills, switched off", async () => {
    const res = await c.post<{ added: { kind: string; name: string }[] }>(`/api/market/${encodeURIComponent("core/morning-summary")}/install`);
    expect(res.status, res.text).toBe(201);
    const kinds = res.json.added.map((a) => a.kind);
    expect(kinds).toEqual(expect.arrayContaining(["automation", "agent", "skill"]));
    const autos = await c.get<{ items: { name: string; enabled: boolean; isBundled?: boolean }[] }>("/api/automations");
    const installed = autos.json.items.filter((a) => /morning/i.test(a.name));
    expect(installed.length).toBe(1);
    expect(installed[0]!.enabled).toBe(false);
    const agents = await c.get<{ items: { name: string }[] }>("/api/agents");
    expect(agents.json.items.map((a) => a.name)).toContain("Juno");
  });

  it("switching the research plugin on installs its editor and its routine, switched off", async () => {
    const on = await c.patch("/api/plugins/research", { enabled: true });
    expect(on.status, on.text).toBe(200);
    const routine = await until(async () => {
      const autos = await c.get<{ items: { name: string; enabled: boolean; runnable?: boolean }[] }>("/api/automations");
      return autos.json.items.find((a) => /research|digest/i.test(a.name));
    }, "the research routine");
    expect(routine.enabled).toBe(false);
    const agents = await c.get<{ items: { name: string }[] }>("/api/agents");
    expect(agents.json.items.map((a) => a.name)).toContain("Iris");
    // The editor was resolved to a real agent id: the routine has no unknown-agent issue.
    const full = await c.get<{ items: { name: string; issues?: { code: string; message: string }[] }[] }>("/api/automations");
    const issues = full.json.items.find((a) => a.name === routine.name)?.issues ?? [];
    expect(issues.filter((i) => /agent/i.test(i.message) && i.code === "invalid_config")).toEqual([]);
  });

  it("a Slack message from the owner reaches an agent and the reply is posted back", async () => {
    const patch = await c.patch("/api/plugins/slack", {
      enabled: true,
      config: { ownerUserId: "U0OWNER" },
      secrets: { botToken: slackApp.botToken, appToken: slackApp.appToken },
    });
    expect(patch.status, patch.text).toBe(200);
    await slack.waitFor(() => slack.connections(slackApp.id) === 1);
    stack.fake.script(fakeScripts.reply("Hi from polvo via Slack."));
    await slack.message(slackApp.id, { user: "U0OWNER", text: "hello from slack" });
    await slack.waitFor(() => slack.posts.some((p) => JSON.stringify(p).includes("Hi from polvo via Slack.")));
    // A stranger is ignored.
    const before = slack.posts.length;
    await slack.message(slackApp.id, { user: "U0STRANGER", text: "let me in" });
    await new Promise((r) => setTimeout(r, 500));
    expect(slack.posts.length).toBe(before);
  });
});
