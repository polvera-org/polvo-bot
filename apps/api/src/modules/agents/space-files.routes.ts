// The space's own files root (folders tab plan, "The space's own root"): shared knowledge and each
// live agent's memory, named by handle. Any space member reads; only the space's owner saves over
// a file or deletes one. No body carries an id, the space's hex or a host path (the engine answers
// in handles and root-relative paths).
import {
  isSpaceFilesPathAllowed,
  spaceFilesDeleteSchema,
  spaceFilesFileSchema,
  spaceFilesPathQuery,
  spaceFilesRootsSchema,
  spaceFilesTreeSchema,
  spaceFilesWriteBody,
} from "@polvo/shared";

import type { RouteContext, ZApp } from "../../app.js";
import { requireSpaceOwner, spaceOf } from "../../http/context.js";
import { invalid } from "../../http/errors.js";

function allowed(path: string): string {
  if (!isSpaceFilesPathAllowed(path)) throw invalid("That path is not allowed.", { reason: "not_allowed" });
  return path;
}

export function spaceFilesRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;

  app.get(
    "/api/space-files/roots",
    { schema: { response: { 200: spaceFilesRootsSchema } } },
    async (req) => ({ roots: await engine.spaceFiles.roots(spaceOf(req)) }),
  );

  app.get(
    "/api/space-files/tree",
    { schema: { querystring: spaceFilesPathQuery, response: { 200: spaceFilesTreeSchema } } },
    async (req) => engine.spaceFiles.tree(spaceOf(req), allowed(req.query.path)),
  );

  app.get(
    "/api/space-files/file",
    { schema: { querystring: spaceFilesPathQuery, response: { 200: spaceFilesFileSchema } } },
    async (req) => engine.spaceFiles.file(spaceOf(req), allowed(req.query.path)),
  );

  // A save carries the version the edit started from: a file changed since is 409 `conflict`.
  app.put(
    "/api/space-files/file",
    { schema: { body: spaceFilesWriteBody, response: { 200: spaceFilesFileSchema } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can edit these files.");
      const { path, text, version } = req.body;
      return engine.spaceFiles.write(spaceOf(req), allowed(path), text, version);
    },
  );

  app.delete(
    "/api/space-files/file",
    { schema: { querystring: spaceFilesPathQuery, response: { 200: spaceFilesDeleteSchema } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can delete these files.");
      return engine.spaceFiles.remove(spaceOf(req), allowed(req.query.path));
    },
  );
}
