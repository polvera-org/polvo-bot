// A chat's setup for the composer's strip (workspace-composer plan S4): what it thinks with and
// each folder it works in, with its target branch, its branch and how far behind it is.
import { getThread } from "@polvo/db";
import { threadWorkspaceSchema } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { threadWorkspaceDto } from "../../dto/thread-workspace.js";
import { spaceOf } from "../../http/context.js";
import { conflict, notFound } from "../../http/errors.js";

const idParam = z.object({ id: z.uuid() });

export function threadWorkspaceRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;

  app.get(
    "/api/threads/:id/workspace",
    { schema: { params: idParam, response: { 200: threadWorkspaceSchema } } },
    async (req) => {
      const space = spaceOf(req);
      const t = await getThread(space, req.params.id);
      if (!t) throw notFound("That chat");
      if (t.kind !== "agent") throw conflict("A routine's thread has no folders to pick.");
      return threadWorkspaceDto(await engine.threads.workspace(space, t.id));
    },
  );
}
