// Chat uploads of any type (#718): multipart into the host's store, at most 50,000,000 bytes, the
// original bytes in the agent's folder by path, an unsent upload taken back, and pictures as before.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

import { MAX_ATTACHMENT_BYTES } from "@polvo/base";
import { getAttachment, listThreadSegments } from "@polvo/db";
import { fakeScripts } from "@polvo/kernel/testing";
import { attachmentSchema, isTerminalRunState, messageCreateResult, runSchema, threadSchema } from "@polvo/shared";
import type { ThreadDto } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { attachmentsDirOf } from "../src/attachments/index.js";
import { PREVIEW_CSP } from "../src/http/preview-headers.js";
import { multipartFile } from "./support/multipart.js";
import { ORIGIN, SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** A 1x1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

describe.skipIf(!reachable)("chat uploads", () => {
  let w: World;
  let cookie: string;
  let space: string;
  const call = (method: "GET" | "POST" | "DELETE", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });
  const upload = (threadId: string, name: string, data: Buffer, type?: string, headers: Record<string, string> = {}) => {
    const form = multipartFile(name, data, type);
    return w.app.inject({
      method: "POST",
      url: `/api/threads/${threadId}/attachments`,
      headers: { origin: ORIGIN, cookie, "x-space-id": space, ...form.headers, ...headers },
      payload: form.payload,
    });
  };

  async function agentThread(): Promise<ThreadDto> {
    const a = await call("POST", "/api/agents", { name: `Agent ${Math.random().toString(36).slice(2, 7)}`, harness: "fake", model: "fake-1" });
    expect(a.statusCode).toBe(201);
    const ref = await w.engine.threads.open(await w.spaceRef(space), a.json<{ id: string }>().id);
    return threadSchema.parse((await call("GET", `/api/threads/${ref.threadId}`)).json());
  }
  async function finished(runId: string) {
    await until(async () => isTerminalRunState(runSchema.parse((await call("GET", `/api/runs/${runId}`)).json()).status), `run ${runId}`);
    await w.engine.idle();
  }
  const storeDir = async (threadId: string) => attachmentsDirOf(w.dataDir, await w.spaceRef(space), threadId);
  const checkoutOf = async (threadId: string) => {
    const segs = await listThreadSegments(await w.spaceRef(space), threadId);
    const p = segs.at(-1)?.checkoutPath;
    if (!p) throw new Error("no checkout");
    return p;
  };

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("takes an arbitrary binary without extension or declared type and gives the agent its exact bytes by path", async () => {
    const thread = await agentThread();
    const blob = Buffer.concat([Buffer.from([0x00, 0xff, 0xfe, 0x00]), randomBytes(200_000)]);
    const up = await upload(thread.id, "dump", blob);
    expect(up.statusCode, up.body).toBe(201);
    const att = attachmentSchema.parse(up.json());
    expect(att).toMatchObject({ name: "dump", mediaType: "application/octet-stream", sizeBytes: blob.length, preview: "none", width: null, height: null });
    const row = await getAttachment(await w.spaceRef(space), thread.id, att.id);
    expect(row).toMatchObject({ origin: "upload", bytes: blob.length, sha256: sha(blob), messageId: null, runId: null });
    expect(sha(readFileSync(path.join(await storeDir(thread.id), att.id)))).toBe(sha(blob));

    w.harness.script(fakeScripts.reply("Got it"));
    const sent = messageCreateResult.parse((await call("POST", `/api/threads/${thread.id}/messages`, { text: "Here", attachmentIds: [att.id] })).json());
    expect(sent.message.attachments).toEqual([
      { id: att.id, name: "dump", mediaType: "application/octet-stream", sizeBytes: blob.length, url: att.url, width: null, height: null, preview: "none" },
    ]);
    await finished(sent.run!.id);
    const req = w.harness.runs.find((r) => r.runId === sent.run!.id)!;
    expect(req.attachments).toStrictEqual([{ path: `.polvo/attachments/${att.id}/dump`, mime: "application/octet-stream" }]);
    expect(sha(readFileSync(path.join(req.workdir, req.attachments[0]!.path)))).toBe(sha(blob));
    expect(req.prompt).toContain(`.polvo/attachments/${att.id}/dump`);
    expect((await getAttachment(await w.spaceRef(space), thread.id, att.id))?.messageId).toBe(sent.message.id);

    // Served back as a download of the original bytes, under its name.
    const got = await w.app.inject({ method: "GET", url: att.url, headers: { cookie } });
    expect(got.statusCode).toBe(200);
    expect(got.headers["content-type"]).toBe("application/octet-stream");
    expect(got.headers["content-disposition"]).toContain('filename="dump"');
    expect(sha(got.rawPayload)).toBe(sha(blob));
    // The transcript reads the same attachment back.
    const page = await call("GET", `/api/threads/${thread.id}/messages`);
    expect(JSON.stringify(page.json())).toContain(`"sizeBytes":${blob.length}`);
  });

  it("ignores the declared type, keeps the name safe, and accepts an empty file", async () => {
    const thread = await agentThread();
    const html = attachmentSchema.parse((await upload(thread.id, "../../page.html", Buffer.from("<h1>hi</h1>"), "image/png")).json());
    expect(html).toMatchObject({ name: "page.html", mediaType: "text/html", preview: "html" });
    const fake = attachmentSchema.parse((await upload(thread.id, "x.png", Buffer.from("not a picture"), "image/png")).json());
    expect(fake).toMatchObject({ mediaType: "text/plain", preview: "text" });
    const empty = await upload(thread.id, "empty.bin", Buffer.alloc(0), "");
    expect(empty.statusCode, empty.body).toBe(201);
    expect(attachmentSchema.parse(empty.json())).toMatchObject({ sizeBytes: 0, name: "empty.bin" });
    expect(readFileSync(path.join(await checkoutOf(thread.id), ".polvo", "attachments", empty.json<{ id: string }>().id, "empty.bin")).length).toBe(0);
  });

  it("accepts exactly 50,000,000 bytes and refuses one more, keeping nothing", async () => {
    const thread = await agentThread();
    const max = Buffer.alloc(MAX_ATTACHMENT_BYTES, 0xab);
    const ok = await upload(thread.id, "max.bin", max, "application/octet-stream");
    expect(ok.statusCode, ok.body.slice(0, 300)).toBe(201);
    const att = attachmentSchema.parse(ok.json());
    expect(att.sizeBytes).toBe(50_000_000);
    expect(readFileSync(path.join(await storeDir(thread.id), att.id)).length).toBe(50_000_000);

    const before = readdirSync(await storeDir(thread.id)).sort();
    const over = await upload(thread.id, "over.bin", Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 0xab), "application/octet-stream");
    expect(over.statusCode).toBe(400);
    expect(over.json()).toEqual({
      error: { code: "validation_error", message: "That file is larger than 50 MB.", details: { reason: "too_large", limit: 50_000_000 } },
    });
    // No row, no copy, no temp file left behind.
    expect(readdirSync(await storeDir(thread.id)).sort()).toEqual(before);
    const listed = readdirSync(path.join(await checkoutOf(thread.id), ".polvo", "attachments"));
    expect(listed).toEqual([att.id]);
  });

  it("refuses a request whose length is far past the cap before reading it, and a body that is not a form", async () => {
    const thread = await agentThread();
    const big = await upload(thread.id, "x.bin", Buffer.from("x"), undefined, { "content-length": String(MAX_ATTACHMENT_BYTES + 2 * 1024 * 1024) });
    expect(big.statusCode).toBe(400);
    expect(big.json()).toMatchObject({ error: { details: { reason: "too_large" } } });
    const json = await call("POST", `/api/threads/${thread.id}/attachments`, { name: "a.png", mediaType: "image/png", dataUrl: `data:image/png;base64,${PNG.toString("base64")}` });
    expect(json.statusCode).toBe(400);
  });

  it("keeps a picture's size and inline preview", async () => {
    const thread = await agentThread();
    const att = attachmentSchema.parse((await upload(thread.id, "dot.png", PNG, "image/png")).json());
    expect(att).toMatchObject({ name: "dot.png", mediaType: "image/png", sizeBytes: PNG.length, width: 1, height: 1, preview: "image" });
    const img = await w.app.inject({ method: "GET", url: att.url, headers: { cookie } });
    expect(img.headers["content-type"]).toBe("image/png");
    expect(img.rawPayload.equals(PNG)).toBe(true);
  });

  it("previews an uploaded page and PDF like any file in Files (#716): a sandboxed redacted page, a PDF inline", async () => {
    const thread = await agentThread();
    const key = `sk-ant-api03-${"x".repeat(40)}`;
    const source = Buffer.from(`<p>Notes</p><p>${key}</p>`);
    const pdfBytes = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from([0xe2, 0xe3, 0xcf, 0xd3, 0x00, 0x0a])]);
    const html = attachmentSchema.parse((await upload(thread.id, "notes.html", source)).json());
    const pdf = attachmentSchema.parse((await upload(thread.id, "doc.pdf", pdfBytes)).json());
    expect(pdf).toMatchObject({ mediaType: "application/pdf" });

    const page = await w.app.inject({ method: "GET", url: html.url, headers: { cookie } });
    expect(page.statusCode).toBe(200);
    expect(page.headers["content-security-policy"]).toBe(PREVIEW_CSP.html);
    expect(page.headers["content-disposition"]).toBeUndefined();
    expect(page.rawPayload.toString()).toContain("<p>Notes</p>");
    expect(page.rawPayload.toString()).not.toContain(key);
    // Its download is the original bytes, as uploaded.
    const raw = await w.app.inject({ method: "GET", url: `${html.url}${html.url.includes("?") ? "&" : "?"}download=1`, headers: { cookie } });
    expect(raw.headers["content-security-policy"]).toBe(PREVIEW_CSP.download);
    expect(raw.rawPayload.equals(source)).toBe(true);

    const doc = await w.app.inject({ method: "GET", url: pdf.url, headers: { cookie } });
    expect(doc.headers["content-security-policy"]).toBe(PREVIEW_CSP.pdf);
    expect(doc.headers["content-disposition"]).toBe(`inline; filename*=UTF-8''doc.pdf`);
    expect(doc.rawPayload.equals(pdfBytes)).toBe(true);
  });

  it("places the agent's copy again when the chat's folder lost it", async () => {
    const thread = await agentThread();
    const data = randomBytes(4096);
    const att = attachmentSchema.parse((await upload(thread.id, "keep.dat", data)).json());
    const placed = path.join(await checkoutOf(thread.id), ".polvo", "attachments", att.id);
    rmSync(placed, { recursive: true });
    w.harness.script(fakeScripts.reply("Seen"));
    const sent = messageCreateResult.parse((await call("POST", `/api/threads/${thread.id}/messages`, { text: "Look", attachmentIds: [att.id] })).json());
    await finished(sent.run!.id);
    const req = w.harness.runs.find((r) => r.runId === sent.run!.id)!;
    expect(readFileSync(path.join(req.workdir, `.polvo/attachments/${att.id}/keep.dat`)).equals(data)).toBe(true);
  });

  it("takes back an unsent upload, never a sent one, and only through its own chat", async () => {
    const thread = await agentThread();
    const other = await agentThread();
    const a = attachmentSchema.parse((await upload(thread.id, "a.txt", Buffer.from("a"))).json());
    const b = attachmentSchema.parse((await upload(thread.id, "b.txt", Buffer.from("b"))).json());
    expect((await call("DELETE", `/api/threads/${other.id}/attachments/${a.id}`)).statusCode).toBe(404);
    expect((await call("DELETE", `/api/threads/${thread.id}/attachments/${a.id}`)).statusCode).toBe(204);
    expect(existsSync(path.join(await storeDir(thread.id), a.id))).toBe(false);
    expect((await w.app.inject({ method: "GET", url: a.url, headers: { cookie } })).statusCode).toBe(404);
    expect((await call("DELETE", `/api/threads/${thread.id}/attachments/${a.id}`)).statusCode).toBe(404);
    // Gone, so a message naming it is refused.
    expect((await call("POST", `/api/threads/${thread.id}/messages`, { text: "x", attachmentIds: [a.id] })).statusCode).toBe(400);

    w.harness.script(fakeScripts.reply("ok"));
    const sent = messageCreateResult.parse((await call("POST", `/api/threads/${thread.id}/messages`, { text: "b", attachmentIds: [b.id] })).json());
    await finished(sent.run!.id);
    const late = await call("DELETE", `/api/threads/${thread.id}/attachments/${b.id}`);
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ error: { details: { reason: "sent" } } });
    // Another chat cannot send it either.
    expect((await call("POST", `/api/threads/${other.id}/messages`, { text: "x", attachmentIds: [b.id] })).statusCode).toBe(400);
  });
});
