// Contract: chat, as the web app's own client (`apps/web/src/api/threads.ts`, `chat.ts`, `sse.ts`)
// drives it against the composed server (real Postgres, the kernel's fake harness, random ports).
// One test per client function or journey; every answer is parsed with the shared schema the
// screens rely on, and run events with the kernel's own schema.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { getSpace, listRunEvents, recordNativeCompaction, startSegment } from "@polvo/db";
import { runEventSchema } from "@polvo/kernel";
import { fakeScripts } from "@polvo/kernel/testing";
import type { FakeStep } from "@polvo/kernel/testing";
import {
  INTERNAL_NOTICE_CODES,
  NOTICE_CODES,
  agentSchema,
  approvalSchema,
  attachmentSchema,
  commitResult,
  messageCreateResult,
  messageSchema,
  runSchema,
  sessionDiffSchema,
  sessionSchema,
  threadSchema,
} from "@polvo/shared";
import type { RunEvent, ThreadTranscript } from "@polvo/shared";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  Client,
  SKIP_MESSAGE,
  dbReachable,
  frames,
  gitRepo,
  removeDir,
  startStack,
  tempDir,
  throwawayDb,
  until,
} from "../e2e/support/stack.js";
import type { Stack } from "../e2e/support/stack.js";
import { follow, loadWebClient, pngFile } from "./support/web.js";
import type { Browser, WebClient, WebState } from "./support/web.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const TERMINAL = new Set(["succeeded", "failed", "cancelled", "capped", "timed_out"]);

/** A transcript page, parsed part by part with the shared schemas (the type has no zod schema). */
function parsePage(p: ThreadTranscript): ThreadTranscript {
  threadSchema.parse(p.thread);
  for (const it of p.items) if (it.kind === "message") messageSchema.parse(it.message);
  z.array(runSchema).parse(p.runs);
  z.array(approvalSchema).parse(p.approvals);
  if (p.activeRun) runSchema.parse(p.activeRun);
  if (p.session) sessionSchema.parse(p.session);
  for (const e of p.events) runEventSchema.parse(e);
  expect(p.prevCursor === null || typeof p.prevCursor === "string").toBe(true);
  return p;
}

const textOf = (events: RunEvent[]) =>
  events
    .filter((e): e is Extract<RunEvent, { type: "text.delta" }> => e.type === "text.delta")
    .map((e) => e.text)
    .join("");

