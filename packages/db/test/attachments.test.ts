// A chat's attachments (#717): a row per delivered file, read only through its own chat, one row
// per run for the same bytes and name, gone with its chat, kept (without the run) after the run.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteChatThread,
  deleteStagedAttachment,
  getAttachment,
  insertAttachments,
  markAttachmentsCarded,
  markAttachmentsSent,
  listThreadAttachments,
} from "../src/index.js";
import type { Agent, AttachmentInput, SpaceRef } from "../src/index.js";
import { createAgent } from "../src/repos/agents.js";
import { appendMessage } from "../src/repos/messages.js";
import { createRun } from "../src/repos/runs.js";
import { createThread, ensureCurrentSegment } from "../src/repos/threads.js";
import { sql } from "../src/sql.js";
import type { TenantContext, TestSpaces } from "./helpers.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, withSpaceDb } from "./helpers.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

/** One row through the batch insert. */
const insertAttachment = async (space: SpaceRef, input: AttachmentInput) =>
  (await insertAttachments(space, [input]))[0]!;

describe.skipIf(!reachable)("attachments", () => {
  let t: TestSpaces;
  let S: TenantContext;
  let space: SpaceRef;
  let ada: Agent;

  beforeAll(async () => {
    t = await openTestDb({ max: 4 });
    S = (await t.space("attach")).ctx;
    space = { id: S.spaceId, schemaName: S.schemaName };
    ada = await withSpaceDb(S, (db) => createAgent(db, { name: "Ada", slug: "ada" }));
  });
  afterAll(async () => {
    await t.cleanup();
  });

  /** A chat with one run. */
  const chatWithRun = () =>
    withSpaceDb(S, async (db) => {
      const chat = await createThread(db, { agentId: ada.id, origin: "owner", title: "files" });
      const seg = await ensureCurrentSegment(db, chat.id);
      const r = await createRun(db, { sessionId: seg.id, agentId: ada.id, harness: "claude" });
      if (!r.ok) throw new Error("run not created");
      return { chat, run: r.run };
    });

  const input = (
    threadId: string,
    runId: string | null,
    over: Partial<AttachmentInput> = {},
  ): AttachmentInput => ({
    threadId,
    origin: "agent",
    name: "report.pdf",
    mediaType: "application/pdf",
    bytes: 1234,
    sha256: "a".repeat(64),
    sourceRoot: "workdir",
    sourcePath: "out/report.pdf",
    runId,
    ...over,
  });

  it("records a delivered file and reads it back only through its own chat", async () => {
    const { chat, run } = await chatWithRun();
    const other = await chatWithRun();
    const { attachment, created } = await insertAttachment(space, input(chat.id, run.id));
    expect(created).toBe(true);
    expect(attachment).toMatchObject({
      threadId: chat.id,
      origin: "agent",
      name: "report.pdf",
      mediaType: "application/pdf",
      bytes: 1234,
      sourceRoot: "workdir",
      sourcePath: "out/report.pdf",
      runId: run.id,
      messageId: null,
    });
    expect(attachment.createdAt).toBeInstanceOf(Date);
    expect(await getAttachment(space, chat.id, attachment.id)).toEqual(attachment);
    expect(await getAttachment(space, other.chat.id, attachment.id)).toBeNull();
    expect(await listThreadAttachments(space, chat.id)).toEqual([attachment]);
  });

  it("gives a run the same row for the same bytes and name, and a new one otherwise", async () => {
    const { chat, run } = await chatWithRun();
    const first = await insertAttachment(
      space,
      input(chat.id, run.id, { id: crypto.randomUUID() }),
    );
    const again = await insertAttachment(
      space,
      input(chat.id, run.id, { id: crypto.randomUUID() }),
    );
    expect(again).toEqual({ attachment: first.attachment, created: false });
    const renamed = await insertAttachment(space, input(chat.id, run.id, { name: "copy.pdf" }));
    const changed = await insertAttachment(
      space,
      input(chat.id, run.id, { sha256: "b".repeat(64) }),
    );
    expect(renamed.created && changed.created).toBe(true);
    // Rows without a run never fold together.
    const a = await insertAttachment(
      space,
      input(chat.id, null, { origin: "upload", sourceRoot: null, sourcePath: null }),
    );
    const b = await insertAttachment(
      space,
      input(chat.id, null, { origin: "upload", sourceRoot: null, sourcePath: null }),
    );
    expect(a.attachment.id).not.toBe(b.attachment.id);
    expect(await listThreadAttachments(space, chat.id)).toHaveLength(5);
  });

  it("refuses what the table's own checks refuse", async () => {
    const { chat, run } = await chatWithRun();
    const bad: Partial<AttachmentInput>[] = [
      { origin: "robot" as never },
      { name: "" },
      { name: "x".repeat(201) },
      { bytes: -1 },
      { sourceRoot: "home" as never },
    ];
    for (const over of bad) {
      const err = await insertAttachment(space, input(chat.id, run.id, over)).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err, JSON.stringify(over)).not.toBeNull();
    }
  });

  it("records a batch all or none: a bad row leaves none of the batch", async () => {
    const { chat, run } = await chatWithRun();
    const err = await insertAttachments(space, [
      input(chat.id, run.id, { name: "good.pdf" }),
      input(chat.id, run.id, { name: "" }),
    ]).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    expect(await listThreadAttachments(space, chat.id)).toEqual([]);
    // The same name twice in one batch: one row, the second answer is the first row.
    const both = await insertAttachments(space, [input(chat.id, run.id), input(chat.id, run.id)]);
    expect(both.map((b) => b.created)).toEqual([true, false]);
    expect(both[1]!.attachment.id).toBe(both[0]!.attachment.id);
  });

  it("notes when a card names a file, once", async () => {
    const { chat, run } = await chatWithRun();
    const { attachment } = await insertAttachment(space, input(chat.id, run.id));
    expect(attachment.cardedAt).toBeNull();
    await markAttachmentsCarded(space, [attachment.id]);
    const first = (await getAttachment(space, chat.id, attachment.id))!.cardedAt;
    expect(first).toBeInstanceOf(Date);
    await markAttachmentsCarded(space, [attachment.id]);
    expect((await getAttachment(space, chat.id, attachment.id))!.cardedAt).toEqual(first);
    await markAttachmentsCarded(space, []);
  });

  it("keeps the file when its run goes, and drops it with its chat", async () => {
    const { chat, run } = await chatWithRun();
    const { attachment } = await insertAttachment(space, input(chat.id, run.id));
    await withSpaceDb(S, (db) => db.run(sql`DELETE FROM runs WHERE id = ${run.id}`));
    expect((await getAttachment(space, chat.id, attachment.id))?.runId).toBeNull();
    await deleteChatThread(space, chat.id, () => undefined);
    expect(await getAttachment(space, chat.id, attachment.id)).toBeNull();
  });

  it("ties an upload to the message that sent it once, and lets only an unsent upload be removed", async () => {
    const { chat, run } = await chatWithRun();
    const other = await chatWithRun();
    const upload = (threadId: string) =>
      insertAttachment(
        space,
        input(threadId, null, { origin: "upload", sourceRoot: null, sourcePath: null }),
      );
    const a = (await upload(chat.id)).attachment;
    const b = (await upload(chat.id)).attachment;
    const delivered = (await insertAttachment(space, input(chat.id, run.id))).attachment;
    const elsewhere = (await upload(other.chat.id)).attachment;
    const message = (m: string) =>
      withSpaceDb(S, async (db) => {
        const seg = await ensureCurrentSegment(db, chat.id);
        return (await appendMessage(db, { sessionId: seg.id, author: { kind: "owner" }, text: m }))
          .message;
      });
    const first = await message("first");
    // Only this chat's uploads: an agent's file and another chat's upload are left as they were.
    await markAttachmentsSent(space, chat.id, [a.id, delivered.id, elsewhere.id], first.id);
    expect((await getAttachment(space, chat.id, a.id))?.messageId).toBe(first.id);
    expect((await getAttachment(space, chat.id, delivered.id))?.messageId).toBeNull();
    expect((await getAttachment(space, other.chat.id, elsewhere.id))?.messageId).toBeNull();
    // Sent again with a later message: it keeps the first.
    const second = await message("second");
    await markAttachmentsSent(space, chat.id, [a.id], second.id);
    expect((await getAttachment(space, chat.id, a.id))?.messageId).toBe(first.id);
    await markAttachmentsSent(space, chat.id, [], second.id);

    expect(await deleteStagedAttachment(space, chat.id, a.id)).toBeNull();
    expect(await deleteStagedAttachment(space, chat.id, delivered.id)).toBeNull();
    expect(await deleteStagedAttachment(space, chat.id, elsewhere.id)).toBeNull();
    expect(await deleteStagedAttachment(space, chat.id, b.id)).toEqual(b);
    expect(await getAttachment(space, chat.id, b.id)).toBeNull();
    expect(await getAttachment(space, chat.id, a.id)).not.toBeNull();
  });
});
