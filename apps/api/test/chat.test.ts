// Chat through the API with the fake harness: a round trip, the SSE log with replay and resume,
// pictures, the unsaved-work loop on `/new`, and an approval decided twice.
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

import { SKIP_MESSAGE, dbReachable, frames, posted, startWorld, until } from "./support/world.js";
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
    expect(f.map((x) => x.id)).toEqual(f.map((_, i) => i + 1));
    expect(f[0]).toMatchObject({ event: "run.status", data: { status: "queued" } });
    expect(f.at(-1)).toMatchObject({ event: "run.status", data: { status: "succeeded" } });
    expect(f.filter((x) => x.event === "text.delta").map((x) => (x.data as { text: string }).text).join("")).toBe("Hello from the fake harness");

    // Resume: `?after=` and `Last-Event-ID` give exactly the rest.
    const cut = 2;
    const after = frames((await w.app.inject({ method: "GET", url: `/api/runs/${run!.id}/events?space=${space}&after=${cut}`, headers: { cookie } })).body);
    expect(after).toEqual(f.slice(cut));
    const byHeader = frames(
      (await w.app.inject({ method: "GET", url: `/api/runs/${run!.id}/events?space=${space}`, headers: { cookie, "last-event-id": String(cut) } })).body,
    );
    expect(byHeader).toEqual(f.slice(cut));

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

  it("never serves a picture through a symbolic link the agent could have planted", async () => {
    const { thread } = await agentThread();
    const upload = async () =>
      attachmentSchema.parse(
        (
          await call("POST", `/api/threads/${thread.id}/attachments`, {
            name: "dot.png",
            mediaType: "image/png",
            dataUrl: `data:image/png;base64,${PNG.toString("base64")}`,
          })
        ).json(),
      );
    const dirOf = (id: string): string => {
      const hit = readdirSync(w.dataDir, { recursive: true, withFileTypes: true }).find(
        (d) => d.isDirectory() && d.name === id && d.parentPath.endsWith(path.join(".polvo", "attachments")),
      );
      if (!hit) throw new Error("attachment folder not found");
      return path.join(hit.parentPath, hit.name);
    };
    // Something only the host may read, outside the checkout.
    const secretFile = path.join(w.dataDir, "host-only.png");
    writeFileSync(secretFile, "not for the browser");

    // The file itself replaced by a link.
    const a = await upload();
    const fileA = path.join(dirOf(a.id), readdirSync(dirOf(a.id))[0]!);
    rmSync(fileA);
    symlinkSync(secretFile, fileA);
    const viaFile = await w.app.inject({ method: "GET", url: a.url, headers: { cookie } });
    expect(viaFile.statusCode).toBe(404);
    expect(viaFile.body).not.toContain("not for the browser");

    // The attachment's folder replaced by a link to a folder holding the secret.
    const b = await upload();
    const dirB = dirOf(b.id);
    const elsewhere = path.join(w.dataDir, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(path.join(elsewhere, readdirSync(dirB)[0]!), "not for the browser");
    rmSync(dirB, { recursive: true });
    symlinkSync(elsewhere, dirB);
    const viaDir = await w.app.inject({ method: "GET", url: b.url, headers: { cookie } });
    expect(viaDir.statusCode).toBe(404);
    expect(viaDir.body).not.toContain("not for the browser");
  });

  it("takes a picture, sends it with a message and serves it back", async () => {
    const { thread } = await agentThread();
    const up = await call("POST", `/api/threads/${thread.id}/attachments`, {
      name: "dot.png",
      mediaType: "image/png",
      dataUrl: `data:image/png;base64,${PNG.toString("base64")}`,
    });
    expect(up.statusCode).toBe(201);
    const att = attachmentSchema.parse(up.json());
    expect(att).toMatchObject({ name: "dot.png", mediaType: "image/png", sizeBytes: PNG.length, width: 1, height: 1 });

    const wrong = await call("POST", `/api/threads/${thread.id}/attachments`, { name: "x.png", mediaType: "image/png", dataUrl: "data:image/png;base64," });
    expect(wrong.statusCode).toBe(400);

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
    const first = messageCreateResult.parse((await call("POST", `/api/threads/${thread.id}/messages`, { text: "Go" })).json());
    const queued = messageCreateResult.parse((await call("POST", `/api/threads/${thread.id}/messages`, { text: "And then this" })).json());
    expect(queued.run).toBeNull();
    expect(queued.message.status).toBe("queued");
    const del = await call("DELETE", `/api/threads/${thread.id}/messages/${queued.message.id}`);
    expect(del.statusCode).toBe(204);
    const sentAlready = await call("DELETE", `/api/threads/${thread.id}/messages/${first.message.id}`);
    expect(sentAlready.statusCode).toBe(409);

    // /new while busy: 409 with the run.
    const busy = await call("POST", `/api/threads/${thread.id}/reset`, { mode: "clear" });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ error: { details: { reason: "busy" } } });

    const stopped = await call("POST", `/api/runs/${first.run!.id}/cancel`);
    expect(stopped.statusCode).toBe(200);
    await finished(first.run!.id);
    expect(runSchema.parse((await call("GET", `/api/runs/${first.run!.id}`)).json()).status).toBe("cancelled");
  });
});
