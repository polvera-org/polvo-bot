// An agent sends files to its chat (#717): `send_files` copies files from the run's own folders
// (working folder, extra folders, memory, shared) into the host's store, records them, and puts
// one card in the chat; the chat's routes serve them inline (pictures) or as a download, and the
// Files view reads them, each only through its own chat in the caller's space.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import path from "node:path";

import { appendRunEvents, getAttachment, getRun, getSession, insertAttachments, listAudit, listThreadAttachments, upsertSessionWorkspace } from "@polvo/db";
import type { HostToolContext, RunScope } from "@polvo/engine";
import { fakeScripts } from "@polvo/kernel/testing";
import { CHAT_FILE_TEXT_MAX_BYTES, chatFileSchema, isTerminalRunState, messageCreateResult, runSchema, spaceSchema, workspaceSchema } from "@polvo/shared";
import type { RunEvent } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sendFilesTool, type AttachmentsDeps } from "../src/attachments/index.js";
import { storedCardIds } from "../src/attachments/publish.js";
import { attachmentDisposition } from "../src/attachments/serve.js";
import { PREVIEW_CSP } from "../src/http/preview-headers.js";
import { SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** A 1x1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from([0xe2, 0xe3, 0xcf, 0xd3, 0x00, 0x0a])]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]);
const KEY = `sk-ant-api03-${"x".repeat(40)}`;

type Card = { kind: "files"; files: { id: string; name: string; mediaType: string; sizeBytes: number }[] };

