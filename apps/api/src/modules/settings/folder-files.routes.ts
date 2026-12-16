// The Folders tab's read-only routes (docs/plans/folders-tab.plan.mdx): a folder's files at the tip
// of its base branch in polvo's own copy. Space-scoped like the folder list; no body carries a host
// path or clone URL. `/raw` serves a file as itself for a preview, a raster image, a PDF or an
// HTML page, under `previewHeaders` (an `<img>` or `<iframe>` sends no headers, so it takes
// `?space=`); anything else, SVG included, is shown as text by `/file`.
import { isEngineError } from "@polvo/engine";
import { folderFileSchema, folderPathQuery, folderTreeSchema, isFolderPathAllowed } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { spaceOf } from "../../http/context.js";
import { etagMatches } from "../../http/etag.js";
import { invalid, notFound } from "../../http/errors.js";
import { previewHeaders } from "../../http/preview-headers.js";

const idParam = z.object({ id: z.uuid() });
const rawQuery = folderPathQuery.extend({ space: z.string().optional() });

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
      if (path === "") throw notFound("That file");
      // A folder is not served either: 404, like every file with no preview.
      const found = await engine.sessions.folderRaw(spaceOf(req), req.params.id, path).catch((err: unknown) => {
        if (isEngineError(err, "conflict") && err.detail?.reason === "not_a_file") return null;
        throw err;
      });
      if (!found) throw notFound("That file");
      const etag = `"${found.sha}"`;
      previewHeaders(reply, found.kind, { mime: found.mime, name: path.slice(path.lastIndexOf("/") + 1) });
      reply.header("etag", etag);
      if (etagMatches(req.headers["if-none-match"], etag)) return reply.code(304).send();
      return reply.header("content-length", String(found.bytes)).send(found.data);
    },
  );
}