describe.skipIf(!reachable)("contract: chat", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let web: WebClient;
  let state: WebState;
  let browser: Browser;
  let restore: () => void;
  /** Raw HTTP for other steps' domains (agents, workspaces, team), same cookie and space. */
  let raw: Client;
  let spaceId: string;

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    stack = await startStack({ dbUrl: db.url, dataDir });
    ({ web, state, browser, restore } = await loadWebClient(stack.urls.api));
    spaceId = (await web.runSetup({ name: "Ana", email: "ana@test.invalid", password: "correct horse battery", spaceName: "Home" })).spaceId;
    state.setActiveSpaceId(spaceId);
    raw = new Client(stack.urls.api);
    raw.cookie = browser.cookieHeader;
    raw.space = spaceId;
  });
  afterAll(async () => {
    restore?.();
    await stack?.stop();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  /** A new agent; its thread exists from the moment it is created. */
  async function agentWithThread(name: string, over: Record<string, unknown> = {}): Promise<{ agentId: string; threadId: string }> {
    const res = await raw.post<{ id: string }>("/api/agents", { name, harness: "claude", ...over });
    expect(res.status, res.text).toBe(201);
    const thread = (await web.listThreads()).find((t) => t.agentId === res.json.id);
    expect(thread, "a new agent gets a thread when it is created").toBeDefined();
    return { agentId: res.json.id, threadId: thread!.id };
  }

  async function settled(runId: string) {
    return until(async () => {
      const run = (await raw.get<{ status: string }>(`/api/runs/${runId}`)).json;
      return TERMINAL.has(run.status) ? run : null;
    }, `run ${runId} to end`);
  }

  /** Say something and follow the run to its end with `subscribeRun`, as the thread screen does. */
  async function say(threadId: string, text: string, script?: Parameters<Stack["fake"]["script"]>[0]) {
    if (script) stack.fake.script(script);
    const sent = messageCreateResult.parse(await web.sendThreadMessage(threadId, text));
    expect(sent.run).not.toBeNull();
    const streamed = await follow(web, sent.run!.id);
    expect(streamed.reason).toBe("terminal");
    // The stream's last event comes a moment before the run lets go of the session.
    await until(async () => (await web.getThread(threadId)).state !== "working", "the thread to settle");
    return { sent, ...streamed };
  }

  /** Starts a run that waits for a permission answer; resolves once the approval exists. */
  async function askingRun(threadId: string, command = "make deploy-check") {
    stack.fake.script([
      { callTool: { name: "permission", input: { tool_name: "Bash", input: { command }, tool_use_id: "tu_1" } } },
      ...fakeScripts.reply("Ran it."),
    ]);
    const sent = await web.sendThreadMessage(threadId, `Run ${command}`);
    const runId = sent.run!.id;
    const approval = await until(
      async () => (await web.listApprovals("pending")).find((a) => a.runId === runId),
      "the permission approval",
    );
    return { runId, approval: approvalSchema.parse(approval) };
  }

  it("listThreads, getThread: the chat list from real data, newest first", async () => {
    const { threadId } = await agentWithThread("Pixel");
    const list = z.array(threadSchema).parse(await web.listThreads());
    expect(list[0]!.id).toBe(threadId);
    const t = threadSchema.parse(await web.getThread(threadId));
    expect(t).toMatchObject({ kind: "agent", title: "Pixel", lastMessage: null, unreadCount: 0, state: "idle" });
    // The thread is opened with the agent, so its first conversation already has a session.
    expect(t.segment).toMatchObject({ index: 0, harness: null, model: null });
  });

  it("listThreads: an agent's other chats come by the owner's last message, five at most (N-10)", async () => {
    const { agentId, threadId: main } = await agentWithThread("Ranker");
    const make = async (title: string) => {
      const res = await raw.post<{ id: string }>(`/api/agents/${agentId}/threads`, { title });
      expect(res.status, res.text).toBe(201);
      return res.json.id;
    };
    const ids: Record<string, string> = {};
    for (const t of ["one", "two", "three", "four", "five", "six"]) ids[t] = await make(t);
    // The owner writes in one, then two. The rest never hear from the owner.
    await say(ids.one!, "First", fakeScripts.reply("ok"));
    await say(ids.two!, "Second", fakeScripts.reply("ok"));
    // A chat made after those: newest by activity, but the owner never wrote in it.
    await make("late");
    const list = z.array(threadSchema).parse(await web.listThreads());
    const mine = list.filter((t) => t.agentId === agentId);
    expect(mine.map((t) => t.id)).toContain(main);
    const titles = mine.filter((t) => t.id !== main).map((t) => t.title);
    // Two, one (owner's last message), then never-written-in chats by creation, newest first. Of
    // those the older ones (four, three) are left out: five chats at most.
    expect(titles).toEqual(["two", "one", "late", "six", "five"]);
    expect(mine.find((t) => t.id === main)).toMatchObject({ otherChats: 7 });
  });

  it("sendThreadMessage + subscribeRun: streams text, tools and usage; the pick line, never router_skipped", async () => {
    const { threadId } = await agentWithThread("Streamer");
    const { sent, events } = await say(threadId, "Hello there", [
      { callTool: { name: "permission", input: { tool_name: "Bash", input: { command: "x".repeat(10_000) }, tool_use_id: "guarded" } } },
      { emit: { kind: "usage", mode: "delta", inputTokens: 20, outputTokens: 2 } },
      ...fakeScripts.harnessTool("Read", "Reading the brief", "").slice(0, 2),
      ...fakeScripts.reply("Hello, I am here."),
    ]);
    expect(sent.message).toMatchObject({ author: "owner", status: "sent", text: "Hello there" });
    for (const e of events) runEventSchema.parse(e);
    expect(events[0]).toMatchObject({ type: "run.status", status: "queued" });
    expect(events.at(-1)).toMatchObject({ type: "run.status", status: "succeeded" });
    expect(textOf(events)).toBe("Hello, I am here.");
    expect(events.find((e) => e.type === "tool.started")).toMatchObject({ summary: "Reading the brief" });
    expect(events.some((e) => e.type === "tool.finished")).toBe(true);
    expect(events.find((e) => e.type === "usage")).toMatchObject({ estimated: expect.any(Boolean) });
    expect(events.find((e) => e.type === "router.picked")).toMatchObject({ harness: "claude" });
    // No router key here: the engine writes router_skipped, the screen never sees it.
    expect(events.filter((e) => e.type === "notice" && INTERNAL_NOTICE_CODES.includes(e.code))).toEqual([]);
    const row = (await getSpace(spaceId))!;
    const stored = await listRunEvents({ id: row.id, schemaName: row.schemaName }, sent.run!.id);
    expect(stored).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "notice", data: expect.objectContaining({ code: "guard_refused", toolCallId: "guarded" }) }),
      expect.objectContaining({ type: "usage.request" }),
    ]));
    const page = parsePage(await web.getThreadTranscript(threadId));
    expect(page.events).toEqual(events);
    expect(events.some((e) => e.type === "usage.request")).toBe(false);
    // Every notice the server can send is one the web app knows.
    for (const e of events) if (e.type === "notice") expect(NOTICE_CODES).toContain(e.code);
    // The run's cost is `costUsd`.
    const run = runSchema.parse((await raw.get(`/api/runs/${sent.run!.id}`)).json);
    expect(run.costUsd).toBeGreaterThan(0);
  });

  it("getThreadTranscript: what streamed is what replays; the list shows the last line and unread", async () => {
    const { threadId } = await agentWithThread("Replayer");
    const { events } = await say(threadId, "Tell me", fakeScripts.reply("Told you."));
    const page = parsePage(await web.getThreadTranscript(threadId));
    expect(page.events.filter((e) => e.runId === events[0]!.runId)).toEqual(events);
    expect(page.items.map((i) => i.kind)).toEqual(["message"]);
    expect(page.session).toMatchObject({ harness: "claude", status: "idle" });
    expect(page.activeRun).toBeNull();
    expect(page.events.some((e) => e.type === "notice" && e.code === "router_skipped")).toBe(false);
    const listed = threadSchema.parse((await web.listThreads()).find((t) => t.id === threadId));
    expect(listed.lastMessage).toMatchObject({ text: expect.stringContaining("Told you"), from: "agent" });
    expect(listed.unreadCount).toBeGreaterThan(0);
  });

  it("markThreadRead: opening the thread reads it", async () => {
    const { threadId } = await agentWithThread("Reader");
    await say(threadId, "Hi", fakeScripts.reply("Hi back."));
    await until(async () => (await web.getThread(threadId)).unreadCount > 0, "the answer to count as unread");
    expect(threadSchema.parse(await web.markThreadRead(threadId)).unreadCount).toBe(0);
  });

  it("subscribeRun: resumes after a dropped connection with the cursor, says reconnecting, shows nothing twice", async () => {
    const { threadId } = await agentWithThread("Dropper");
    stack.fake.script(fakeScripts.slow(1200, 40, "finished slowly"));
    const sent = await web.sendThreadMessage(threadId, "Take your time");
    let dropped = false;
    const streamed = await follow(web, sent.run!.id, {
      onEvent: () => {
        if (!dropped) {
          dropped = true;
          // The network goes away mid-run.
          setTimeout(() => browser.dropStreams(), 0);
        }
      },
    });
    expect(streamed.reason).toBe("terminal");
    expect(streamed.connection).toEqual(expect.arrayContaining(["reconnecting", "live"]));
    const seqs = streamed.events.map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    const replayed = (await web.getThreadTranscript(threadId)).events.filter((e) => e.runId === sent.run!.id);
    expect(streamed.events).toEqual(replayed);
  });

  it("the stream resumes from Last-Event-ID too (what a browser's own retry sends)", async () => {
    const { threadId } = await agentWithThread("Resumer");
    const { sent, events } = await say(threadId, "Once", fakeScripts.reply("Once more."));
    const res = await fetch(`${stack.urls.api}/api/runs/${sent.run!.id}/events?space=${spaceId}`, {
      headers: { cookie: browser.cookieHeader, accept: "text/event-stream", "last-event-id": "3" },
    });
    const got = frames(await res.text());
    expect(got[0]!.id).toBe(events.find((e) => e.seq > 3)!.seq);
    expect(got.map((f) => f.id)).toEqual(events.filter((e) => e.seq > 3).map((e) => e.seq));
  });

  it("subscribeRun with after: only what comes later (a reload that already drew part of a run)", async () => {
    const { threadId } = await agentWithThread("Later");
    const { sent, events } = await say(threadId, "Go", fakeScripts.reply("Gone."));
    const tail = await follow(web, sent.run!.id, { after: 3 });
    expect(tail.events).toEqual(events.filter((e) => e.seq > 3));
  });

  it("reload mid-run: the newest page carries the run in flight, its approval and the live state", async () => {
    const { threadId } = await agentWithThread("Asker");
    const { runId, approval } = await askingRun(threadId);
    expect(approval).toMatchObject({ kind: "tool", status: "pending", threadId });
    expect(approval.summary).toContain("make deploy-check");
    const page = parsePage(await web.getThreadTranscript(threadId));
    expect(page.activeRun?.id).toBe(runId);
    expect(page.thread.state).toBe("waiting_approval");
    expect(page.session?.status).toBe("awaiting_approval");
    expect((await web.listThreads()).find((t) => t.id === threadId)?.state).toBe("waiting_approval");
    expect(approvalSchema.parse(await web.getApproval(approval.id)).status).toBe("pending");

    // A reloaded screen follows from the start; the owner answers; the stream runs to the end.
    const streaming = follow(web, runId);
    const decided = approvalSchema.parse(await web.decideApproval(approval.id, "approve", { scope: "agent" }));
    expect(decided.status).toBe("approved");
    const { events } = await streaming;
    expect(events.find((e) => e.type === "approval.requested")).toMatchObject({ approvalId: approval.id });
    expect(events.find((e) => e.type === "approval.resolved")).toMatchObject({ approvalId: approval.id, status: "approved", via: "app" });
    expect(events.at(-1)).toMatchObject({ type: "run.status", status: "succeeded" });

    // Answering twice: 409 with the stored answer, which the card shows instead of an error.
    const again = await web.decideApproval(approval.id, "deny").catch((e: unknown) => e);
    expect(again).toMatchObject({ status: 409 });
    expect(web.approvalAnsweredOf(again)).toBe("approved");

    // "Always allow" was stored: the same command no longer asks.
    stack.fake.script([
      { callTool: { name: "permission", input: { tool_name: "Bash", input: { command: "make deploy-check" }, tool_use_id: "tu_2" } } },
      ...fakeScripts.reply("Ran it again."),
    ]);
    const second = await web.sendThreadMessage(threadId, "Again please");
    const run2 = await settled(second.run!.id);
    expect(run2.status).toBe("succeeded");
    expect((await web.listApprovals("pending")).filter((a) => a.runId === second.run!.id)).toEqual([]);
  });

  it("deny: the agent is told no and carries on", async () => {
    const { threadId } = await agentWithThread("Denied");
    const { runId, approval } = await askingRun(threadId, "rm -rf build");
    expect((await web.decideApproval(approval.id, "deny")).status).toBe("denied");
    expect((await settled(runId)).status).toBe("succeeded");
    const answer = stack.fake.toolResults.filter((r) => r.name === "permission").at(-1);
    expect(JSON.stringify(answer)).toContain('"behavior":"deny"');
    expect(z.array(approvalSchema).parse(await web.listApprovals("denied")).some((a) => a.id === approval.id)).toBe(true);
  });

  it("queueing: a message sent while a run is busy waits its turn, can be removed, then runs", async () => {
    const { threadId } = await agentWithThread("Queuer");
    const { runId, approval } = await askingRun(threadId);
    const queued = messageCreateResult.parse(await web.sendThreadMessage(threadId, "And then this"));
    expect(queued).toMatchObject({ run: null, message: { status: "queued", runId: null } });
    const removed = messageCreateResult.parse(await web.sendThreadMessage(threadId, "Never mind this"));
    await web.removeQueuedMessage(threadId, removed.message.id);
    const page = parsePage(await web.getThreadTranscript(threadId));
    const texts = page.items.flatMap((i) => (i.kind === "message" ? [i.message.text] : []));
    expect(texts).toContain("And then this");
    expect(texts).not.toContain("Never mind this");

    stack.fake.script(fakeScripts.reply("Did the queued one."));
    await web.decideApproval(approval.id, "approve");
    await settled(runId);
    const started = await until(async () => {
      const p = await web.getThreadTranscript(threadId);
      const m = p.items.find((i) => i.kind === "message" && i.message.id === queued.message.id);
      return m?.kind === "message" && m.message.status === "sent" && m.message.runId ? m.message.runId : null;
    }, "the queued message to start");
    expect((await settled(started)).status).toBe("succeeded");
    // A message that was sent cannot be taken back.
    const late = await web.removeQueuedMessage(threadId, queued.message.id).catch((e: unknown) => e);
    expect(late).toMatchObject({ status: 409 });
  });

  it("cancelRun (/stop): the run ends cancelled, by the owner", async () => {
    const { threadId } = await agentWithThread("Stopper");
    stack.fake.script(fakeScripts.hang());
    const launched = stack.fake.calls.length;
    const sent = await web.sendThreadMessage(threadId, "Do something long");
    // Stop once the program is really running (stopped earlier, the script would stay queued).
    await until(() => stack.fake.calls.length > launched, "the program to start");
    expect((await web.getThread(threadId)).state).toBe("working");
    runSchema.parse(await web.cancelRun(sent.run!.id));
    const run = await settled(sent.run!.id);
    expect(run.status).toBe("cancelled");
    expect((await web.getThread(threadId)).state).toBe("idle");
  });

  it("a failed run says what happened in plain words, and the list shows the error state", async () => {
    const { threadId } = await agentWithThread("Failer");
    const { events } = await say(threadId, "Try it", fakeScripts.failedResult("the model refused"));
    const end = events.at(-1)!;
    expect(end).toMatchObject({ type: "run.status", status: "failed" });
    const run = runSchema.parse((await raw.get(`/api/runs/${end.runId}`)).json);
    expect(run.error).toBeTruthy();
    expect(run.error).not.toMatch(/at .*\.(js|ts):\d+/);
    await until(async () => (await web.getThread(threadId)).state === "error", "the thread to show the error");
  });

  it("context compacted by the program: the run records it, the segment stays", async () => {
    const { threadId } = await agentWithThread("Compactor");
    await say(threadId, "First", fakeScripts.reply("ok"));
    const before = (await web.getThread(threadId)).segment.index;
    const { events } = await say(threadId, "A lot more", fakeScripts.compaction());
    expect(events.find((e) => e.type === "context.compacted")).toMatchObject({ trigger: "auto" });
    expect((await web.getThread(threadId)).segment.index).toBe(before);
  });

  it("getThreadTranscript paging: newest page first, then earlier pages until prevCursor is null", async () => {
    const { threadId } = await agentWithThread("Pager");
    for (const n of [1, 2, 3, 4, 5]) await say(threadId, `message ${n}`, fakeScripts.reply(`reply ${n}`));
    const seen: string[] = [];
    let page = parsePage(await web.getThreadTranscript(threadId, { limit: 2 }));
    let pages = 1;
    for (;;) {
      seen.unshift(...page.items.flatMap((i) => (i.kind === "message" ? [i.message.text] : [])));
      if (page.prevCursor === null) break;
      page = parsePage(await web.getThreadTranscript(threadId, { before: page.prevCursor, limit: 2 }));
      pages += 1;
      // Earlier pages carry no live state.
      expect(page.activeRun).toBeNull();
      expect(page.session).toBeNull();
    }
    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(["message 1", "message 2", "message 3", "message 4", "message 5"]);
  });

  it("uploadAttachment: a picture is stored, goes with a message, and is served for an <img> with ?space=", async () => {
    const { threadId } = await agentWithThread("Looker");
    const att = attachmentSchema.parse(await web.uploadAttachment(threadId, pngFile()));
    expect(att).toMatchObject({ mediaType: "image/png", width: 1, height: 1 });
    expect(att.url).toContain(`?space=${spaceId}`);
    stack.fake.script(fakeScripts.reply("A dot."));
    const sent = messageCreateResult.parse(await web.sendThreadMessage(threadId, "What is this?", [att.id]));
    expect(sent.message.attachments).toEqual([expect.objectContaining({ id: att.id, mediaType: "image/png" })]);
    await settled(sent.run!.id);
    // An <img> sends the cookie and no headers.
    const img = await fetch(`${stack.urls.api}${att.url}`, { headers: { cookie: browser.cookieHeader } });
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/png");
    const anon = await browser.rawFetch(`${stack.urls.api}${att.url}`);
    expect(anon.status).toBe(401);
    // Not a picture: refused in the client before anything is sent.
    await expect(web.uploadAttachment(threadId, new File(["x"], "a.txt", { type: "text/plain" }))).rejects.toMatchObject({ status: 400 });
  });

  it("changes in a workspace: getSessionDiff, commitSession, discardSession with its second question", async () => {
    const repo = gitRepo(dataDir);
    const ws = await raw.post<{ id: string }>("/api/workspaces", { name: "Shop site", source: { kind: "path", path: repo } });
    expect(ws.status, ws.text).toBe(201);
    await until(async () => (await raw.get<{ items: { id: string; status: string }[] }>("/api/workspaces")).json.items.find((w) => w.id === ws.json.id && w.status === "ready"), "workspace ready");
    const { threadId } = await agentWithThread("Coder", { defaultWorkspaceId: ws.json.id });

    await say(threadId, "Write a", [{ writeFile: { path: "a.md", content: "a\n" } }, ...fakeScripts.reply("Wrote a")]);
    let page = await web.getThreadTranscript(threadId);
    const session = page.session!;
    expect(session).toMatchObject({ changes: "uncommitted", workspaceId: ws.json.id, canOpenPr: false });
    expect(page.thread.segment.workspaceName).toBe("Shop site");
    const diff = sessionDiffSchema.parse(await web.getSessionDiff(session.id));
    expect(diff.files.map((f) => f.path)).toEqual(["a.md"]);
    const kept = commitResult.parse(await web.commitSession(session.id, "Keep a"));
    expect(kept.session.changes).toBe("committed");

    // A path workspace has nowhere to push: asking for a pull request is refused, in words.
    const pr = await web.requestPullRequest(session.id, "Changes").catch((e: unknown) => e);
    expect(pr).toBeInstanceOf(web.ApiError);
    expect(web.errorMessage(pr, "fallback")).not.toBe("fallback");

    await say(threadId, "Write b", [{ writeFile: { path: "b.md", content: "b\n" } }, ...fakeScripts.reply("Wrote b")]);
    const first = await web.discardSession(session.id).catch((e: unknown) => e);
    // The kept "a" is a commit made in the app: discarding drops it too, so it asks first.
    expect(first).toMatchObject({ status: 409, details: { reason: "needs_confirm" } });
    expect(sessionSchema.parse(await web.discardSession(session.id, { confirm: true })).changes).toBe("discarded");
    page = await web.getThreadTranscript(threadId);
    expect(page.session?.changes).toBe("discarded");
  });

  it("several folders: workspaceIds with one default; diff and commit name the folder", async () => {
    const ready = async (name: string) => {
      const ws = await raw.post<{ id: string }>("/api/workspaces", { name, source: { kind: "path", path: gitRepo(dataDir) } });
      expect(ws.status, ws.text).toBe(201);
      await until(async () => (await raw.get<{ items: { id: string; status: string }[] }>("/api/workspaces")).json.items.find((w) => w.id === ws.json.id && w.status === "ready"), "workspace ready");
      return ws.json.id;
    };
    const api = await ready("Shop api");
    const site = await ready("Shop front");
    const { agentId, threadId } = await agentWithThread("Full stack", { workspaceIds: [api, site] });
    const read = async () => agentSchema.parse((await raw.get(`/api/agents/${agentId}`)).json);
    // No default named: the first one is the default.
    expect(await read()).toMatchObject({ defaultWorkspaceId: api, workspaceIds: [api, site] });
    // Only the default named (an older client): it replaces the old default, never widens access.
    await raw.patch(`/api/agents/${agentId}`, { defaultWorkspaceId: site });
    expect(await read()).toMatchObject({ defaultWorkspaceId: site, workspaceIds: [site] });
    // A list without the current default: its first one becomes the default.
    await raw.patch(`/api/agents/${agentId}`, { workspaceIds: [api] });
    expect(await read()).toMatchObject({ defaultWorkspaceId: api, workspaceIds: [api] });
    await raw.patch(`/api/agents/${agentId}`, { workspaceIds: [site, api], defaultWorkspaceId: api });
    expect(await read()).toMatchObject({ defaultWorkspaceId: api, workspaceIds: [api, site] });
    const unknown = await raw.patch(`/api/agents/${agentId}`, { workspaceIds: [api, "00000000-0000-4000-8000-000000000000"] });
    expect(unknown.status).toBe(400);

    const thread = threadSchema.parse(await web.getThread(threadId));
    expect(thread.segment).toMatchObject({ workspaceName: "Shop api", extraFolders: [{ workspaceId: site, name: "Shop front" }] });

    const { sent } = await say(threadId, "Look at both", fakeScripts.reply("Looked."));
    const req = stack.fake.runs.find((r) => r.runId === sent.run!.id)!;
    expect(req.extraDirs).toHaveLength(1);
    writeFileSync(join(req.extraDirs![0]!, "front.md"), "front\n");
    const sessionId = sent.message.sessionId;

    const diff = sessionDiffSchema.parse((await raw.get(`/api/sessions/${sessionId}/diff?workspaceId=${site}`)).json);
    expect(diff).toMatchObject({ workspaceId: site, files: [expect.objectContaining({ path: "front.md" })] });
    expect(sessionDiffSchema.parse(await web.getSessionDiff(sessionId)).files).toEqual([]);
    const kept = await raw.post(`/api/sessions/${sessionId}/commit`, { message: "Front", workspaceId: site });
    expect(kept.status, kept.text).toBe(200);
    const s = commitResult.parse(kept.json).session;
    expect(s.changes).toBe("none");
    expect(s.folders).toEqual([expect.objectContaining({ workspaceId: site, name: "Shop front", changes: "committed" })]);
  });

  it("/clear with unsaved work: 409 asks, the same call with the decision goes through (resetThread)", async () => {
    const repo = gitRepo(dataDir);
    const ws = await raw.post<{ id: string }>("/api/workspaces", { name: "Notes", source: { kind: "path", path: repo } });
    await until(async () => (await raw.get<{ items: { id: string; status: string }[] }>("/api/workspaces")).json.items.find((w) => w.id === ws.json.id && w.status === "ready"), "workspace ready");
    const { threadId } = await agentWithThread("Writer", { defaultWorkspaceId: ws.json.id });
    const { sent } = await say(threadId, "Write notes", [{ writeFile: { path: "notes.md", content: "notes\n" } }, ...fakeScripts.reply("Wrote notes")]);

    const asked = await web.resetThread(threadId, "clear").catch((e: unknown) => e);
    expect(asked).toMatchObject({ status: 409, code: "conflict" });
    const unsaved = web.unsavedWorkOf(asked);
    expect(unsaved).toMatchObject({ reason: "unsaved_work", files: 1, options: expect.arrayContaining(["commit", "discard"]) });

    const done = threadSchema.parse(await web.resetThread(threadId, "clear", { decision: "commit", commitMessage: "Save notes" }));
    expect(done.segment.index).toBe(1);
    const old = await web.getSession(sent.message.sessionId);
    expect(sessionSchema.parse(old.session).changes).toBe("committed");

    // The next message opens the new conversation; what came before is hidden (`/new` is gone).
    await say(threadId, "Fresh start", fakeScripts.reply("Hello again."));
    const page = parsePage(await web.getThreadTranscript(threadId));
    expect(page.items.map((i) => (i.kind === "divider" ? `divider:${i.reason}` : i.kind))).toEqual(["message"]);
  });

  it("Works in / Thinks with (updateThreadSettings): a model change applies; a workspace change asks about unsaved work", async () => {
    const harnesses = (await raw.get<{ items: { id: string; models: { id: string }[] }[] }>("/api/harnesses")).json.items;
    const models = harnesses.find((h) => h.id === "claude")!.models;
    expect(models.length).toBeGreaterThan(1);
    const repo = gitRepo(dataDir);
    const ws = await raw.post<{ id: string }>("/api/workspaces", { name: "Mover", source: { kind: "path", path: repo } });
    await until(async () => (await raw.get<{ items: { id: string; status: string }[] }>("/api/workspaces")).json.items.find((w) => w.id === ws.json.id && w.status === "ready"), "workspace ready");
    const { threadId } = await agentWithThread("Switcher", { defaultWorkspaceId: ws.json.id });

    // Before the first message it is only remembered.
    const early = threadSchema.parse(await web.updateThreadSettings(threadId, { harness: "claude", model: models[1]!.id }));
    expect(early.segment.index).toBe(0);
    await say(threadId, "Write", [{ writeFile: { path: "w.md", content: "w\n" } }, ...fakeScripts.reply("ok")]);
    const now = await web.getThread(threadId);
    expect(now.segment).toMatchObject({ harness: "claude", model: models[1]!.id, pickedBy: "owner" });

    // After it, another model is another conversation: the unsaved file is asked about first.
    const askedModel = await web.updateThreadSettings(threadId, { model: models[0]!.id }).catch((e: unknown) => e);
    expect(web.unsavedWorkOf(askedModel)).toMatchObject({ reason: "unsaved_work", files: 1 });
    const model = threadSchema.parse(
      await web.updateThreadSettings(threadId, { model: models[0]!.id, decision: "commit", commitMessage: "Keep w" }),
    );
    expect(model.segment).toMatchObject({ index: 1, model: models[0]!.id });

    await say(threadId, "Write again", [{ writeFile: { path: "x.md", content: "x\n" } }, ...fakeScripts.reply("ok")]);
    const asked = await web.updateThreadSettings(threadId, { workspaceId: null }).catch((e: unknown) => e);
    expect(web.unsavedWorkOf(asked)).toMatchObject({ reason: "unsaved_work", files: 1 });
    const moved = threadSchema.parse(await web.updateThreadSettings(threadId, { workspaceId: null, decision: "discard" }));
    expect(moved.segment).toMatchObject({ index: 2, workspaceId: null });
  });

  it("/compact (resetThread compact): the divider shows at once with the numbers, and the thread settles", async () => {
    const { threadId } = await agentWithThread("Compactor");
    await say(threadId, "Something long", [
      ...fakeScripts.reply("Long answer.").slice(0, -1),
      { emit: { kind: "context", usedTokens: 12_345, limitTokens: 200_000 } },
      ...fakeScripts.reply("Long answer.").slice(-1),
    ]);
    stack.fake.script(fakeScripts.summary("We talked about something long."));
    const done = threadSchema.parse(await web.resetThread(threadId, "compact"));
    expect(done.segment.index).toBe(1);
    // Released: not left "compacting" or "working".
    expect(done.state).toBe("idle");
    const page = parsePage(await web.getThreadTranscript(threadId));
    const last = page.items.at(-1)!;
    expect(last).toMatchObject({ kind: "divider", reason: "compact" });
    if (last.kind !== "divider") throw new Error("no divider");
    expect(last.compaction?.tokensBefore).toBe(12_345);
    // Not measured until the next run reports: never guessed from the note's length.
    expect(last.compaction?.tokensAfter).toBeNull();
  });

  /** A chat with one answered turn that reported a context size, and its space. */
  async function sizedChat(name: string, usedTokens: number) {
    const { threadId } = await agentWithThread(name);
    const { sent } = await say(threadId, "Something long", [
      ...fakeScripts.reply("Long answer.").slice(0, -1),
      { emit: { kind: "context", usedTokens, limitTokens: 200_000 } },
      ...fakeScripts.reply("Long answer.").slice(-1),
    ]);
    const row = (await getSpace(spaceId))!;
    const space = { id: row.id, schemaName: row.schemaName, slug: row.slug, timezone: row.timezone };
    return { threadId, sessionId: sent.message.sessionId, space };
  }
  const dividersOf = (p: ThreadTranscript) => p.items.filter((i) => i.kind === "divider");

  it("a native compaction card is the divider, with the numbers it carries", async () => {
    const { threadId, sessionId, space } = await sizedChat("Native compactor", 12_345);
    await recordNativeCompaction(space, sessionId, {
      kind: "compaction", path: "native", trigger: "manual", tokensBefore: 136_307, tokensAfter: 28_400, tokensAfterEstimated: true, summarySource: "harness",
    });
    const page = parsePage(await web.getThreadTranscript(threadId));
    expect(dividersOf(page)).toHaveLength(1);
    expect(dividersOf(page)[0]).toMatchObject({
      reason: "compact",
      compaction: { tokensBefore: 136_307, tokensAfter: 28_400, tokensAfterEstimated: true, path: "native", trigger: "manual", summarySource: "harness" },
    });
    // The silent record is no message, in the chat or in the session.
    expect(page.items.filter((i) => i.kind === "message").map((i) => i.kind === "message" && i.message.author)).toEqual(["owner"]);
    const detail = await web.getSession(sessionId);
    expect(detail.messages).toHaveLength(1);
  });

  it("a native card without an after count reads it from the next run", async () => {
    const { threadId, sessionId, space } = await sizedChat("Late counter", 90_000);
    await recordNativeCompaction(space, sessionId, { kind: "compaction", path: "native", trigger: "manual", tokensBefore: 90_000 });
    let page = parsePage(await web.getThreadTranscript(threadId));
    // The report before the card must not answer: only a run after it does.
    expect(dividersOf(page)[0]).toMatchObject({ compaction: { tokensBefore: 90_000, tokensAfter: null } });
    await say(threadId, "Go on", [
      ...fakeScripts.reply("Fine.").slice(0, -1),
      { emit: { kind: "context", usedTokens: 20_000, limitTokens: 200_000 } },
      ...fakeScripts.reply("Fine.").slice(-1),
    ]);
    page = parsePage(await web.getThreadTranscript(threadId));
    expect(dividersOf(page)).toHaveLength(1);
    expect(dividersOf(page)[0]).toMatchObject({ compaction: { tokensBefore: 90_000, tokensAfter: 20_000 } });
  });

  /**
   * Codex as probed (C-P11): the adapter's `usage_update` comes between `in_progress` and
   * `completed`, so the harness reports only the size after (estimated, and high: 21,199 for a chat
   * that held 17,610), never the size before. The before is the engine's: the run before.
   */
  const codexCompaction = (trigger: "auto" | "manual", after: number): FakeStep[] => [
    { emit: { kind: "context", usedTokens: after, limitTokens: 475_000 } },
    { emit: { kind: "compacted", trigger, postTokens: after, postTokensEstimated: true } },
  ];

  it("a Codex-shaped /compact: one divider, before from the run before, after estimated", async () => {
    const { threadId } = await sizedChat("Codex compactor", 17_610);
    const caps = stack.fake.capabilities;
    const was = caps.manualCompact;
    caps.manualCompact = true;
    try {
      stack.fake.script([...codexCompaction("manual", 21_199), ...fakeScripts.reply("").slice(-1)]);
      const done = threadSchema.parse(await web.resetThread(threadId, "compact"));
      // Native: the conversation stays where it is.
      expect(done.segment.index).toBe(0);
      await say(threadId, "Go on", [
        ...fakeScripts.reply("Fine.").slice(0, -1),
        { emit: { kind: "context", usedTokens: 17_504, limitTokens: 475_000 } },
        ...fakeScripts.reply("Fine.").slice(-1),
      ]);
      const page = parsePage(await web.getThreadTranscript(threadId));
      expect(dividersOf(page)).toHaveLength(1);
      const divider = dividersOf(page)[0]!;
      expect(divider).toMatchObject({
        reason: "compact",
        compaction: { tokensBefore: 17_610, tokensAfter: 21_199, tokensAfterEstimated: true, path: "native", trigger: "manual" },
      });
      if (divider.kind !== "divider") throw new Error("no divider");
      // A clean native compaction says nothing more.
      expect(divider.compaction?.fallbackNotice).toBeUndefined();
    } finally {
      caps.manualCompact = was;
    }
  });

  it("a Codex-shaped automatic compaction at a run's start: the before is the run before, not the size after", async () => {
    const { threadId } = await sizedChat("Codex self-compactor", 17_610);
    const { events } = await say(threadId, "More", [...codexCompaction("auto", 21_199), ...fakeScripts.reply("Fine.")]);
    const compacted = events.filter((e) => e.type === "context.compacted");
    expect(compacted).toHaveLength(1);
    expect(compacted[0]).toMatchObject({ trigger: "auto", preTokens: 17_610, postTokens: 21_199, postTokensEstimated: true });
  });

  it("a count of 0 is no count: the divider leaves it out", async () => {
    const { threadId, sessionId, space } = await sizedChat("Zero counter", 0);
    await recordNativeCompaction(space, sessionId, { kind: "compaction", path: "native", trigger: "manual", tokensBefore: 0, tokensAfter: 0 });
    const page = parsePage(await web.getThreadTranscript(threadId));
    expect(dividersOf(page)[0]).toMatchObject({ compaction: { tokensBefore: null, tokensAfter: null } });
  });

  it("an engine fallback card is the one divider of its segment, with the notice", async () => {
    const { threadId, sessionId, space } = await sizedChat("Fallback compactor", 50_000);
    const seg = await startSegment(space, threadId, {
      reason: "compact",
      summary: "x".repeat(2_800),
      compactionCard: {
        kind: "compaction", path: "engine", trigger: "auto", tokensBefore: 50_000, tokensAfter: null,
        summarySource: "transcript_clip", fallbackNotice: "The harness could not summarise, so Polvo clipped the chat instead.",
      },
    });
    expect(seg?.id).not.toBe(sessionId);
    await say(threadId, "After", [
      ...fakeScripts.reply("Back.").slice(0, -1),
      { emit: { kind: "context", usedTokens: 4_000, limitTokens: 200_000 } },
      ...fakeScripts.reply("Back.").slice(-1),
    ]);
    const page = parsePage(await web.getThreadTranscript(threadId));
    expect(dividersOf(page)).toHaveLength(1);
    expect(dividersOf(page)[0]).toMatchObject({
      reason: "compact",
      compaction: {
        tokensBefore: 50_000, tokensAfter: 4_000, path: "engine", trigger: "auto", summarySource: "transcript_clip",
        fallbackNotice: "The harness could not summarise, so Polvo clipped the chat instead.",
      },
    });
  });

  it("a compaction segment with no card is a divider from the runs, never from the summary length", async () => {
    const { threadId, space } = await sizedChat("Legacy compactor", 60_000);
    await startSegment(space, threadId, { reason: "compact", summary: "y".repeat(4_000) });
    let page = parsePage(await web.getThreadTranscript(threadId));
    // Nothing reported in the new segment yet: no after number, not a guess from the note.
    expect(dividersOf(page)).toHaveLength(1);
    expect(dividersOf(page)[0]).toMatchObject({ reason: "compact", compaction: { tokensBefore: 60_000, tokensAfter: null } });
    await say(threadId, "After", [
      ...fakeScripts.reply("Back.").slice(0, -1),
      { emit: { kind: "context", usedTokens: 7_000, limitTokens: 200_000 } },
      ...fakeScripts.reply("Back.").slice(-1),
    ]);
    page = parsePage(await web.getThreadTranscript(threadId));
    expect(dividersOf(page)).toHaveLength(1);
    expect(dividersOf(page)[0]).toMatchObject({ compaction: { tokensBefore: 60_000, tokensAfter: 7_000 } });
  });

  it("/clear (resetThread clear): earlier messages are hidden, clearedAt is set", async () => {
    const { threadId } = await agentWithThread("Clearer");
    await say(threadId, "Something to hide", fakeScripts.reply("Hidden soon."));
    const cleared = threadSchema.parse(await web.resetThread(threadId, "clear"));
    expect(cleared.clearedAt).not.toBeNull();
    expect(cleared.segment.index).toBe(1);
    const page = parsePage(await web.getThreadTranscript(threadId));
    expect(page.items).toEqual([]);
  });

  it("/clear: clearedAt stays put through later activity and moves on the next /clear (#157)", async () => {
    const { threadId } = await agentWithThread("Steady clear");
    await say(threadId, "Before the clear", fakeScripts.reply("Hidden soon."));
    const cleared = threadSchema.parse(await web.resetThread(threadId, "clear"));
    const first = cleared.clearedAt;
    expect(first).not.toBeNull();

    // A message, its run, and the read mark all touch the chat after the clear.
    await say(threadId, "After the clear", fakeScripts.reply("Still here."));
    threadSchema.parse(await web.markThreadRead(threadId));
    const later = threadSchema.parse(await web.getThread(threadId));
    expect(later.updatedAt > first!).toBe(true);
    expect(later.clearedAt).toBe(first);
    expect((await web.listThreads()).find((t) => t.id === threadId)?.clearedAt).toBe(first);
    expect(parsePage(await web.getThreadTranscript(threadId)).thread.clearedAt).toBe(first);

    const again = threadSchema.parse(await web.resetThread(threadId, "clear"));
    expect(again.clearedAt).not.toBeNull();
    expect(again.clearedAt! > first!).toBe(true);
    await say(threadId, "After the second clear", fakeScripts.reply("Fresh."));
    expect((await web.getThread(threadId)).clearedAt).toBe(again.clearedAt);
  });

  it("/clear while a run is going is refused as busy", async () => {
    const { threadId } = await agentWithThread("Busy");
    const { runId, approval } = await askingRun(threadId);
    const err = await web.resetThread(threadId, "clear").catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 409, details: { reason: "busy" } });
    expect(web.unsavedWorkOf(err)).toBeNull();
    await web.decideApproval(approval.id, "approve");
    await settled(runId);
  });

  it("delegation: the parent's run links the helper's own session (the work screen reads getSession)", async () => {
    const lead = await agentWithThread("Lead");
    const helper = await agentWithThread("Helper", { job: "Answers questions for the lead." });
    expect((await raw.post("/api/team/edges", { fromAgentId: lead.agentId, toAgentId: helper.agentId })).status).toBe(201);
    stack.fake.script(fakeScripts.delegation(helper.agentId, "Find the answer", "Lead is done."));
    stack.fake.script(fakeScripts.reply("The helper found 42."));
    const { events, sent } = await say(lead.threadId, "Ask the helper");
    const started = events.find((e) => e.type === "delegation.started");
    const finished = events.find((e) => e.type === "delegation.finished");
    expect(started).toMatchObject({ toAgentId: helper.agentId, task: "Find the answer" });
    expect(finished).toMatchObject({ state: "succeeded" });
    if (started?.type !== "delegation.started") throw new Error("no delegation");
    const child = await web.getSession(started.childSessionId);
    expect(sessionSchema.parse(child.session)).toMatchObject({ agentId: helper.agentId, parentSessionId: sent.message.sessionId, threadId: null });
    expect(child.messages[0]).toMatchObject({ author: "agent", text: expect.stringContaining("Find the answer") });
    expect(textOf(child.events)).toContain("42");
  });

  it("listSessions leaves out voice calls and the work handed off from them", async () => {
    const { agentId, threadId } = await agentWithThread("Talker");
    const { sent } = await say(threadId, "Hello", fakeScripts.reply("Hi."));
    const engine = stack.composed.engine;
    const row = (await getSpace(spaceId))!;
    const space = { id: row.id, schemaName: row.schemaName, slug: row.slug, timezone: row.timezone };
    const ownerId = row.ownerUserId;
    const { sessionId: callId } = await engine.sessions.createCall(space, { agentId, userId: ownerId });
    stack.fake.script(fakeScripts.reply("Looked into it."));
    const task = await engine.runs.start(space, { agentId, prompt: "Look into it", origin: { kind: "owner", userId: ownerId }, parentSessionId: callId });
    await settled(task.runId);
    const listed = z.array(sessionSchema).parse(await web.listSessions());
    const ids = listed.map((s) => s.id);
    expect(ids).toContain(sent.message.sessionId);
    expect(ids).not.toContain(callId);
    expect(ids).not.toContain(task.sessionId);
  });

  it("a deleted agent's thread stays readable, marked, and takes no new messages", async () => {
    const { agentId, threadId } = await agentWithThread("Leaver");
    await say(threadId, "Before you go", fakeScripts.reply("Bye."));
    expect((await raw.call("DELETE", `/api/agents/${agentId}`)).status).toBe(204);
    const listed = threadSchema.parse((await web.listThreads()).find((t) => t.id === threadId));
    expect(listed).toMatchObject({ agentDeleted: true, title: "Leaver" });
    const page = parsePage(await web.getThreadTranscript(threadId));
    expect(page.items.length).toBe(1);
    const refused = await web.sendThreadMessage(threadId, "Still there?").catch((e: unknown) => e);
    expect(refused).toMatchObject({ status: 409, details: { reason: "agent_deleted" } });
  });
});
