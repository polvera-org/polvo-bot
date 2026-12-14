import { z } from "zod";

import { isoDate } from "./common.js";
import { folderFileContentSchema } from "./folder-files.js";

/**
 * Live disk view of a space folder (`docs/plans/folders-tab.plan.mdx`, "Live disk"): the owner's
 * real folder with git status marks, or polvo's copy when the folder is not reachable. No host
 * path is ever in a body.
 */

/** Largest `git status` output read (bytes). */
export const FOLDER_STATUS_MAX_BYTES = 8 * 1024 * 1024;
/** Longest a `git status` may run (ms). */
export const FOLDER_STATUS_TIMEOUT_MS = 10_000;

export const folderGitStatus = z.enum([
  "modified",
  "added",
  "deleted",
  "untracked",
  "conflicted",
  "ignored",
]);
export type FolderGitStatus = z.infer<typeof folderGitStatus>;

export const folderGitSummarySchema = z.object({
  /** Null when HEAD is detached. */
  branch: z.string().nullable(),
  /** Null when the repository has no commit. */
  head: z.string().nullable(),
  upstream: z.string().nullable(),
  ahead: z.number().int().nullable(),
  behind: z.number().int().nullable(),
  changed: z.number().int(),
  untracked: z.number().int(),
  conflicted: z.number().int(),
  /** True when the status was cut by the output cap or the timeout. */
  partial: z.boolean(),
});
export type FolderGitSummary = z.infer<typeof folderGitSummarySchema>;

export const folderSourceSchema = z.object({
  workspaceId: z.uuid(),
  source: z.enum(["disk", "copy"]),
  /** Why the source is the copy; null on disk. */
  reason: z.string().nullable(),
  git: folderGitSummarySchema.nullable(),
  checkedAt: isoDate,
});
export type FolderSourceDto = z.infer<typeof folderSourceSchema>;

export const folderDiskEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(["folder", "file", "link", "submodule", "other"]),
  bytes: z.number().int().nullable(),
  sensitive: z.boolean(),
  status: folderGitStatus.nullable(),
  /** Folders only: count of non-ignored changed paths below. */
  changesInside: z.number().int(),
  /** False for a tracked file deleted on disk. */
  onDisk: z.boolean(),
});
export type FolderDiskEntryDto = z.infer<typeof folderDiskEntrySchema>;

export const folderDiskTreeSchema = z.object({
  workspaceId: z.uuid(),
  path: z.string(),
  entries: z.array(folderDiskEntrySchema),
  total: z.number().int(),
  truncated: z.boolean(),
  git: folderGitSummarySchema.nullable(),
});
export type FolderDiskTreeDto = z.infer<typeof folderDiskTreeSchema>;

export const folderDiskFileSchema = z.object({
  workspaceId: z.uuid(),
  path: z.string(),
  bytes: z.number().int(),
  content: folderFileContentSchema,
  status: folderGitStatus.nullable(),
  /** True when the content is HEAD's version of a file deleted on disk. */
  fromHead: z.boolean(),
});
export type FolderDiskFileDto = z.infer<typeof folderDiskFileSchema>;

export const folderRefreshQuery = z.object({
  /** "1" skips the server's short status cache. */
  refresh: z.enum(["1"]).optional(),
});
export type FolderRefreshQuery = z.infer<typeof folderRefreshQuery>;