describe.skipIf(!reachable)("send_files", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let threadId: string;
  let otherThreadId: string;
  /** The chat's working folder (a scratch chat's own), its agent's memory folder and the shared folder. */
  let work: string;
  let memory: string;
  let shared: string;
  const get = (url: string, o: { cookie?: string; space?: string } = { cookie, space }) => w.call("GET", url, o);

  /** Runs one turn in `thread` that calls `send_files` with `files`; answers the run and the tool's payload. */
  const send = async (files: { path: string; name?: string }[], thread = threadId) => {
    w.harness.script(fakeScripts.appTool("send_files", { files }, "Sent"));
    const before = w.harness.toolResults.length;
    const sent = messageCreateResult.parse(
      (await w.call("POST", `/api/threads/${thread}/messages`, { cookie, space, body: { text: "Send them" } })).json(),
    );
    const runId = sent.run!.id;
    await until(async () => isTerminalRunState(runSchema.parse((await get(`/api/runs/${runId}`)).json()).status), "run");
    await w.engine.idle();
    const result = w.harness.toolResults[before]!;
    return { runId, result };
  };
  const cardsOf = async (runId: string): Promise<Card[]> => {
    const events = (await w.engine.hub.read(await w.spaceRef(space), runId)) as unknown as RunEvent[];
    return events.flatMap((e) => (e.type === "card" && e.card.kind === "files" ? [e.card] : []));
  };
  const fileUrl = (id: string, thread = threadId) => `/api/threads/${thread}/attachments/${id}`;
  const stored = async () => listThreadAttachments(await w.spaceRef(space), threadId);
  const storeDir = async () => {
    const ref = await w.spaceRef(space);
    return path.join(w.dataDir, "attachments", ref.schemaName.slice("space_".length), threadId);
  };

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    const a = await w.call("POST", "/api/agents", { cookie, space, body: { name: "Courier", harness: "fake", model: "fake-1" } });
    const agentId = a.json<{ id: string }>().id;
    const ref = await w.spaceRef(space);
    threadId = (await w.engine.threads.create(ref, agentId, { workspaceId: null, title: "Files" })).threadId;
    otherThreadId = (await w.engine.threads.create(ref, agentId, { workspaceId: null, title: "Other" })).threadId;
    // A first turn makes the chat's folder and the agent's memory.
    w.harness.script(fakeScripts.reply("Ready"));
    const first = messageCreateResult.parse(
      (await w.call("POST", `/api/threads/${threadId}/messages`, { cookie, space, body: { text: "Hi" } })).json(),
    );
    await until(async () => isTerminalRunState(runSchema.parse((await get(`/api/runs/${first.run!.id}`)).json()).status), "run");
    await w.engine.idle();
    const run = await getRun(ref, first.run!.id);
    work = (await getSession(ref, run!.sessionId))!.checkoutPath!;
    const hex = ref.schemaName.slice("space_".length);
    memory = path.join(w.dataDir, "memory", hex, "courier");
    shared = path.join(w.dataDir, "memory", hex, "_shared");
    for (const d of [path.join(work, "out"), memory, shared]) mkdirSync(d, { recursive: true });
    writeFileSync(path.join(work, "out", "page.html"), `<!doctype html><p>Report</p><!-- ${KEY} -->`);
    writeFileSync(path.join(work, "out", "chart.png"), PNG);
    writeFileSync(path.join(memory, "brief.pdf"), PDF);
    writeFileSync(path.join(shared, "bundle.zip"), ZIP);
  });
  afterAll(async () => {
    await w?.close();
  });

  it("sends files from the working, memory and shared folders in one call, as one card", async () => {
    const { runId, result } = await send([
      { path: "out/page.html" },
      { path: path.join(memory, "brief.pdf"), name: "Brief – March.pdf" },
      { path: ".polvo/memory/_shared/bundle.zip" },
    ]);
    expect(result.ok).toBe(true);
    const out = result.payload as { files: { id: string; name: string; bytes: number }[] };
    expect(out.files.map((f) => [f.name, f.bytes])).toEqual([
      ["page.html", Buffer.byteLength(`<!doctype html><p>Report</p><!-- ${KEY} -->`)],
      ["Brief – March.pdf", PDF.length],
      ["bundle.zip", ZIP.length],
    ]);
    const cards = await cardsOf(runId);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.files.map((f) => [f.name, f.mediaType])).toEqual([
      ["page.html", "text/html"],
      ["Brief – March.pdf", "application/pdf"],
      ["bundle.zip", "application/octet-stream"],
    ]);
    const ref = await w.spaceRef(space);
    const rows = await Promise.all(out.files.map((f) => getAttachment(ref, threadId, f.id)));
    expect(rows.map((r) => [r?.origin, r?.sourceRoot, r?.sourcePath, r?.runId])).toEqual([
      ["agent", "workdir", "out/page.html", runId],
      ["agent", "memory", "brief.pdf", runId],
      ["agent", "shared", "bundle.zip", runId],
    ]);
    const audit = await listAudit(ref, { action: "attachments.sent" });
    expect(audit[0]).toMatchObject({ target: threadId, actorKind: "agent", detail: { runId } });

    // Each downloads byte for byte on request, with its shown name and no way to render.
    const [html, pdf, zip] = out.files;
    for (const [f, bytes] of [
      [html!, Buffer.from(`<!doctype html><p>Report</p><!-- ${KEY} -->`)],
      [pdf!, PDF],
      [zip!, ZIP],
    ] as const) {
      const res = await get(`${fileUrl(f.id)}?download=1`);
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toBe("application/octet-stream");
      expect(res.headers["content-disposition"]).toBe(attachmentDisposition(f.name));
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["content-security-policy"]).toBe(PREVIEW_CSP.download);
      expect(res.rawPayload.equals(bytes)).toBe(true);
    }
    // Without `download`, a type with no preview is still a download.
    const plain = await get(fileUrl(zip!.id));
    expect(plain.headers["content-type"]).toBe("application/octet-stream");
    expect(plain.headers["content-disposition"]).toBe(attachmentDisposition(zip!.name));
    expect(plain.headers["content-security-policy"]).toBe(PREVIEW_CSP.download);
    // A page is served for its preview as the Files view's redacted text, sandboxed, framed only by the app.
    const page = await get(fileUrl(html!.id));
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(page.headers["content-security-policy"]).toBe(PREVIEW_CSP.html);
    expect(page.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(page.headers["x-content-type-options"]).toBe("nosniff");
    expect(page.headers["content-disposition"]).toBeUndefined();
    expect(page.rawPayload.toString()).toContain("<p>Report</p>");
    expect(page.rawPayload.toString()).not.toContain(KEY);
    // A PDF is served inline under its name for the browser's own viewer.
    const doc = await get(fileUrl(pdf!.id));
    expect(doc.headers["content-type"]).toBe("application/pdf");
    expect(doc.headers["content-security-policy"]).toBe(PREVIEW_CSP.pdf);
    expect(doc.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(doc.headers["content-disposition"]).toBe(`inline; filename*=UTF-8''${encodeURIComponent(pdf!.name)}`);
    expect(doc.rawPayload.equals(PDF)).toBe(true);
    // A download is the original bytes; the Files view of the page redacts.
    const raw = await get(`${fileUrl(html!.id)}?download=1`);
    const view = chatFileSchema.parse((await get(`${fileUrl(html!.id)}/file`)).json());
    expect(view).toMatchObject({ id: html!.id, threadId, name: "page.html", mediaType: "text/html", origin: "agent" });
    expect(view.content.kind).toBe("text");
    expect(view.content.kind === "text" && view.content.text).toContain("<p>Report</p>");
    expect(view.content.kind === "text" && view.content.text).not.toContain(KEY);
    expect(chatFileSchema.parse((await get(`${fileUrl(pdf!.id)}/file`)).json()).content).toEqual({ kind: "pdf" });
    expect(chatFileSchema.parse((await get(`${fileUrl(zip!.id)}/file`)).json()).content).toEqual({ kind: "binary" });
    // An unchanged file is a 304 on its etag.
    const etag = String(raw.headers.etag);
    expect((await w.call("GET", `${fileUrl(zip!.id)}`, { cookie, space, headers: { "if-none-match": etag } })).statusCode).toBe(200);
    expect((await w.call("GET", `${fileUrl(html!.id)}?download=1`, { cookie, space, headers: { "if-none-match": etag } })).statusCode).toBe(304);
    // The page's preview has its own etag: of what it serves, never of the stored bytes.
    const pageTag = String(page.headers.etag);
    expect(pageTag).not.toBe(etag);
    expect((await w.call("GET", fileUrl(html!.id), { cookie, space, headers: { "if-none-match": pageTag } })).statusCode).toBe(304);
    expect((await w.call("GET", fileUrl(html!.id), { cookie, space, headers: { "if-none-match": etag } })).statusCode).toBe(200);
  });

  it("downloads a page too big for its preview", async () => {
    const big = `<!doctype html><p>${"x".repeat(CHAT_FILE_TEXT_MAX_BYTES)}</p>`;
    writeFileSync(path.join(work, "out", "big.html"), big);
    const { result } = await send([{ path: "out/big.html" }]);
    const id = (result.payload as { files: { id: string }[] }).files[0]!.id;
    const res = await get(fileUrl(id));
    expect(res.headers["content-type"]).toBe("application/octet-stream");
    expect(res.headers["content-disposition"]).toBe(attachmentDisposition("big.html"));
    expect(res.headers["content-security-policy"]).toBe(PREVIEW_CSP.download);
    expect(res.rawPayload.length).toBe(Buffer.byteLength(big));
    expect(chatFileSchema.parse((await get(`${fileUrl(id)}/file`)).json()).content).toEqual({ kind: "too_large", limit: CHAT_FILE_TEXT_MAX_BYTES });
    rmSync(path.join(work, "out", "big.html"));
  });

  it("shows a picture inline and downloads it on request; the copy outlives its source", async () => {
    const { result } = await send([{ path: "out/chart.png" }]);
    const id = (result.payload as { files: { id: string }[] }).files[0]!.id;
    rmSync(path.join(work, "out", "chart.png"));
    const inline = await get(fileUrl(id));
    expect(inline.headers["content-type"]).toBe("image/png");
    expect(inline.headers["content-disposition"]).toBeUndefined();
    expect(inline.rawPayload.equals(PNG)).toBe(true);
    const down = await get(`${fileUrl(id)}?download=1`);
    expect(down.headers["content-type"]).toBe("application/octet-stream");
    expect(down.headers["content-disposition"]).toBe(attachmentDisposition("chart.png"));
    expect(chatFileSchema.parse((await get(`${fileUrl(id)}/file`)).json()).content).toEqual({ kind: "image", mime: "image/png" });
    writeFileSync(path.join(work, "out", "chart.png"), PNG);
  });

  it("sends from an extra folder's checkout of the run's session", async () => {
    const made = await w.call("POST", "/api/workspaces", { cookie, space, body: { name: "Extra", source: { kind: "path", path: w.gitRepo() } } });
    const ws = workspaceSchema.parse(made.json());
    const ref = await w.spaceRef(space);
    const extra = path.join(w.dataDir, "checkouts", "extras", "send-extra");
    mkdirSync(extra, { recursive: true });
    writeFileSync(path.join(extra, "data.csv"), "a,b\n1,2\n");
    const { runId: probe } = await send([{ path: "out/chart.png" }]);
    const sessionId = (await getRun(ref, probe))!.sessionId;
    await upsertSessionWorkspace(ref, {
      sessionId,
      workspaceId: ws.id,
      slug: "send-extra",
      branch: "agent/send-extra",
      baseSha: "0".repeat(40),
      checkoutPath: extra,
    });
    const { runId, result } = await send([{ path: path.join(extra, "data.csv") }]);
    expect(result.ok).toBe(true);
    const id = (result.payload as { files: { id: string }[] }).files[0]!.id;
    expect(await getAttachment(ref, threadId, id)).toMatchObject({ sourceRoot: "folder", sourcePath: "data.csv", mediaType: "text/plain", runId });
  });

  it("refuses a file outside the run's folders, a link, a secret, a pipe, a missing or too large file, and then stores nothing", async () => {
    const outside = path.join(w.dataDir, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(outside, "secret.txt"), "host's");
    symlinkSync(path.join(outside, "secret.txt"), path.join(work, "out", "link.txt"));
    symlinkSync(outside, path.join(work, "out", "swapped"));
    writeFileSync(path.join(work, "out", ".env"), "KEY=1");
    writeFileSync(path.join(work, "out", "id_rsa"), "key");
    execFileSync("mkfifo", [path.join(work, "out", "pipe")]);
    writeFileSync(path.join(work, "out", "huge.bin"), "");
    truncateSync(path.join(work, "out", "huge.bin"), 50_000_001);
    const before = (await stored()).length;
    const dirBefore = readdirSync(await storeDir()).length;
    const cases: [string, RegExp][] = [
      [path.join(outside, "secret.txt"), /not in your working folder/],
      ["../../outside/secret.txt", /not in your working folder/],
      ["out/link.txt", /is a link/],
      ["out/swapped/secret.txt", /not in your working folder/],
      ["out/.env", /secret file/],
      ["out/id_rsa", /secret file/],
      [".git/config", /secret file/],
      ["out/pipe", /not a file/],
      ["out/nothing.txt", /does not exist/],
      ["out", /not a file/],
      ["out/huge.bin", /larger than 50 MB/],
    ];
    for (const [p, why] of cases) {
      // One bad file among good ones refuses the whole call.
      const { runId, result } = await send([{ path: "out/page.html" }, { path: p }]);
      expect(result.ok, p).toBe(false);
      expect(JSON.stringify(result.payload ?? result.response), p).toMatch(why);
      expect(await cardsOf(runId), p).toEqual([]);
    }
    expect((await stored()).length).toBe(before);
    expect(readdirSync(await storeDir())).toHaveLength(dirBefore);
  });

  it("gives the same file sent twice in one run the same attachment, and no second card", async () => {
    w.harness.script([
      ...fakeScripts.appTool("send_files", { files: [{ path: "out/page.html" }] }, "One").slice(0, 2),
      ...fakeScripts.appTool("send_files", { files: [{ path: "out/page.html" }] }, "Two").slice(1),
    ]);
    const before = w.harness.toolResults.length;
    const sent = messageCreateResult.parse(
      (await w.call("POST", `/api/threads/${threadId}/messages`, { cookie, space, body: { text: "Twice" } })).json(),
    );
    const runId = sent.run!.id;
    await until(async () => isTerminalRunState(runSchema.parse((await get(`/api/runs/${runId}`)).json()).status), "run");
    await w.engine.idle();
    const [a, b] = w.harness.toolResults.slice(before) as { payload: { files: { id: string }[] } }[];
    expect(a!.payload.files[0]!.id).toBe(b!.payload.files[0]!.id);
    expect(await cardsOf(runId)).toHaveLength(1);
    const ids = new Set(readdirSync(await storeDir()));
    expect(ids.has(a!.payload.files[0]!.id)).toBe(true);
    expect([...ids].filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("serves a file only through its own chat, in a space the caller belongs to", async () => {
    const { result } = await send([{ path: "out/page.html", name: "access.html" }]);
    const id = (result.payload as { files: { id: string }[] }).files[0]!.id;
    expect((await get(fileUrl(id, otherThreadId))).statusCode).toBe(404);
    expect((await get(`${fileUrl(id, otherThreadId)}/file`)).statusCode).toBe(404);
    expect((await get(fileUrl(id))).statusCode).toBe(200);
    // Signed out, or in no space of the caller's: refused before any file is read.
    expect((await w.call("GET", fileUrl(id), { space })).statusCode).toBe(401);
    // Another space of the same owner: the chat is not there.
    const created = await w.call("POST", "/api/spaces", { cookie, body: { name: "Elsewhere" } });
    const other = spaceSchema.parse(created.json()).id;
    expect((await w.call("GET", fileUrl(id), { cookie, space: other })).statusCode).toBe(404);
    expect((await w.call("GET", `${fileUrl(id)}?space=${other}`, { cookie })).statusCode).toBe(404);
    expect((await w.call("GET", `${fileUrl(id)}/file`, { cookie, space: other })).statusCode).toBe(404);
    // Someone who is no member of this space.
    const stranger = await w.setup({ email: "stranger@test.invalid" }).catch(() => null);
    if (stranger) {
      expect((await w.call("GET", fileUrl(id), { cookie: stranger.cookie, space })).statusCode).toBe(403);
      expect((await w.call("GET", `${fileUrl(id)}?space=${space}`, { cookie: stranger.cookie })).statusCode).toBe(403);
      expect((await w.call("GET", `${fileUrl(id)}/file`, { cookie: stranger.cookie, space })).statusCode).toBe(403);
    }
    // The query's space works only for a GET a browser makes without headers.
    expect((await w.call("GET", `${fileUrl(id)}?space=${space}`, { cookie })).statusCode).toBe(200);
    // A file the store lost is not found, never another file.
    rmSync(path.join(await storeDir(), id));
    expect((await get(fileUrl(id))).statusCode).toBe(404);
    expect((await get(`${fileUrl(id)}/file`)).statusCode).toBe(404);
  });

  /** A finished run of the files chat, to call the tool as (each run has its own dedupe). */
  const newRun = async () => {
    w.harness.script(fakeScripts.reply("Ready"));
    const sent = messageCreateResult.parse(
      (await w.call("POST", `/api/threads/${threadId}/messages`, { cookie, space, body: { text: "Hi" } })).json(),
    );
    const runId = sent.run!.id;
    await until(async () => isTerminalRunState(runSchema.parse((await get(`/api/runs/${runId}`)).json()).status), "run");
    await w.engine.idle();
    return runId;
  };
  /**
   * `send_files` built with `over`, called as `runId` from the chat's folder. Its log stores a card
   * in the run's real events unless `drop` says to lose it (a log that failed to store).
   */
  const direct = async (runId: string, over: Partial<AttachmentsDeps> = {}, o: { drop?: boolean } = {}) => {
    const ref = await w.spaceRef(space);
    const run = (await getRun(ref, runId))!;
    const agent = (await w.call("GET", "/api/agents", { cookie, space })).json<{ items: { id: string; name: string }[] }>().items.find((a) => a.name === "Courier")!;
    let seq = (await w.engine.hub.read(ref, runId)).at(-1)?.seq ?? 0;
    const pending: Record<string, unknown>[] = [];
    const log = {
      append: (body: Record<string, unknown>) => void pending.push(body),
      flush: async () => {
        const rows = pending.splice(0).map(({ type, ...data }) => ({ seq: ++seq, type: String(type), data: { ...data, at: new Date().toISOString() } }));
        if (!o.drop && rows.length) await appendRunEvents(ref, runId, rows);
      },
    };
    const scope = {
      space: ref,
      rt: { hex: ref.schemaName.slice("space_".length) },
      runId,
      sessionId: run.sessionId,
      threadId,
      agentId: agent.id,
      workdir: work,
      untrusted: false,
      log,
    } as unknown as RunScope;
    const tool = sendFilesTool({ dataDir: w.dataDir, log: { info() {}, warn() {} } as never, ...over });
    return (files: { path: string; name?: string }[], toolCallId = "c1") =>
      tool.call({ files }, { scope, toolCallId, signal: new AbortController().signal });
  };
  const cardIds = async (runId: string) => [...(await storedCardIds(await w.spaceRef(space), runId))].sort();
  const cardCount = async (runId: string) => (await cardsOf(runId)).length;
  const rowsOf = async (runId: string) => (await stored()).filter((r) => r.runId === runId);

  it("keeps no row and no copy when the batch's rows fail, a later row included", async () => {
    const runId = await newRun();
    const dirBefore = readdirSync(await storeDir()).sort();
    // The second row breaks a check inside the same transaction as the first.
    const breaksSecond: AttachmentsDeps["insert"] = (s, inputs) => insertAttachments(s, inputs.map((x, i) => (i === 1 ? { ...x, name: "" } : x)));
    const call = await direct(runId, { insert: breaksSecond });
    await expect(call([{ path: "out/page.html" }, { path: "out/chart.png" }])).rejects.toThrow();
    expect(await rowsOf(runId)).toEqual([]);
    expect(readdirSync(await storeDir()).sort()).toEqual(dirBefore);
    expect(await cardCount(runId)).toBe(0);
    // Copies of rows an earlier call committed are never touched by a failing later one.
    const ok = await (await direct(runId))([{ path: "out/page.html" }]);
    const id = (ok as { output: { files: { id: string }[] } }).output.files[0]!.id;
    await expect(call([{ path: "out/page.html" }, { path: "out/chart.png" }])).rejects.toThrow();
    expect(existsSync(path.join(await storeDir(), id))).toBe(true);
    expect((await get(`${fileUrl(id)}?download=1`)).statusCode).toBe(200);
  });

  it("publishes the card a failed try missed on the next try, once", async () => {
    const runId = await newRun();
    const lost = await (await direct(runId, {}, { drop: true }))([{ path: "out/page.html" }, { path: "out/chart.png" }]);
    expect(lost).toMatchObject({ ok: false, status: "error", message: expect.stringMatching(/Send the same files again/) });
    const rows = await rowsOf(runId);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.cardedAt === null)).toBe(true);
    expect(await cardCount(runId)).toBe(0);
    const call = await direct(runId);
    const again = await call([{ path: "out/page.html" }, { path: "out/chart.png" }]);
    expect(again).toMatchObject({ ok: true });
    expect(await cardIds(runId)).toEqual(rows.map((r) => r.id).sort());
    expect((await rowsOf(runId)).every((r) => r.cardedAt !== null)).toBe(true);
    // A third try of the same files: the same attachments, no new card.
    expect(await call([{ path: "out/page.html" }, { path: "out/chart.png" }])).toMatchObject({ ok: true });
    expect(await cardCount(runId)).toBe(1);
  });

  it("adds no second card when the card was stored but its mark failed", async () => {
    const runId = await newRun();
    const failMark: AttachmentsDeps["markCarded"] = () => Promise.reject(new Error("db went away"));
    const first = await (await direct(runId, { markCarded: failMark }))([{ path: "out/page.html" }]);
    expect(first).toMatchObject({ ok: false, status: "error" });
    expect(await cardCount(runId)).toBe(1);
    expect((await rowsOf(runId))[0]!.cardedAt).toBeNull();
    expect(await (await direct(runId))([{ path: "out/page.html" }])).toMatchObject({ ok: true });
    expect(await cardCount(runId)).toBe(1);
    expect((await rowsOf(runId))[0]!.cardedAt).not.toBeNull();
  });

  it("publishes only what is missing: a retry with one new file shows one card for it alone", async () => {
    const runId = await newRun();
    await (await direct(runId, {}, { drop: true }))([{ path: "out/page.html" }]);
    const call = await direct(runId);
    expect(await call([{ path: "out/page.html" }, { path: "out/chart.png" }])).toMatchObject({ ok: true });
    expect(await cardCount(runId)).toBe(1);
    expect(await call([{ path: "out/page.html" }, { path: "out/chart.png" }, { path: path.join(shared, "bundle.zip") }])).toMatchObject({ ok: true });
    const cards = await cardsOf(runId);
    expect(cards.map((c) => c.files.map((f) => f.name))).toEqual([["page.html", "chart.png"], ["bundle.zip"]]);
  });

  it("gives parallel sends of the same files in one run one card", async () => {
    const runId = await newRun();
    // The first reads of the stored cards wait for each other (or 300 ms): without one call at a
    // time, all three would see no card and each would add its own.
    let arrived = 0;
    let release: () => void = () => undefined;
    const together = new Promise<void>((ok) => (release = ok));
    const slowRead: AttachmentsDeps["storedCardIds"] = async (sp, r) => {
      if (++arrived <= 3) {
        if (arrived === 3) release();
        await Promise.race([together, new Promise((ok) => setTimeout(ok, 300))]);
      }
      return storedCardIds(sp, r);
    };
    const call = await direct(runId, { storedCardIds: slowRead });
    const all = await Promise.all([1, 2, 3].map((i) => call([{ path: "out/page.html" }, { path: "out/chart.png" }], `c${i}`)));
    expect(all.every((r) => r.ok)).toBe(true);
    expect(await rowsOf(runId)).toHaveLength(2);
    expect(await cardCount(runId)).toBe(1);
  });

  it("goes with its chat", async () => {
    const ref = await w.spaceRef(space);
    const agentId = (await w.call("GET", "/api/agents", { cookie, space })).json<{ items: { id: string; name: string }[] }>().items.find((a) => a.name === "Courier")!.id;
    const gone = (await w.engine.threads.create(ref, agentId, { workspaceId: null, title: "Gone" })).threadId;
    w.harness.script(fakeScripts.reply("Ready"));
    const first = messageCreateResult.parse((await w.call("POST", `/api/threads/${gone}/messages`, { cookie, space, body: { text: "Hi" } })).json());
    await until(async () => isTerminalRunState(runSchema.parse((await get(`/api/runs/${first.run!.id}`)).json()).status), "run");
    await w.engine.idle();
    const goneWork = (await getSession(ref, (await getRun(ref, first.run!.id))!.sessionId))!.checkoutPath!;
    writeFileSync(path.join(goneWork, "note.txt"), "bye");
    const { result } = await send([{ path: "note.txt" }], gone);
    const id = (result.payload as { files: { id: string }[] }).files[0]!.id;
    const dir = path.join(w.dataDir, "attachments", ref.schemaName.slice("space_".length), gone);
    expect(existsSync(path.join(dir, id))).toBe(true);
    expect((await w.call("DELETE", `/api/threads/${gone}`, { cookie, space })).statusCode).toBeLessThan(300);
    expect(existsSync(dir)).toBe(false);
    expect(await getAttachment(ref, gone, id)).toBeNull();
  });
});

describe("send_files availability", () => {
  const tool = sendFilesTool({ dataDir: "/nonexistent", log: { info() {} } as never });
  const scope = (o: Partial<RunScope>) => ({ threadId: "t", untrusted: false, ...o }) as RunScope;
  it("is offered to a run with a chat, never to an untrusted run or one without a chat", async () => {
    expect(await tool.available!(scope({}))).toBe(true);
    expect(await tool.available!(scope({ untrusted: true }))).toBe(false);
    expect(await tool.available!(scope({ threadId: null }))).toBe(false);
    const refused = await tool.call({ files: [{ path: "a" }] }, { scope: scope({ threadId: null }) } as unknown as HostToolContext);
    expect(refused).toMatchObject({ ok: false, status: "refused" });
  });
});
