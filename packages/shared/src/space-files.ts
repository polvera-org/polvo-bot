import { z } from "zod";

import { FOLDER_PATH_MAX, folderEntrySchema, folderFileContentSchema, isFolderPathAllowed } from "./folder-files.js";

/**
 * Read-only view of a space's own polvo files (`docs/plans/folders-tab.plan.mdx`, "The space's
 * own root"): shared knowledge and each agent's memory. A handle names a root; no id, space hex
 * or host path is ever in a body.
 */

/** A root handle: `shared`, an agent slug, or `former-<12 hex>`. */
export const SPACE_FILES_HANDLE_RE = /^(shared|[a-z][a-z0-9-]{0,38}[a-z0-9]|former-[0-9a-f]{12})$/;

export const spaceFilesRootSchema = z.object({
  handle: z.string().regex(SPACE_FILES_HANDLE_RE),
  kind: z.enum(["shared", "agent", "former"]),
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

export const spaceFilesFileSchema = z.object({
  path: z.string(),
  root: spaceFilesRootSchema,
  bytes: z.number().int(),
  content: folderFileContentSchema,
});
export type SpaceFilesFileDto = z.infer<typeof spaceFilesFileSchema>;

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
