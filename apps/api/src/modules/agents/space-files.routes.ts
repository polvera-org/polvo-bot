// The space's own files root, read-only (folders tab plan, "The space's own root"): shared
// knowledge and each agent's memory, named by handle. Any space member reads; no body carries an
// id, the space's hex or a host path (the engine answers in handles and root-relative paths).
import {
  isSpaceFilesPathAllowed,
  spaceFilesFileSchema,
  spaceFilesPathQuery,
  spaceFilesRootsSchema,
  spaceFilesTreeSchema,
} from "@polvo/shared";

import type { RouteContext, ZApp } from "../../app.js";
import { spaceOf } from "../../http/context.js";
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
}
