// What a run changed in its agent's memory (agent memory design, phase 2): the files with their
// diffs, and the undo, a new commit in the space's memory repository. Any member reads; only the
// space's owner undoes. A run that changed no memory (an untrusted run never does) is a 404.
import { runMemoryChangesSchema, runMemoryUndoResultSchema } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { runMemoryChangesDto } from "../../dto/memory.js";
import { runDto } from "../../dto/map.js";
import { requireSpaceOwner, spaceOf } from "../../http/context.js";

const idParam = z.object({ id: z.uuid() });

export function runMemoryRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;

  app.get(
    "/api/runs/:id/memory",
    { schema: { params: idParam, response: { 200: runMemoryChangesSchema } } },
    async (req) => runMemoryChangesDto(await engine.memory.changes(spaceOf(req), req.params.id)),
  );

  app.post(
    "/api/runs/:id/memory/undo",
    { schema: { params: idParam, response: { 200: runMemoryUndoResultSchema } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can undo an agent's memory.");
      const r = await engine.memory.undo(spaceOf(req), req.params.id);
      return { run: runDto(r.run), files: r.files };
    },
  );
}
