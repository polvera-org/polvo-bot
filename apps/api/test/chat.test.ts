// Chat through the API with the fake harness: a round trip, the SSE log with replay and resume,
// pictures, the unsaved-work loop on `/clear`, many chats per agent, and an approval decided twice.
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { fakeScripts } from "@polvo/kernel/testing";
import {
  approvalSchema,
  attachmentSchema,
  isTerminalRunState,
  messageCreateResult,
  messageSchema,
  runSchema,
  sessionSchema,
  threadSchema,
} from "@polvo/shared";
import type { ThreadDto } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { multipartFile } from "./support/multipart.js";
import { ORIGIN, SKIP_MESSAGE, dbReachable, frames, posted, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** A 1x1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

describe.skipIf(!reachable)("chat", () => {
  let w: World;
  let cookie: string;
  let space: string;
  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown, headers?: Record<string, string>) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}), ...(headers ? { headers } : {}) });

  async function agentThread(over: Record<string, unknown> = {}): Promise<{ agentId: string; thread: ThreadDto }> {
    const a = await call("POST", "/api/agents", { name: `Agent ${Math.random().toString(36).slice(2, 7)}`, harness: "fake", model: "fake-1", ...over });
    expect(a.statusCode).toBe(201);
    const agentId = a.json<{ id: string }>().id;
    const space = await w.spaceRef(spaceId());
    const ref = await w.engine.threads.open(space, agentId);
    const t = await call("GET", `/api/threads/${ref.threadId}`);
    return { agentId, thread: threadSchema.parse(t.json()) };
  }
  const spaceId = () => space;
  /** A chat upload as the web app sends it: multipart, one file part. */
  const uploadFile = (threadId: string, name: string, data: Buffer, type?: string) => {
    const form = multipartFile(name, data, type);
    return w.app.inject({
      method: "POST",
      url: `/api/threads/${threadId}/attachments`,
      headers: { origin: ORIGIN, cookie, "x-space-id": space, ...form.headers },
      payload: form.payload,
    });
  };

  async function finished(runId: string) {
    await until(async () => {
      const r = await call("GET", `/api/runs/${runId}`);
      return isTerminalRunState(runSchema.parse(r.json()).status);
    }, `run ${runId}`);
    await w.engine.idle();
  }

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("sends a message, streams the run, and resumes from a cursor", async () => {
    const { thread } = await agentThread();
    w.harness.script(fakeScripts.reply("Hello from the fake harness"));
    const sent = await call("POST", `/api/threads/${thread.id}/messages`, { text: "Hi there", timezone: "UTC" });
    expect(sent.statusCode).toBe(201);
    const { message, run } = messageCreateResult.parse(sent.json());
    expect(message).toMatchObject({ author: "owner", status: "sent", text: "Hi there" });
    expect(run).not.toBeNull();
    await finished(run!.id);

    // The whole log, replayed.
    const all = await w.app.inject({ method: "GET", url: `/api/runs/${run!.id}/events?space=${space}`, headers: { cookie } });
    expect(all.statusCode).toBe(200);
    expect(all.headers["content-type"]).toContain("text/event-stream");
    expect(all.body.startsWith(": stream open")).toBe(true);
    const f = frames(all.body);
    expect(f.length).toBeGreaterThan(3);
    const stored = await w.engine.hub.read(await w.spaceRef(space), run!.id);
    const usageRequest = stored.find((event) => event.type === "usage.request");
    expect(usageRequest).toBeDefined();
    expect(f.map((x) => x.id)).toEqual(
      stored.filter((event) => event.type !== "usage.request").map((event) => event.seq),
    );
    expect(f[0]).toMatchObject({ event: "run.status", data: { status: "queued" } });
    expect(f.at(-1)).toMatchObject({ event: "run.status", data: { status: "succeeded" } });
    expect(f.filter((x) => x.event === "text.delta").map((x) => (x.data as { text: string }).text).join("")).toBe("Hello from the fake harness");

    // Resume from a visible cursor just before the internal usage event.
    const cut = usageRequest!.seq - 1;
    expect(f.map((x) => x.id)).toContain(cut);
    const remaining = f.filter((x) => x.id > cut);
    const after = frames((await w.app.inject({ method: "GET", url: `/api/runs/${run!.id}/events?space=${space}&after=${cut}`, headers: { cookie } })).body);
    expect(after).toEqual(remaining);
    const byHeader = frames(
      (await w.app.inject({ method: "GET", url: `/api/runs/${run!.id}/events?space=${space}`, headers: { cookie, "last-event-id": String(cut) } })).body,
    );
    expect(byHeader).toEqual(remaining);

    // The scroll: the message, the run and its events; the thread shows the answer.
    const page = await call("GET", `/api/threads/${thread.id}/messages`);
    expect(page.statusCode).toBe(200);
    const t = page.json<{ thread: unknown; items: { kind: string; message?: unknown }[]; runs: unknown[]; events: unknown[]; prevCursor: string | null; activeRun: unknown; session: unknown; approvals: unknown[] }>();
    threadSchema.parse(t.thread);
    expect(t.items.filter((i) => i.kind === "message").map((i) => messageSchema.parse(i.message).text)).toEqual(["Hi there"]);
    expect(t.runs.map((r) => runSchema.parse(r).id)).toEqual([run!.id]);
    expect(t.events.length).toBe(f.length);
    expect(t.prevCursor).toBeNull();
    expect(t.activeRun).toBeNull();
    sessionSchema.parse(t.session);

    // Unread, then read.
    const listed = (await call("GET", "/api/threads")).json<{ items: ThreadDto[] }>().items.find((x) => x.id === thread.id)!;
    expect(listed.lastMessage).not.toBeNull();
    const read = await call("POST", `/api/threads/${thread.id}/read`);
    expect(threadSchema.parse(read.json()).unreadCount).toBe(0);
  });

  it("follows a live run until it ends", async () => {
    const { thread } = await agentThread();
    w.harness.script(fakeScripts.slow(400, 50, "slow done"));
    const sent = messageCreateResult.parse((await call("POST", `/api/threads/${thread.id}/messages`, { text: "Take your time" })).json());
    const live = await w.app.inject({ method: "GET", url: `/api/runs/${sent.run!.id}/events?space=${space}`, headers: { cookie } });
    const f = frames(live.body);
    expect(f.at(-1)).toMatchObject({ event: "run.status", data: { status: "succeeded" } });
    expect(f.map((x) => x.id)).toEqual(f.map((_, i) => i + 1));
    await finished(sent.run!.id);
  });

  it("never serves a picture from before the store through a symbolic link the agent could have planted", async () => {
    const { thread } = await agentThread();
    // A picture from before #718 lives only in the chat's checkout, `.polvo/attachments/<id>/1.png`.
    const placed = attachmentSchema.parse((await uploadFile(thread.id, "dot.png", PNG, "image/png")).json());
    const attachmentsDir = (() => {
      const hit = readdirSync(w.dataDir, { recursive: true, withFileTypes: true }).find(
        (d) => d.isDirectory() && d.name === placed.id && d.parentPath.endsWith(path.join(".polvo", "attachments")),
      );
      if (!hit) throw new Error("attachment folder not found");
      return hit.parentPath;
    })();
    const legacy = (): string => {
      const id = randomUUID();
      mkdirSync(path.join(attachmentsDir, id));
      writeFileSync(path.join(attachmentsDir, id, "1.png"), PNG);
      return id;
    };
    const urlOf = (id: string) => `/api/threads/${thread.id}/attachments/${id}?space=${space}`;
    // Something only the host may read, outside the checkout.
    const secretFile = path.join(w.dataDir, "host-only.png");
    writeFileSync(secretFile, "not for the browser");

    // Read as before when untouched.
    const ok = legacy();
    const plain = await w.app.inject({ method: "GET", url: urlOf(ok), headers: { cookie } });
    expect(plain.statusCode).toBe(200);
    expect(plain.rawPayload.equals(PNG)).toBe(true);

    // The file itself replaced by a link.
    const a = legacy();
    const fileA = path.join(attachmentsDir, a, "1.png");
    rmSync(fileA);
    symlinkSync(secretFile, fileA);
    const viaFile = await w.app.inject({ method: "GET", url: urlOf(a), headers: { cookie } });
    expect(viaFile.statusCode).toBe(404);
    expect(viaFile.body).not.toContain("not for the browser");

    // The attachment's folder replaced by a link to a folder holding the secret.
    const b = legacy();
    const dirB = path.join(attachmentsDir, b);
    const elsewhere = path.join(w.dataDir, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(path.join(elsewhere, "1.png"), "not for the browser");
    rmSync(dirB, { recursive: true });
    symlinkSync(elsewhere, dirB);
    const viaDir = await w.app.inject({ method: "GET", url: urlOf(b), headers: { cookie } });
    expect(viaDir.statusCode).toBe(404);
    expect(viaDir.body).not.toContain("not for the browser");

    // An upload kept by the host is served from its store, whatever the agent does to its copy.
    const kept = path.join(attachmentsDir, placed.id, "dot.png");
    rmSync(kept);
    symlinkSync(secretFile, kept);
    const fromStore = await w.app.inject({ method: "GET", url: placed.url, headers: { cookie } });
    expect(fromStore.statusCode).toBe(200);
    expect(fromStore.rawPayload.equals(PNG)).toBe(true);

    // A message may still name a picture from before.
    w.harness.script(fakeScripts.reply("Old dot"));
    const sent = messageCreateResult.parse((await call("POST", `/api/threads/${thread.id}/messages`, { text: "Old", attachmentIds: [ok] })).json());
    expect(sent.message.attachments).toEqual([
      { id: ok, name: "1.png", mediaType: "image/png", sizeBytes: 0, url: urlOf(ok), width: null, height: null, preview: "image" },
    ]);
    await finished(sent.run!.id);
  });

  it("takes a picture, sends it with a message and serves it back", async () => {
    const { thread } = await agentThread();
    const up = await uploadFile(thread.id, "dot.png", PNG, "image/png");
    expect(up.statusCode).toBe(201);
    const att = attachmentSchema.parse(up.json());
    expect(att).toMatchObject({ name: "dot.png", mediaType: "image/png", sizeBytes: PNG.length, width: 1, height: 1, preview: "image" });

    w.harness.script(fakeScripts.reply("Nice dot"));
    const sent = messageCreateResult.parse((await call("POST", `/api/threads/${thread.id}/messages`, { text: "Look", attachmentIds: [att.id] })).json());
    expect(sent.message.attachments.map((a) => a.id)).toEqual([att.id]);
    await finished(sent.run!.id);

    const img = await w.app.inject({ method: "GET", url: att.url, headers: { cookie } });
    expect(img.statusCode).toBe(200);
    expect(img.headers["content-type"]).toBe("image/png");
    expect(img.rawPayload.equals(PNG)).toBe(true);
  });

  it("asks before /clear throws away unsaved work, then commits it", async () => {
    const repo = w.gitRepo();
    const ws = await call("POST", "/api/workspaces", { name: "Repo", source: { kind: "path", path: repo } });
    expect(ws.statusCode).toBe(201);
    expect(ws.json()).toMatchObject({ status: "ready" });
    const { thread } = await agentThread({ defaultWorkspaceId: ws.json<{ id: string }>().id });

    w.harness.script([{ writeFile: { path: "notes.md", content: "new work\n" } }, ...fakeScripts.reply("Wrote notes")]);
    const sent = messageCreateResult.parse((await call("POST", `/api/threads/${thread.id}/messages`, { text: "Write notes" })).json());
    await finished(sent.run!.id);

    const ask = await call("POST", `/api/threads/${thread.id}/reset`, { mode: "clear" });
    expect(ask.statusCode).toBe(409);
    expect(ask.json()).toMatchObject({
      error: { code: "conflict", details: { reason: "unsaved_work", files: 1, options: expect.arrayContaining(["commit", "discard"]) as unknown } },
    });

    const done = await call("POST", `/api/threads/${thread.id}/reset`, { mode: "clear", decision: "commit", commitMessage: "Save notes" });
    expect(done.statusCode).toBe(200);
    const t = threadSchema.parse(done.json());
    expect(t.segment.index).toBe(1);

    // The earlier segment's work was committed on its branch.
    const before = await call("GET", `/api/sessions/${sent.message.sessionId}`);
    expect(sessionSchema.parse(before.json<{ session: unknown }>().session).changes).toBe("committed");
  });

  it("decides an approval once; the second answer is a 409", async () => {
    const { thread } = await agentThread({ allowedTools: ["test_post"] });
    w.harness.script(fakeScripts.approval("test_post", { text: "hello world" }, "Posted it"));
    const sent = messageCreateResult.parse((await call("POST", `/api/threads/${thread.id}/messages`, { text: "Post hello" })).json());

    const pending = await until(async () => {
      const list = (await call("GET", "/api/approvals?status=pending")).json<{ items: unknown[] }>().items.map((a) => approvalSchema.parse(a));
      return list.find((a) => a.runId === sent.run!.id);
    }, "the approval");
    expect(pending).toMatchObject({ kind: "tool", status: "pending", action: "Post", details: [{ label: "Text", value: "hello world" }] });
    // The approval row lands a moment before the thread's state flips: under load a read in
    // between saw "working", and the run left waiting made the next test's `engine.idle()` hang.
    await until(
      async () => threadSchema.parse((await call("GET", `/api/threads/${thread.id}`)).json()).state === "waiting_approval",
      "the thread waiting on the approval",
    );

    const first = await call("POST", `/api/approvals/${pending.id}/decision`, { decision: "approve" });
    expect(first.statusCode).toBe(200);
    expect(approvalSchema.parse(first.json()).status).toBe("approved");
    const second = await call("POST", `/api/approvals/${pending.id}/decision`, { decision: "deny" });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ error: { code: "conflict", details: { status: "approved" } } });
    const alias = await call("POST", `/api/runs/${sent.run!.id}/approvals/${pending.id}`, { decision: "approve" });
    expect(alias.statusCode).toBe(409);

    await finished(sent.run!.id);
    expect(posted).toContain("hello world");
    expect(approvalSchema.parse((await call("GET", `/api/approvals/${pending.id}`)).json()).status).toBe("approved");
  });

  it("queues a message behind a busy run and lets it be removed", async () => {
    const { thread } = await agentThread();
    w.harness.script(fakeScripts.hang());
    const started = w.harness.runs.length;
    const first = messageCreateResult.parse((await call("POST", `/api/threads/${thread.id}/messages`, { text: "Go" })).json());
    const queued = messageCreateResult.parse((await call("POST", `/api/threads/${thread.id}/messages`, { text: "And then this" })).json());
    expect(queued.run).toBeNull();
    expect(queued.message.status).toBe("queued");
    const del = await call("DELETE", `/api/threads/${thread.id}/messages/${queued.message.id}`);
    expect(del.statusCode).toBe(204);
    const sentAlready = await call("DELETE", `/api/threads/${thread.id}/messages/${first.message.id}`);
    expect(sentAlready.statusCode).toBe(409);

    // /clear while busy: 409 with the run.
    const busy = await call("POST", `/api/threads/${thread.id}/reset`, { mode: "clear" });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ error: { details: { reason: "busy" } } });

    // Stop it once the harness has it: a stop before that leaves the hang script for the next run.
    await until(() => w.harness.runs.length > started, `run ${first.run!.id} to reach the harness`);
    const stopped = await call("POST", `/api/runs/${first.run!.id}/cancel`);
    expect(stopped.statusCode).toBe(200);
    await finished(first.run!.id);
    expect(runSchema.parse((await call("GET", `/api/runs/${first.run!.id}`)).json()).status).toBe("cancelled");
  });

  it("refuses /new: the reset takes clear or compact only", async () => {
    const { thread } = await agentThread();
    const res = await call("POST", `/api/threads/${thread.id}/reset`, { mode: "new" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: "validation_error" } });
    const ok = await call("POST", `/api/threads/${thread.id}/reset`, { mode: "clear" });
    expect(ok.statusCode).toBe(200);
  });

  it("opens, lists, renames and archives the chats of one agent; the default chat is not archived", async () => {
    const { agentId, thread: main } = await agentThread();
    expect(main).toMatchObject({ isDefault: true, origin: "owner", archived: false, otherChats: 0 });

    const made = await call("POST", `/api/agents/${agentId}/threads`, { title: "Release notes" });
    expect(made.statusCode).toBe(201);
    const other = threadSchema.parse(made.json());
    expect(other).toMatchObject({ agentId, isDefault: false, title: "Release notes", archived: false });
    const untitled = threadSchema.parse((await call("POST", `/api/agents/${agentId}/threads`, {})).json());
    expect(untitled.title).toBe("New chat");
    expect((await call("POST", "/api/agents/00000000-0000-4000-8000-000000000000/threads", {})).statusCode).toBe(404);

    // The sidebar: the default chat counts the others, and lists them.
    const listed = (await call("GET", "/api/threads")).json<{ items: ThreadDto[] }>().items;
    expect(listed.find((x) => x.id === main.id)).toMatchObject({ otherChats: 2 });
    expect(listed.some((x) => x.id === other.id)).toBe(true);
    expect(threadSchema.parse((await call("GET", `/api/threads/${main.id}`)).json()).otherChats).toBe(2);

    // A page at a time, newest activity first.
    const p1 = (await call("GET", `/api/agents/${agentId}/threads?limit=2`)).json<{ items: ThreadDto[]; nextCursor: string | null }>();
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = (
      await call("GET", `/api/agents/${agentId}/threads?limit=2&before=${encodeURIComponent(p1.nextCursor!)}`)
    ).json<{ items: ThreadDto[]; nextCursor: string | null }>();
    expect(p2.items).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();
    expect(new Set([...p1.items, ...p2.items].map((x) => x.id))).toEqual(new Set([main.id, other.id, untitled.id]));
    expect((await call("GET", `/api/agents/${agentId}/threads?before=nonsense`)).statusCode).toBe(400);
    expect((await call("GET", "/api/agents/00000000-0000-4000-8000-000000000000/threads")).statusCode).toBe(404);

    // Rename: not the default chat.
    const renamed = await call("PATCH", `/api/threads/${untitled.id}`, { title: "Ideas" });
    expect(threadSchema.parse(renamed.json()).title).toBe("Ideas");
    const noRename = await call("PATCH", `/api/threads/${main.id}`, { title: "Mine" });
    expect(noRename.statusCode).toBe(409);
    expect(noRename.json()).toMatchObject({ error: { details: { reason: "default_chat" } } });

    // Archive: not the default chat. An archived chat stays readable and takes no message.
    const noArchive = await call("PATCH", `/api/threads/${main.id}`, { archived: true });
    expect(noArchive.statusCode).toBe(409);
    expect(noArchive.json()).toMatchObject({ error: { details: { reason: "default_chat" } } });
    const archived = await call("PATCH", `/api/threads/${other.id}`, { archived: true });
    expect(threadSchema.parse(archived.json()).archived).toBe(true);
    expect((await call("GET", `/api/threads/${other.id}`)).statusCode).toBe(200);
    expect((await call("GET", `/api/threads/${other.id}/messages`)).statusCode).toBe(200);
    const refused = await call("POST", `/api/threads/${other.id}/messages`, { text: "hello?" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: { details: { reason: "archived" } } });
    expect((await call("GET", "/api/threads")).json<{ items: ThreadDto[] }>().items.some((x) => x.id === other.id)).toBe(false);
    const archivedPage = (await call("GET", `/api/agents/${agentId}/threads?archived=true`)).json<{ items: ThreadDto[] }>();
    expect(archivedPage.items.map((x) => x.id)).toEqual([other.id]);
    expect(threadSchema.parse((await call("GET", `/api/threads/${main.id}`)).json()).otherChats).toBe(1);

    // Unarchive and rename at once, then write in it.
    const back = await call("PATCH", `/api/threads/${other.id}`, { archived: false, title: "Release notes v2" });
    expect(threadSchema.parse(back.json())).toMatchObject({ archived: false, title: "Release notes v2" });
    w.harness.script(fakeScripts.reply("Back"));
    const sent = messageCreateResult.parse((await call("POST", `/api/threads/${other.id}/messages`, { text: "hi" })).json());
    await finished(sent.run!.id);

    // Deleting the agent archives every chat; they stay readable.
    expect((await call("DELETE", `/api/agents/${agentId}`)).statusCode).toBe(204);
    for (const id of [main.id, other.id, untitled.id]) {
      const t = threadSchema.parse((await call("GET", `/api/threads/${id}`)).json());
      expect(t.archived).toBe(true);
    }
    const gone = await call("POST", `/api/threads/${other.id}/messages`, { text: "hello?" });
    expect(gone.json()).toMatchObject({ error: { details: { reason: "agent_deleted" } } });
    const noUnarchive = await call("PATCH", `/api/threads/${other.id}`, { archived: false });
    expect(noUnarchive.json()).toMatchObject({ error: { details: { reason: "agent_deleted" } } });
  });

  it("deletes a chat: 204, then gone; the default chat and a busy chat answer 409", async () => {
    const { agentId, thread: main } = await agentThread();
    expect(main.canDelete).toBe(false);
    const noDelete = await call("DELETE", `/api/threads/${main.id}`);
    expect(noDelete.statusCode).toBe(409);
    expect(noDelete.json()).toMatchObject({ error: { details: { reason: "default_chat" } } });

    const other = threadSchema.parse((await call("POST", `/api/agents/${agentId}/threads`, { title: "Scrap" })).json());
    expect(other.canDelete).toBe(true);
    w.harness.script(fakeScripts.hang());
    const started = w.harness.runs.length;
    const first = messageCreateResult.parse((await call("POST", `/api/threads/${other.id}/messages`, { text: "Go" })).json());
    await until(() => w.harness.runs.length > started, `run ${first.run!.id} to reach the harness`);
    const busy = await call("DELETE", `/api/threads/${other.id}`);
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ error: { details: { reason: "busy" } } });
    await call("POST", `/api/runs/${first.run!.id}/cancel`);
    await finished(first.run!.id);

    const del = await call("DELETE", `/api/threads/${other.id}`);
    expect(del.statusCode).toBe(204);
    expect((await call("GET", `/api/threads/${other.id}`)).statusCode).toBe(404);
    expect((await call("GET", `/api/runs/${first.run!.id}`)).statusCode).toBe(404);
    expect((await call("DELETE", `/api/threads/${other.id}`)).statusCode).toBe(404);
    const listed = (await call("GET", "/api/threads")).json<{ items: ThreadDto[] }>().items;
    expect(listed.some((x) => x.id === other.id)).toBe(false);
  });

  it("a deleted agent's chats can each be deleted, the main chat too", async () => {
    const { agentId, thread: main } = await agentThread();
    const talked = threadSchema.parse((await call("POST", `/api/agents/${agentId}/threads`, { title: "Talked" })).json());
    const empty = threadSchema.parse((await call("POST", `/api/agents/${agentId}/threads`, { title: "Empty" })).json());
    w.harness.script(fakeScripts.reply("Noted"));
    const sent = messageCreateResult.parse((await call("POST", `/api/threads/${talked.id}/messages`, { text: "hi" })).json());
    await finished(sent.run!.id);
    expect((await call("DELETE", `/api/agents/${agentId}`)).statusCode).toBe(204);

    expect(threadSchema.parse((await call("GET", `/api/threads/${talked.id}`)).json())).toMatchObject({ agentDeleted: true, canDelete: true });
    const mainNow = threadSchema.parse((await call("GET", `/api/threads/${main.id}`)).json());
    expect(mainNow).toMatchObject({ isDefault: true, agentDeleted: true, canDelete: true });
    expect(threadSchema.parse((await call("GET", `/api/threads/${empty.id}`)).json()).canDelete).toBe(true);

    for (const id of [main.id, talked.id, empty.id]) {
      expect((await call("DELETE", `/api/threads/${id}`)).statusCode).toBe(204);
      expect((await call("GET", `/api/threads/${id}`)).statusCode).toBe(404);
    }
    expect((await call("GET", `/api/runs/${sent.run!.id}`)).statusCode).toBe(404);
  });

  it("the sidebar lists a deleted agent's chat only when it has messages; an empty one is still found by id", async () => {
    const talked = await agentThread();
    const quiet = await agentThread();
    w.harness.script(fakeScripts.reply("Noted"));
    const sent = messageCreateResult.parse((await call("POST", `/api/threads/${talked.thread.id}/messages`, { text: "hi" })).json());
    await finished(sent.run!.id);
    const sidebar = async () => (await call("GET", "/api/threads")).json<{ items: ThreadDto[] }>().items;
    const mine = (items: ThreadDto[]) => items.filter((x) => x.agentId === talked.agentId || x.agentId === quiet.agentId).map((x) => x.id);
    expect(new Set(mine(await sidebar()))).toEqual(new Set([talked.thread.id, quiet.thread.id]));

    for (const a of [talked, quiet]) expect((await call("DELETE", `/api/agents/${a.agentId}`)).statusCode).toBe(204);
    const after = await sidebar();
    expect(mine(after)).toEqual([talked.thread.id]);
    expect(after.find((x) => x.id === talked.thread.id)).toMatchObject({ agentDeleted: true, lastMessage: { text: "Noted" } });
    const empty = await call("GET", `/api/threads/${quiet.thread.id}`);
    expect(empty.statusCode).toBe(200);
    expect(threadSchema.parse(empty.json())).toMatchObject({ agentDeleted: true, lastMessage: null });
  });

  it("saves a picture into the chat of the URL, not the agent's default chat", async () => {
    const { agentId, thread: main } = await agentThread();
    const other = threadSchema.parse((await call("POST", `/api/agents/${agentId}/threads`, {})).json());
    const up = await uploadFile(other.id, "dot.png", PNG, "image/png");
    expect(up.statusCode).toBe(201);
    const att = attachmentSchema.parse(up.json());
    w.harness.script(fakeScripts.reply("Seen"));
    const sent = messageCreateResult.parse((await call("POST", `/api/threads/${other.id}/messages`, { text: "Look", attachmentIds: [att.id] })).json());
    expect(sent.message.attachments.map((a) => a.id)).toEqual([att.id]);
    await finished(sent.run!.id);
    // The default chat does not have it.
    const wrong = await call("POST", `/api/threads/${main.id}/messages`, { text: "Look", attachmentIds: [att.id] });
    expect(wrong.statusCode).toBe(400);
  });

  it("shows a child_note card as a child_note item", async () => {
    const { agentId, thread: main } = await agentThread();
    const space = await w.spaceRef(spaceId());
    const child = await w.engine.threads.create(space, agentId, { origin: "child", parentThreadId: main.id, title: "Child" });
    const note = {
      kind: "child_note",
      entries: [
        { childId: "00000000-0000-4000-8000-0000000000aa", childThreadId: child.threadId, agentId, title: "Child", state: "reported", summary: "Done." },
      ],
    };
    w.harness.script(fakeScripts.reply("Noted"));
    const sent = await w.engine.threads.send(space, main.id, {
      text: "A child reported.",
      origin: { kind: "delegation", parentRunId: "00000000-0000-4000-8000-000000000001" },
      card: note,
    });
    if (sent.kind !== "started") throw new Error("not started");
    await finished(sent.runId);
    // A card that does not parse stays a message.
    w.harness.script(fakeScripts.reply("Noted too"));
    const bad = await w.engine.threads.send(space, main.id, {
      text: "Broken note.",
      origin: { kind: "delegation", parentRunId: "00000000-0000-4000-8000-000000000001" },
      card: { kind: "child_note", entries: [] },
    });
    if (bad.kind !== "started") throw new Error("not started");
    await finished(bad.runId);
    const page = (await call("GET", `/api/threads/${main.id}/messages`)).json<{ items: { kind: string; id: string; text?: string; note?: unknown }[] }>();
    // It names the run it woke, so the lead's answer is drawn under the card.
    expect(page.items.find((i) => i.id === sent.messageId)).toMatchObject({ kind: "child_note", text: "A child reported.", note, runId: sent.runId });
    expect(page.items.find((i) => i.id === bad.messageId)).toMatchObject({ kind: "message" });
    // The child chat is not in the sidebar and its DTO says it is a child.
    const c = threadSchema.parse((await call("GET", `/api/threads/${child.threadId}`)).json());
    expect(c).toMatchObject({ origin: "child", parentThreadId: main.id, isDefault: false, child: null });
    expect((await call("GET", "/api/threads")).json<{ items: ThreadDto[] }>().items.some((x) => x.id === child.threadId)).toBe(false);
  });
});
