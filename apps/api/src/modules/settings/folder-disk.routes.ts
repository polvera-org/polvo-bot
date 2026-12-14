// The Folders tab's live disk routes (docs/plans/folders-tab.plan.mdx, "Live disk"): the owner's
// folder as it is on disk with git marks, or `/source` saying it is polvo's copy. Read-only and
// space-scoped like the copy routes; no body carries a host path (the engine answers in folder-
// relative paths and fixed words). `/disk/raw` serves a raster image only, as `/raw` does.
import { getWorkspace } from "@polvo/db";
import { isEngineError } from "@polvo/engine";
import {
  folderDiskFileSchema,
  folderDiskTreeSchema,
  folderPathQuery,
  folderRefreshQuery,
  folderSourceSchema,
  isFolderPathAllowed,
} from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { spaceOf } from "../../http/context.js";
import { etagMatches } from "../../http/etag.js";
import { invalid, notFound } from "../../http/errors.js";
import { expandHome } from "./folders.js";

const idParam = z.object({ id: z.uuid() });
const pathQuery = folderPathQuery.extend(folderRefreshQuery.shape);
const rawQuery = folderPathQuery.extend({ space: z.string().optional() });

/** The same policy as `/raw` (a module must not import another): nothing loads. */
const IMAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'";

function allowed(path: string): string {
  if (!isFolderPathAllowed(path)) throw invalid("That path is not allowed.", { reason: "not_allowed" });
  return path;
}

export function folderDiskRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;

  /** The folder's saved path with `~` expanded as POST /api/workspaces does; 404 for any other space's. */
  async function sourcePathOf(req: Parameters<typeof spaceOf>[0], id: string): Promise<string | null> {
    const w = await getWorkspace(spaceOf(req), id);
    if (!w || w.archivedAt) throw notFound("That folder");
    return w.sourcePath ? expandHome(w.sourcePath, ctx.deps.config.hostEnv) : null;
  }

  app.get(
    "/api/workspaces/:id/source",
    { schema: { params: idParam, querystring: folderRefreshQuery, response: { 200: folderSourceSchema } } },
    async (req) =>
      engine.sessions.folderSource(spaceOf(req), req.params.id, {
        sourcePath: await sourcePathOf(req, req.params.id),
        refresh: req.query.refresh === "1",
      }),
  );

  app.get(
    "/api/workspaces/:id/disk/tree",
    { schema: { params: idParam, querystring: pathQuery, response: { 200: folderDiskTreeSchema } } },
    async (req) =>
      engine.sessions.diskTree(spaceOf(req), req.params.id, allowed(req.query.path), {
        sourcePath: await sourcePathOf(req, req.params.id),
        refresh: req.query.refresh === "1",
      }),
  );

  app.get(
    "/api/workspaces/:id/disk/file",
    { schema: { params: idParam, querystring: pathQuery, response: { 200: folderDiskFileSchema } } },
    async (req) =>
      engine.sessions.diskFile(spaceOf(req), req.params.id, allowed(req.query.path), {
        sourcePath: await sourcePathOf(req, req.params.id),
        refresh: req.query.refresh === "1",
      }),
  );

  app.get(
    "/api/workspaces/:id/disk/raw",
    { config: { spaceFromQuery: true }, schema: { params: idParam, querystring: rawQuery } },
    async (req, reply) => {
      const path = allowed(req.query.path);
      if (path === "") throw notFound("That picture");
      const sourcePath = await sourcePathOf(req, req.params.id);
      // A folder is no picture either: 404, like every other non-image.
      const found = await engine.sessions
        .diskImage(spaceOf(req), req.params.id, path, { sourcePath })
        .catch((err: unknown) => {
          if (isEngineError(err, "conflict") && err.detail?.reason === "not_a_file") return null;
          throw err;
        });
      if (!found) throw notFound("That picture");
      const etag = `"${found.sha}"`;
      // The file is the owner's and changes under it: the browser revalidates (the etag makes it cheap).
      reply
        .header("cache-control", "private, no-cache")
        .header("etag", etag)
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", IMAGE_CSP);
      if (etagMatches(req.headers["if-none-match"], etag)) return reply.code(304).send();
      return reply.header("content-type", found.mime).header("content-length", String(found.bytes)).send(found.data);
    },
  );
}
