// The product end to end, through the composed process over real HTTP: a few smoke paths only.
// Setup and sign-in, a chat that streams to the end, a permission approval, one automation run,
// and a plugin switched on (Slack) carrying a message both ways. Harness and Slack are fakes;
// everything else is the real composition.
//
// The detailed cases live one level down, in the contract suites (test/contract), which boot the
// same composed server: /new with unsaved work, delegation (chat.test.ts), skills reaching a run
// (skills.test.ts), pages built, published and served to the owner only (pages.test.ts),
// schedules on a fake clock (automations.test.ts), a marketplace set (market.test.ts) and the
// research plugin's routine and editor (plugins.test.ts).
import { fakeScripts } from "@polvo/kernel/testing";
import { createFakeSlack, createSlackPluginForFake } from "@polvo/plugin-slack/testing";
import type { FakeSlack } from "@polvo/plugin-slack/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  Client,
  SKIP_MESSAGE,
  dbReachable,
  finished,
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

describe.skipIf(!reachable)("the composed product", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let slack: FakeSlack;
  let slackApp: ReturnType<FakeSlack["addApp"]>;
  let c: Client;
  let pixelId: string;

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    slack = await createFakeSlack();
    slackApp = slack.addApp();
    stack = await startStack({ dbUrl: db.url, dataDir, slackPlugin: createSlackPluginForFake(slack) });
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
