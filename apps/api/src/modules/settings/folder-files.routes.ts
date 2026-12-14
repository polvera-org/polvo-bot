// The Folders tab's read-only routes (docs/plans/folders-tab.plan.mdx): a folder's files at the tip
// of its base branch in polvo's own copy. Space-scoped like the folder list; no body carries a host
// path or clone URL. `/raw` serves a raster image only (an `<img src>` sends no headers, so it
// takes `?space=`); anything else, SVG included, is shown as text by `/file`.
import { isEngineError } from "@polvo/engine";
import { folderFileSchema, folderPathQuery, folderTreeSchema, isFolderPathAllowed } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { spaceOf } from "../../http/context.js";
import { etagMatches } from "../../http/etag.js";
import { invalid, notFound } from "../../http/errors.js";

const idParam = z.object({ id: z.uuid() });
const rawQuery = folderPathQuery.extend({ space: z.string().optional() });

/** The same policy as the run image route (a module must not import another): nothing loads. */
const IMAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'";

function allowed(path: string): string {
  if (!isFolderPathAllowed(path)) throw invalid("That path is not allowed.", { reason: "not_allowed" });
  return path;
}

export function folderFilesRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;

  app.get(
    "/api/workspaces/:id/tree",
    { schema: { params: idParam, querystring: folderPathQuery, response: { 200: folderTreeSchema } } },
    async (req) => engine.sessions.folderTree(spaceOf(req), req.params.id, allowed(req.query.path)),
  );

  app.get(
    "/api/workspaces/:id/file",
    { schema: { params: idParam, querystring: folderPathQuery, response: { 200: folderFileSchema } } },
    async (req) => engine.sessions.folderFile(spaceOf(req), req.params.id, allowed(req.query.path)),
  );

  app.get(
    "/api/workspaces/:id/raw",
    { config: { spaceFromQuery: true }, schema: { params: idParam, querystring: rawQuery } },
    async (req, reply) => {
      const path = allowed(req.query.path);
      if (path === "") throw notFound("That picture");
      // A folder is no picture either: 404, like every other non-image.
      const found = await engine.sessions.folderImage(spaceOf(req), req.params.id, path).catch((err: unknown) => {
        if (isEngineError(err, "conflict") && err.detail?.reason === "not_a_file") return null;
        throw err;
      });
      if (!found) throw notFound("That picture");
      const etag = `"${found.sha}"`;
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
