import { z } from "zod";

import { isoDate } from "./common.js";
import { runSchema } from "./sessions.js";

/**
 * Agent memory as the owner sees it (agent memory design, phase 2): what a run's memory commit
 * changed in its agent's folder, with diffs; its undo; and an agent's folder, read-only.
 */

/** One file a memory commit changed. `path` is relative to the agent's memory folder. */
export const memoryFileChangeSchema = z.object({
  path: z.string(),
  status: z.enum(["added", "modified", "deleted", "type_changed"]),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  /** No patch: the numbers are 0. */
  binary: z.boolean(),
  /** A private file (keys, `.env`): listed, never shown. */
  hidden: z.boolean(),
  /** Unified diff (`a/<path>`, `b/<path>`); null for a hidden or binary file, or one left out for size. */
  patch: z.string().nullable(),
  /** The patch was left out for size (over 256 KB, or past 2 MB for the whole commit). */
  truncated: z.boolean(),
});
export type MemoryFileChange = z.infer<typeof memoryFileChangeSchema>;

/** GET /api/runs/:id/memory. 404 when the run changed no memory. */
export const runMemoryChangesSchema = z.object({
  runId: z.uuid(),
  agentId: z.uuid(),
  /** The memory commit. */
  sha: z.string(),
  /** The agent's folder in the space's memory repository (its slug when the run ended). */
  folder: z.string(),
  /** At most 200, in path order; `total` counts them all. */
  files: z.array(memoryFileChangeSchema),
  total: z.number().int().nonnegative(),
  /** Over the listed files. */
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  /** Not every file is listed, or some patches were left out for size. */
  truncated: z.boolean(),
  /** The commit that undid it, once the owner did. */
  undoSha: z.string().nullable(),
});
export type RunMemoryChanges = z.infer<typeof runMemoryChangesSchema>;

/**
 * POST /api/runs/:id/memory/undo: the run, its `memory.undone` now true, and the files the undo
 * wrote back or removed (relative to the folder). 409 with `details.reason`: `memory_undone`,
 * `memory_conflict` (`details.files`), `memory_unchanged`.
 */
export const runMemoryUndoResultSchema = z.object({
  run: runSchema,
  files: z.array(z.string()),
});
export type RunMemoryUndoResult = z.infer<typeof runMemoryUndoResultSchema>;

/** One regular file of an agent's memory folder. */
export const memoryFolderFileSchema = z.object({
  /** Relative to the folder, `/`-separated. */
  path: z.string(),
  bytes: z.number().int().nonnegative(),
  modifiedAt: isoDate,
});
export type MemoryFolderFile = z.infer<typeof memoryFolderFileSchema>;

/** GET /api/agents/:id/memory: the folder, read-only. Empty when the agent has none yet. */
export const memoryFolderSchema = z.object({
  agentId: z.uuid(),
  /** In path order, at most 2000; links and anything but regular files are left out. */
  files: z.array(memoryFolderFileSchema),
  totalFiles: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  /** Not every file is listed, or the walk stopped early (the totals are then partial). */
  truncated: z.boolean(),
});
export type MemoryFolderDto = z.infer<typeof memoryFolderSchema>;
