import { z } from "zod";

import { isoDate } from "./common.js";

export { isHtmlPreviewPath } from "@polvo/base";

/**
 * Read-only view of a space folder's files (`docs/plans/folders-tab.plan.mdx`): the base branch
 * of polvo's copy of the folder, read with git. No host path or clone URL is ever in a body.
 */

/** Most entries one folder listing returns. */
export const FOLDER_LIST_MAX = 500;
/** Largest text file shown (bytes). */
export const FOLDER_TEXT_MAX_BYTES = 1024 * 1024;
/** Largest image served (bytes). */
export const FOLDER_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
/** Largest PDF served for the browser's own viewer (bytes). A bigger one is `binary`. */
export const FOLDER_RAW_MAX_BYTES = 16 * 1024 * 1024;
/** Longest `path` query. */
export const FOLDER_PATH_MAX = 4096;

export const folderPathQuery = z.object({
  /** Folder-relative path; "" is the root. */
  path: z.string().max(FOLDER_PATH_MAX).default(""),
});
export type FolderPathQuery = z.infer<typeof folderPathQuery>;

/**
 * Whether a folder-relative path may be asked for. Refuses NUL, backslash, a leading "/" or "-",
 * an empty, "." or ".." segment, and anything over FOLDER_PATH_MAX. "" (the root) and dot-names
 * such as ".github/x" are allowed.
 */
export function isFolderPathAllowed(path: string): boolean {
  if (path === "") return true;
  if (path.length > FOLDER_PATH_MAX) return false;
  if (path.includes("\0") || path.includes("\\")) return false;
  if (path.startsWith("/") || path.startsWith("-")) return false;
  return path.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

export const folderRefSchema = z.object({
  branch: z.string(),
  sha: z.string(),
  fetchedAt: isoDate.nullable(),
  /** Short redacted reason the last refresh failed; null when fresh. */
  stale: z.string().nullable(),
});
export type FolderRefDto = z.infer<typeof folderRefSchema>;

export const folderEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(["folder", "file", "link", "submodule"]),
  bytes: z.number().int().nullable(),
  sensitive: z.boolean(),
});
export type FolderEntryDto = z.infer<typeof folderEntrySchema>;

export const folderTreeSchema = z.object({
  workspaceId: z.uuid(),
  path: z.string(),
  ref: folderRefSchema,
  entries: z.array(folderEntrySchema),
  total: z.number().int(),
  truncated: z.boolean(),
});
export type FolderTreeDto = z.infer<typeof folderTreeSchema>;

export const folderFileContentSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({
    kind: z.literal("image"),
    mime: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]),
  }),
  /** Bytes start with `%PDF-`: served raw as `application/pdf` for the browser's own viewer. */
  z.object({ kind: z.literal("pdf") }),
  z.object({ kind: z.literal("binary") }),
  z.object({ kind: z.literal("too_large"), limit: z.number().int() }),
  z.object({ kind: z.literal("hidden") }),
  z.object({ kind: z.literal("link") }),
  z.object({ kind: z.literal("submodule") }),
]);
export type FolderFileContent = z.infer<typeof folderFileContentSchema>;

export const folderFileSchema = z.object({
  workspaceId: z.uuid(),
  path: z.string(),
  ref: folderRefSchema,
  bytes: z.number().int(),
  content: folderFileContentSchema,
});
export type FolderFileDto = z.infer<typeof folderFileSchema>;
