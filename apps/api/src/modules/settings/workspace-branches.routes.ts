// A folder's branches for the composer (workspace-composer plan S3): newest first, never the app's
// own agent/* branches, `refresh=true` fetches the remote first. 409 not_git / not_ready.
import { workspaceBranchesSchema } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { spaceOf } from "../../http/context.js";

const idParam = z.object({ id: z.uuid() });
const branchesQuery = z.object({
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  refresh: z.enum(["true", "false"]).optional(),
});

export function workspaceBranchesRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;
  app.get(
    "/api/workspaces/:id/branches",
    { schema: { params: idParam, querystring: branchesQuery, response: { 200: workspaceBranchesSchema } } },
    async (req) => {
      const { q, limit, refresh } = req.query;
      return engine.sessions.workspaceBranches(spaceOf(req), req.params.id, {
        ...(q ? { q } : {}),
        ...(limit !== undefined ? { limit } : {}),
        refresh: refresh === "true",
      });
    },
  );
}
