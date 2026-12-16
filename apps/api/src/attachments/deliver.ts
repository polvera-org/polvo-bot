// An agent's delivery of files to its chat (#717). Each named file is opened in one of the run's
// own folders (its working folder, its extra folders' checkouts, its memory folder, the space's
// shared folder) and copied into the host's attachment store; then all of them are recorded as
// rows of the chat in one transaction, so the chat keeps a file whatever later happens to the
// folder it came from. All files are opened and sized first: one refusal refuses the call and
// nothing is stored. Bytes come before rows: a failure before the rows commit removes every copy
// this call made, and no committed row ever points at a removed copy. A run that sends the same
// bytes under the same name again gets the same attachment; its new copy goes once that is known.
import { randomUUID } from "node:crypto";
import path from "node:path";

import {
  MAX_ATTACHMENT_BYTES,
  detectMediaType,
  safeAttachmentName,
} from "@polvo/base";
import { getAgent, insertAttachments, listSessionWorkspaces } from "@polvo/db";
import type { Attachment, AttachmentSourceRoot } from "@polvo/db";
import { enginePaths, isSensitivePath } from "@polvo/engine";
import type { RunScope } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";
import { SHARED_DIR, isWorkspaceError, removeAttachment, writeAttachment } from "@polvo/workspaces";
import { z } from "zod";

import { openRunFile, type RunFile, type RunFileRefusal } from "./open-run-file.js";

/** At most this many files in one call. */
export const SEND_FILES_MAX = 10;

export const sendFilesInput = z.strictObject({
  files: z
    .array(
      z.strictObject({
        /** Relative to the working folder, or absolute. */
        path: z.string().min(1).max(4096),
        /** The name shown in the chat; default: the file's own. */
        name: z.string().trim().min(1).max(200).optional(),
      }),
    )
    .min(1)
    .max(SEND_FILES_MAX),
});
export type SendFilesInput = z.infer<typeof sendFilesInput>;

/** The host's folder of one chat's delivered files. */
export const attachmentsDirOf = (dataDir: string, space: SpaceRef, threadId: string): string =>
  enginePaths(dataDir, space.schemaName.slice("space_".length)).attachments(threadId);

export interface DeliverDeps {
  dataDir: string;
  /** Records a batch of rows, all or none. Default: `insertAttachments` (tests make it fail). */
  insert?: typeof insertAttachments;
}

export interface DeliveredFile {
  id: string;
  name: string;
  mediaType: string;
  sizeBytes: number;
}

export type Delivery =
  | { ok: true; files: DeliveredFile[]; uncarded: DeliveredFile[] }
  | { ok: false; message: string };

interface Root {
  dir: string;
  kind: AttachmentSourceRoot;
}

/** The run's own folders, in the order a file is matched to one. */
async function rootsOf(dataDir: string, scope: RunScope): Promise<Root[]> {
  const roots: Root[] = [{ dir: scope.workdir, kind: "workdir" }];
  for (const w of await listSessionWorkspaces(scope.space, scope.sessionId))
    if (w.checkoutPath) roots.push({ dir: w.checkoutPath, kind: "folder" });
  const memoryRoot = enginePaths(dataDir, scope.rt.hex).memoryRoot;
  const agent = await getAgent(scope.space, scope.agentId);
  if (agent) roots.push({ dir: path.join(memoryRoot, agent.slug), kind: "memory" });
  roots.push({ dir: path.join(memoryRoot, SHARED_DIR), kind: "shared" });
  return roots;
}

const WHY: Record<RunFileRefusal, string> = {
  outside: "is not in your working folder, your extra folders, your memory folder or the shared folder",
  link: "is a link; send the file it points to",
  missing: "does not exist",
  not_a_file: "is not a file",
  unreadable: "cannot be read by the host; make it readable by others (chmod o+r) and send it again",
};

/** Whether a path names a secret-looking file or anything inside a `.git` folder. */
const secretLike = (rel: string) =>
  isSensitivePath(rel) || rel.split(/[/\\]/).some((s) => s.toLowerCase() === ".git");

interface Opened {
  asked: string;
  name: string;
  file: RunFile;
  root: Root;
  rel: string;
}

const closeAll = async (list: Opened[]) => {
  for (const o of list) await o.file.fh.close().catch(() => undefined); // ignore: closing only tidies
};

