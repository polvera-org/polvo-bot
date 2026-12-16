import { z } from "zod";

import { FOLDER_PATH_MAX, folderEntrySchema, folderFileContentSchema, isFolderPathAllowed } from "./folder-files.js";

/**
 * A space's own polvo files (`docs/plans/folders-tab.plan.mdx`, "The space's own root"): shared
 * knowledge and each live agent's memory. Read, edit a text file, delete a file or a folder inside
 * a root. A handle names a root; no id, space hex or host path is ever in a body.
 */

/** A root handle: `shared` or a live agent's slug. */
export const SPACE_FILES_HANDLE_RE = /^(shared|[a-z][a-z0-9-]{0,38}[a-z0-9])$/;

export const spaceFilesRootSchema = z.object({
  handle: z.string().regex(SPACE_FILES_HANDLE_RE),
  kind: z.enum(["shared", "agent"]),
  label: z.string(),
  avatarSeed: z.string().nullable(),
});
export type SpaceFilesRoot = z.infer<typeof spaceFilesRootSchema>;

export const spaceFilesRootsSchema = z.object({ roots: z.array(spaceFilesRootSchema) });
export type SpaceFilesRootsDto = z.infer<typeof spaceFilesRootsSchema>;

export const spaceFilesTreeSchema = z.object({
  path: z.string(),
  root: spaceFilesRootSchema,
  entries: z.array(folderEntrySchema),
  total: z.number().int(),
  truncated: z.boolean(),
});
export type SpaceFilesTreeDto = z.infer<typeof spaceFilesTreeSchema>;

/** Every reason a space file is not editable (`SpaceFilesFileDto.readOnlyReason`). */
export const SPACE_FILES_READ_ONLY_REASONS = ["redacted", "encoding", "line_endings", "binary", "too_large"] as const;
export type SpaceFilesReadOnlyReason = (typeof SPACE_FILES_READ_ONLY_REASONS)[number];

/**
 * Where an agent's `MEMORY.md` is cut when it loads into a conversation (`SpaceFilesFileDto.memoryCut`):
 * `by` says which cap cut it, `loadedLines` the whole lines that load. `totalLines` is null when the
 * file is too big to count cheaply; `totalBytes` is always its size.
 */
export const spaceFilesMemoryCutSchema = z.object({
  maxLines: z.number().int().positive(),
  maxBytes: z.number().int().positive(),
  by: z.enum(["lines", "bytes"]),
  loadedLines: z.number().int().nonnegative(),
  totalLines: z.number().int().nonnegative().nullable(),
  totalBytes: z.number().int().nonnegative(),
});
export type SpaceFilesMemoryCut = z.infer<typeof spaceFilesMemoryCutSchema>;

export const spaceFilesFileSchema = z.object({
  path: z.string(),
  root: spaceFilesRootSchema,
  bytes: z.number().int(),
  content: folderFileContentSchema,
  /**
   * Whether the owner may save new text over this file: a whole text file under the size cap
   * whose shown text is exactly what is on disk (nothing redacted). Binary, too-large and
   * redacted files are not editable.
   */
  editable: z.boolean(),
  /**
   * The file's version: sha256 hex of its bytes on disk, null when not editable. A save sends it
   * back; a file that changed since answers 409 `conflict`.
   */
  version: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  /**
   * Why a file is not editable (absent when it is): `redacted` (values in the shown text are
   * hidden), `encoding` (not valid UTF-8, so the text shown is not its bytes), `line_endings`
   * (CRLF: a text box would turn every line ending into LF), `binary`, `too_large`.
   */
  readOnlyReason: z.enum(SPACE_FILES_READ_ONLY_REASONS).optional(),
  /**
   * Only on an agent's own `MEMORY.md` (its folder's root) that goes on past what loads into a
   * conversation: the first `maxLines` lines or `maxBytes` bytes, cut on a line. Absent otherwise.
   */
  memoryCut: spaceFilesMemoryCutSchema.optional(),
});
export type SpaceFilesFileDto = z.infer<typeof spaceFilesFileSchema>;

/** The most bytes (UTF-8) a save may write: the same cap a read shows (256 KB). */
export const SPACE_FILES_WRITE_MAX_BYTES = 256 * 1024;

/** `PUT /api/space-files/file`: replace a text file's contents. Answers the new SpaceFilesFileDto. */
export const spaceFilesWriteBody = z.object({
  path: z.string().min(1).max(FOLDER_PATH_MAX),
  /** Never a NUL: a file holding one is binary, and is not saved over. */
  text: z.string().refine((t) => !t.includes("\u0000"), { message: "Text with a NUL character cannot be saved." }),
  /** The `version` the edit started from. */
  version: z.string().regex(/^[0-9a-f]{64}$/),
});
export type SpaceFilesWriteBody = z.infer<typeof spaceFilesWriteBody>;

/**
 * `DELETE /api/space-files/file?path=`: delete a file, or a folder and everything in it. A root
 * itself (`<handle>` alone) is refused. Answers what went.
 */
export const spaceFilesDeleteSchema = z.object({
  path: z.string(),
  kind: z.enum(["file", "folder"]),
});
export type SpaceFilesDeleteDto = z.infer<typeof spaceFilesDeleteSchema>;

export const spaceFilesPathQuery = z.object({
  path: z.string().min(1).max(FOLDER_PATH_MAX),
});
export type SpaceFilesPathQuery = z.infer<typeof spaceFilesPathQuery>;

/**
 * Whether `<handle>[/<rest>]` may be asked for: the first segment is a root handle, the rest
 * passes isFolderPathAllowed and has no dot-name.
 */
export function isSpaceFilesPathAllowed(path: string): boolean {
  if (path.length === 0 || path.length > FOLDER_PATH_MAX) return false;
  if (!isFolderPathAllowed(path)) return false;
  const [handle, ...rest] = path.split("/");
  if (!SPACE_FILES_HANDLE_RE.test(handle ?? "")) return false;
  return rest.every((s) => !s.startsWith("."));
}
