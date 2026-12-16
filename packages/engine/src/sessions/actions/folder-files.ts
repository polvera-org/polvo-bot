// The Folders tab's reads (docs/plans/folders-tab.plan.mdx): a folder's files at the tip of its
// base branch in polvo's own copy (the mirror), read with git. Nothing of the owner's folder is
// opened. Every call checks the folder in the caller's space first (`gitFolder`).
import { createHash } from "node:crypto";

import { isHtmlPreviewPath } from "@polvo/base";
import type { SpaceRef } from "@polvo/kernel";
import type { Workspace } from "@polvo/db";
import { isWorkspaceError, remoteFailureCause, sniffImage } from "@polvo/workspaces";
import type { BlobRead, TreeEntry } from "@polvo/workspaces";

import { EngineError } from "../../core/errors.js";
import type { SessionActionsCtx } from "./ctx.js";
import { gitFolder } from "./branches.js";
import { fetchBase } from "./folders.js";

// The engine does not depend on @polvo/shared, so the wire shapes of `folder-files.ts` there are
// restated here (structurally equal; the API validates every answer with the shared schemas).
// `apps/api/test/folder-contract.test.ts` fails when any of these drifts from the shared copy.
export const FOLDER_LIST_MAX = 500;
export const FOLDER_TEXT_MAX_BYTES = 1024 * 1024;
export const FOLDER_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const FOLDER_RAW_MAX_BYTES = 16 * 1024 * 1024;