/**
 * Delivers `input.files` from `scope`'s run to its chat. Never throws for a refusal: the answer
 * says which file and why, in words for the agent.
 */
export async function deliverFiles(
  deps: DeliverDeps,
  scope: RunScope,
  input: SendFilesInput,
): Promise<Delivery> {
  if (!scope.threadId) return { ok: false, message: "This run has no chat to send files to." };
  const threadId = scope.threadId;
  const roots = await rootsOf(deps.dataDir, scope);
  const opened: Opened[] = [];
  const refuse = async (message: string): Promise<Delivery> => {
    await closeAll(opened);
    return { ok: false, message };
  };
  // Every file opened and sized before any is stored.
  for (const f of input.files) {
    if (secretLike(f.path)) return refuse(`${f.path} looks like a secret file (keys, credentials, .env); it is not sent.`);
    const r = await openRunFile(
      roots.map((x) => x.dir),
      scope.workdir,
      f.path,
    );
    if (!r.ok) return refuse(`${f.path} ${WHY[r.reason]}.`);
    const root = roots[r.file.rootIndex]!;
    const rel = path.relative(r.file.root, r.file.at).split(path.sep).join("/");
    opened.push({ asked: f.path, name: safeAttachmentName(f.name ?? path.basename(r.file.at)), file: r.file, root, rel });
    if (secretLike(rel)) return refuse(`${f.path} looks like a secret file (keys, credentials, .env); it is not sent.`);
    if (r.file.size > MAX_ATTACHMENT_BYTES) return refuse(`${f.path} is larger than 50 MB.`);
  }

  const dir = attachmentsDirOf(deps.dataDir, scope.space, threadId);
  const stored: { id: string; o: Opened; bytes: number; sha256: string; mediaType: string }[] = [];
  const dropStored = async () => {
    for (const s of stored) await removeAttachment(dir, s.id).catch(() => undefined); // ignore: best effort, the chat's folder goes with it
  };
  // A file may grow after it was sized: the store counts while it copies.
  for (let i = 0; i < opened.length; i++) {
    const o = opened[i]!;
    const id = randomUUID();
    try {
      const from = o.file.fh.createReadStream({ start: 0 });
      const w = await writeAttachment({ dir, id, from, maxBytes: MAX_ATTACHMENT_BYTES });
      stored.push({ id, o, bytes: w.bytes, sha256: w.sha256, mediaType: detectMediaType(o.name, w.head) });
    } catch (err) {
      await closeAll(opened.slice(i));
      await dropStored();
      if (isWorkspaceError(err, "toolarge")) return { ok: false, message: `${o.asked} is larger than 50 MB.` };
      return { ok: false, message: `${o.asked} could not be copied. Try again.` };
    }
  }

  // All rows in one transaction: either every file is the chat's, or none is and every copy goes.
  let rows: { attachment: Attachment; created: boolean }[];
  try {
    rows = await (deps.insert ?? insertAttachments)(
      scope.space,
      stored.map((s) => ({
        id: s.id,
        threadId,
        origin: "agent" as const,
        name: s.o.name,
        mediaType: s.mediaType,
        bytes: s.bytes,
        sha256: s.sha256,
        sourceRoot: s.o.root.kind,
        sourcePath: s.o.rel,
        runId: scope.runId,
      })),
    );
  } catch (err) {
    await dropStored();
    throw err;
  }
  // The same bytes and name sent again by this run: the committed row keeps its first copy, and the
  // copy this call made goes. Best effort: a copy left behind goes with the chat.
  for (const [i, r] of rows.entries()) {
    const mine = stored[i]!.id;
    if (r.attachment.id !== mine) await removeAttachment(dir, mine).catch(() => undefined); // ignore: see above
  }
  return {
    ok: true,
    files: rows.map((r) => dtoOf(r.attachment)),
    // Every file of the call whose card is not stored yet: new ones, and ones an earlier try of
    // this run recorded but could not show (`carded_at` still null).
    uncarded: uniqueById(rows.filter((r) => r.attachment.cardedAt === null).map((r) => dtoOf(r.attachment))),
  };
}

const uniqueById = (list: DeliveredFile[]) => [...new Map(list.map((f) => [f.id, f])).values()];

const dtoOf = (a: Attachment): DeliveredFile => ({
  id: a.id,
  name: a.name,
  mediaType: a.mediaType,
  sizeBytes: a.bytes,
});
