// A picture an agent read, found in its run's folders for the chat to show (`GET
// /api/runs/:id/image`). Only a path the run read as a picture, and got, is served
// (`picturesRead`): the route is no way to browse the run's folders. The folders are
// agent-writable and the agent runs while we read, so a picture is opened the way
// `openRunFile` (../../attachments/open-run-file.ts) opens any run file: trusted folders, no final
// link, no blocking, and its landing place checked on the open file.
import type { FileHandle } from "node:fs/promises";

import { runImageType, type RunEvent, type RunImageType, type StepKind } from "@polvo/shared";

import { openRunFile, type OpenRunFileOptions } from "../../attachments/open-run-file.js";

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The file a call names, as the chat reads it (`pathOf` in `apps/web/src/routes/chat/toolRows.ts`). */
function pathIn(input: unknown): string {
  const o = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  return text(o.file_path) || text(o.path) || text(o.notebook_path);
}

/**
 * The paths a run read as pictures and got, exactly as the chat names them, so it serves what the
 * chat draws and nothing else: a call of kind `read` (for a run stored before kinds, a harness tool
 * named "Read", as the chat's `legacyKind`) whose input names a picture, finished with `ok`. A
 * `tool.updated` replaces the kind or the input, as it does on screen; a call started again under
 * the same id starts over.
 */
export function picturesRead(events: readonly RunEvent[]): Set<string> {
  const calls = new Map<string, { kind: StepKind; input: unknown; ok: boolean | null }>();
  for (const e of events) {
    if (e.type === "tool.started") {
      const legacy: StepKind = e.origin === "harness" && e.name.toLowerCase() === "read" ? "read" : "other";
      calls.set(e.toolCallId, { kind: e.kind ?? legacy, input: e.input, ok: null });
    } else if (e.type === "tool.updated") {
      const c = calls.get(e.toolCallId);
      if (c) calls.set(e.toolCallId, { ...c, kind: e.kind ?? c.kind, input: e.input !== undefined ? e.input : c.input });
    } else if (e.type === "tool.finished") {
      const c = calls.get(e.toolCallId);
      if (c) calls.set(e.toolCallId, { ...c, ok: e.ok });
    }
  }
  const out = new Set<string>();
  for (const c of calls.values()) {
    const p = c.kind === "read" && c.ok === true ? pathIn(c.input) : "";
    if (p && runImageType(p)) out.add(p);
  }
  return out;
}

export interface RunImage {
  fh: FileHandle;
  mime: RunImageType;
  size: number;
  /** Changes when the file does: size and modification time. */
  etag: string;
}

export type { OpenRunFileOptions as OpenRunImageOptions } from "../../attachments/open-run-file.js";

/**
 * The picture `asked` names, opened, or null when it is none the chat may see: not a picture type,
 * not a plain file (a folder, a pipe, a device), or not inside any of the run's folders (`roots`;
 * a relative path is from `cwd`, the run's own folder) once opened (`openRunFile`). The caller
 * closes `fh` and checks the size.
 */
export async function openRunImage(
  roots: readonly string[],
  cwd: string,
  asked: string,
  o: OpenRunFileOptions = {},
): Promise<RunImage | null> {
  const mime = runImageType(asked);
  if (!mime) return null;
  const r = await openRunFile(roots, cwd, asked, o);
  if (!r.ok) return null;
  const { fh, size, mtimeMs } = r.file;
  return { fh, mime, size, etag: `"${size.toString(36)}-${Math.trunc(mtimeMs).toString(36)}"` };
}
