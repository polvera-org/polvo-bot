import {
  folderRefreshQuery,
  isFolderPathAllowed,
  type FolderDiskFileDto,
  type FolderDiskTreeDto,
  type FolderSourceDto,
} from "@polvo/shared";

import { diskFile, diskGit, diskSource, diskTree } from "../fixtures/folderDisk";
import { mockRaw } from "../fixtures/previews";
import { HttpError, route, type MockContext } from "../http";
import { T, type WorkspaceRow } from "../types";
import { getInSpace } from "./util";

/**
 * `GET /api/workspaces/:id/source` and `/disk/tree|file|raw`: the owner's folder as it is on disk,
 * with git marks (`docs/plans/folders-tab.plan.mdx`, "Disk API"). The trees are in
 * `fixtures/folderDisk.ts`. Same refusals as the API.
 */

function workspace(ctx: MockContext): WorkspaceRow {
  return getInSpace<WorkspaceRow>(ctx, T.workspaces, ctx.params.id ?? "", "Workspace");
}

/** `?refresh=1` only; anything else is a 400. */
function checkRefresh(ctx: MockContext): void {
  const refresh = ctx.query.get("refresh");
  if (!folderRefreshQuery.safeParse(refresh === null ? {} : { refresh }).success) {
    throw new HttpError("validation_error", "refresh must be 1", { reason: "bad_query" });
  }
}

/** The folder and the path, after the refusals every disk route shares. */
function open(ctx: MockContext): { ws: WorkspaceRow; path: string } {
  const ws = workspace(ctx);
  const path = ctx.query.get("path") ?? "";
  if (!isFolderPathAllowed(path)) {
    throw new HttpError("validation_error", "That path is not allowed", { reason: "not_allowed" });
  }
  checkRefresh(ctx);
  if (diskSource(ws).source !== "disk") {
    throw new HttpError("conflict", "The folder is not on disk", { reason: "not_on_disk" });
  }
  return { ws, path };
}

const missing = (what: string) => new HttpError("not_found", `${what} not found`);

export const routes = [
  route("GET", "/workspaces/:id/source", (ctx): FolderSourceDto => {
    const ws = workspace(ctx);
    checkRefresh(ctx);
    return { workspaceId: ws.id, ...diskSource(ws), checkedAt: ctx.now() };
  }),

  route("GET", "/workspaces/:id/disk/tree", (ctx): FolderDiskTreeDto => {
    const { ws, path } = open(ctx);
    const got = diskTree(ws.id, path);
    if (!got.ok) {
      if (got.reason === "not_a_folder") {
        throw new HttpError("conflict", "That is a file, not a folder", { reason: "not_a_folder" });
      }
      throw missing("That folder");
    }
    return {
      workspaceId: ws.id,
      path,
      entries: got.entries,
      total: got.total,
      truncated: got.truncated,
      git: diskGit(ws.id),
    };
  }),

  route("GET", "/workspaces/:id/disk/file", (ctx): FolderDiskFileDto => {
    const { ws, path } = open(ctx);
    const got = diskFile(ws.id, path);
    if (!got.ok) {
      if (got.reason === "not_a_file") {
        throw new HttpError("conflict", "That is a folder, not a file", { reason: "not_a_file" });
      }
      throw missing("That file");
    }
    return {
      workspaceId: ws.id,
      path,
      bytes: got.bytes,
      content: got.content,
      status: got.status,
      fromHead: got.fromHead,
    };
  }),

  /** A picture, a PDF or an .html page, as the API serves it for a preview; nothing else. */
  route("GET", "/workspaces/:id/disk/raw", (ctx) => {
    const { ws, path } = open(ctx);
    const got = diskFile(ws.id, path);
    const served = got.ok ? mockRaw(path, got.content, got.raw) : null;
    if (!served) throw missing("That file");
    return new Response(new Blob([served.body as BlobPart], { type: served.type }), {
      headers: {
        "content-type": served.type,
        "content-length": String(served.body.length),
        "x-content-type-options": "nosniff",
      },
    });
  }),
];