export interface FolderRefDto {
  branch: string;
  sha: string;
  fetchedAt: string | null;
  stale: string | null;
}
export interface FolderTreeDto {
  workspaceId: string;
  path: string;
  ref: FolderRefDto;
  entries: TreeEntry[];
  total: number;
  truncated: boolean;
}
export type FolderFileContent =
  | { kind: "text"; text: string }
  | { kind: "image"; mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp" }
  | { kind: "pdf" }
  | { kind: "binary" }
  | { kind: "too_large"; limit: number }
  | { kind: "hidden" | "link" | "submodule" };
export interface FolderFileDto {
  workspaceId: string;
  path: string;
  ref: FolderRefDto;
  bytes: number;
  content: FolderFileContent;
}

/** The most one read pulls into memory, so a big picture can be told from a big text. */
const READ_MAX_BYTES = FOLDER_RAW_MAX_BYTES;

/**
 * A file served as itself for a preview (`/raw`, `/disk/raw`): a raster picture, a PDF for the
 * browser's own viewer, or an HTML page as the same redacted text `/file` shows. The route sets the
 * headers of its kind; `sha` is its etag.
 */
export interface FolderRaw {
  kind: "image" | "pdf" | "html";
  mime: string;
  bytes: number;
  sha: string;
  data: Buffer;
}

export const HTML_MIME = "text/html; charset=utf-8";

/** A PDF by its first bytes, as browsers sniff it. */
export const isPdf = (data: Buffer): boolean => data.subarray(0, 5).toString("latin1") === "%PDF-";

/** What a file the tab shows is when served raw; null for anything that is not served. */
export function rawOf(path: string, content: FolderFileContent, data: Buffer, sha: () => string): FolderRaw | null {
  if (content.kind === "image") return { kind: "image", mime: content.mime, bytes: data.length, sha: sha(), data };
  if (content.kind === "pdf") return { kind: "pdf", mime: "application/pdf", bytes: data.length, sha: sha(), data };
  if (content.kind === "text" && isHtmlPreviewPath(path)) {
    // The redacted text, never the bytes on disk: the etag is of what is served.
    const page = Buffer.from(content.text, "utf8");
    return { kind: "html", mime: HTML_MIME, bytes: page.length, sha: createHash("sha1").update(page).digest("hex"), data: page };
  }
  return null;
}

/** A refusal of the workspaces package as the engine's error. */
function mapError(err: unknown): never {
  if (isWorkspaceError(err)) {
    if (err.code === "notfound") throw new EngineError("not_found", "That path does not exist.");
    if (err.code === "refused" && (err.message === "not_a_folder" || err.message === "not_a_file"))
      throw new EngineError(
        "conflict",
        err.message === "not_a_folder" ? "That is not a folder." : "That is not a file.",
        { reason: err.message },
      );
    if (err.code === "confinement")
      throw new EngineError("invalid", "That path is not allowed.", { reason: "not_allowed" });
  }
  throw err;
}

/** The folder, its mirror, and the commit its base branch is at (resolved once). */
async function open(c: SessionActionsCtx, space: SpaceRef, workspaceId: string) {
  const workspace = await gitFolder(space, workspaceId);
  const rt = await c.spaces.resolve(space);
  const mirrorPath = c.spaces.paths(rt).mirror(workspace.id);
  const branch = workspace.baseBranch;
  // `gitFolder` already refuses this; the guard keeps the answer the same if that ever moves.
  if (!branch)
    throw new EngineError("workspace_unavailable", "That folder is not a git repository.", {
      reason: "not_git",
    });
  const found = (await c.workspaces.listBranches({ mirrorPath, q: branch, limit: 1000 })).find(
    (b) => b.name === branch,
  );
  if (!found) throw new EngineError("not_found", "That folder's base branch is not in polvo's copy.");
  return { workspace, rt, mirrorPath, branch, sha: found.sha };
}

function refOf(c: SessionActionsCtx, w: Workspace, branch: string, sha: string, stale: string | null): FolderRefDto {
  const at = c.state.fetchedAt.get(w.id);
  return { branch, sha, fetchedAt: at === undefined ? null : new Date(at).toISOString(), stale };
}

/** One level of a folder. Only the root refreshes the copy (at most once a minute). */
export async function folderTree(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspaceId: string,
  path: string,
): Promise<FolderTreeDto> {
  const first = await gitFolder(space, workspaceId);
  const rt = await c.spaces.resolve(space);
  // A failed fetch never fails the read: the copy answers, and says it is stale.
  // The reason is the known cause only: a raw git message can carry the owner's folder path.
  const failure = path === "" ? await fetchBase(c, space, rt, first) : null;
  const stale =
    failure === null ? null : (remoteFailureCause(failure) ?? "polvo could not refresh from the remote");
  const { workspace, mirrorPath, branch, sha } = await open(c, space, workspaceId);
  try {
    const t = await c.workspaces.listTree({ mirrorPath, rev: sha, path, max: FOLDER_LIST_MAX });
    return {
      workspaceId: workspace.id,
      path: t.path,
      ref: refOf(c, workspace, branch, t.sha, stale),
      entries: t.entries,
      total: t.total,
      truncated: t.truncated,
    };
  } catch (err) {
    return mapError(err);
  }
}

type Classified = { content: FolderFileDto["content"]; data?: Buffer };

function classify(c: SessionActionsCtx, blob: BlobRead): Classified {
  switch (blob.kind) {
    case "hidden":
    case "link":
    case "submodule":
      return { content: { kind: blob.kind } };
    case "too_large":
      return { content: { kind: "too_large", limit: FOLDER_TEXT_MAX_BYTES } };
    default: {
      const data = blob.data ?? Buffer.alloc(0);
      const type = sniffImage(data);
      if (type) {
        if (blob.bytes <= FOLDER_IMAGE_MAX_BYTES) return { content: { kind: "image", mime: type.mime }, data };
        return { content: { kind: "binary" } };
      }
      // A PDF over FOLDER_RAW_MAX_BYTES (= READ_MAX_BYTES) never gets here: the read says too_large.
      if (isPdf(data)) return { content: { kind: "pdf" }, data };
      if (blob.kind === "binary") return { content: { kind: "binary" } };
      if (blob.bytes > FOLDER_TEXT_MAX_BYTES)
        return { content: { kind: "too_large", limit: FOLDER_TEXT_MAX_BYTES } };
      return { content: { kind: "text", text: c.redactor.redact(data.toString("utf8")) } };
    }
  }
}

async function read(c: SessionActionsCtx, space: SpaceRef, workspaceId: string, path: string) {
  const o = await open(c, space, workspaceId);
  try {
    const blob = await c.workspaces.readBlob({
      mirrorPath: o.mirrorPath,
      rev: o.sha,
      path,
      maxBytes: READ_MAX_BYTES,
    });
    return { o, blob };
  } catch (err) {
    return mapError(err);
  }
}

/** One file as the tab shows it: text (redacted), an image's type, or why it is not shown. */
export async function folderFile(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspaceId: string,
  path: string,
): Promise<FolderFileDto> {
  const { o, blob } = await read(c, space, workspaceId, path);
  return {
    workspaceId: o.workspace.id,
    path,
    ref: refOf(c, o.workspace, o.branch, o.sha, null),
    bytes: blob.bytes,
    content: classify(c, blob).content,
  };
}

/** A picture, PDF or HTML page to serve as itself (`FolderRaw`); null when the file is anything else. */
export async function folderRaw(
  c: SessionActionsCtx,
  space: SpaceRef,
  workspaceId: string,
  path: string,
): Promise<FolderRaw | null> {
  const { blob } = await read(c, space, workspaceId, path);
  const r = classify(c, blob);
  return rawOf(path, r.content, r.data ?? Buffer.alloc(0), () => blob.sha);
}
