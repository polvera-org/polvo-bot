import { isFolderPathAllowed, type FolderFileDto, type FolderRefDto, type FolderTreeDto } from "@polvo/shared";

import { folderFile, folderSha, folderTree } from "../fixtures/folders";
import { mockRaw } from "../fixtures/previews";
import { HttpError, route, type MockContext } from "../http";
import { T, type WorkspaceRow } from "../types";
import { isPlainFolder } from "./settings";
import { getInSpace } from "./util";

/**
 * `GET /api/workspaces/:id/tree|file|raw`: a folder's base branch, read only
 * (`docs/plans/folders-tab.plan.mdx`, API contract). The trees are in `fixtures/folders.ts`.
 */

/** The folder, the path and the ref, after the refusals every route shares. */
function open(ctx: MockContext): { ws: WorkspaceRow; path: string; ref: FolderRefDto } {
  const ws = getInSpace<WorkspaceRow>(ctx, T.workspaces, ctx.params.id ?? "", "Workspace");
  const path = ctx.query.get("path") ?? "";
  if (!isFolderPathAllowed(path)) {
    throw new HttpError("validation_error", "That path is not allowed", { reason: "not_allowed" });
  }
  if (isPlainFolder(ws)) {
    throw new HttpError("conflict", "This folder is not a git repository", { reason: "not_git" });
  }
  if (ws.status !== "ready") {
    throw new HttpError("conflict", "This folder is not ready yet", { reason: "not_ready" });
  }
  return {
    ws,
    path,
    ref: { branch: ws.defaultBranch, sha: folderSha(ws.id), fetchedAt: ctx.now(), stale: null },
  };
}

const missing = (what: string) => new HttpError("not_found", `${what} not found`);

export const routes = [
  route("GET", "/workspaces/:id/tree", (ctx): FolderTreeDto => {
    const { ws, path, ref } = open(ctx);
    const got = folderTree(ws.id, path);
    if (!got.ok) {
      if (got.reason === "not_a_folder") {
        throw new HttpError("conflict", "That is a file, not a folder", { reason: "not_a_folder" });
      }
      throw missing("That folder");
    }
    return { workspaceId: ws.id, path, ref, entries: got.entries, total: got.total, truncated: got.truncated };
  }),

  route("GET", "/workspaces/:id/file", (ctx): FolderFileDto => {
    const { ws, path, ref } = open(ctx);
    const got = folderFile(ws.id, path);
    if (!got.ok) {
      if (got.reason === "not_a_file") {
        throw new HttpError("conflict", "That is a folder, not a file", { reason: "not_a_file" });
      }
      throw missing("That file");
    }
    return { workspaceId: ws.id, path, ref, bytes: got.bytes, content: got.content };
  }),

  /** A picture, a PDF or an .html page, as the API serves it for a preview; nothing else. */
  route("GET", "/workspaces/:id/raw", (ctx) => {
    const { ws, path } = open(ctx);
    const got = folderFile(ws.id, path);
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
