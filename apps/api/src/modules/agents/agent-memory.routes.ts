// An agent's memory folder, read-only (agent memory design, phase 2): every regular file with its
// size and modified time, links never followed. Empty when the agent has written nothing yet.
import { memoryFolderSchema } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { memoryFolderDto } from "../../dto/memory.js";
import { spaceOf } from "../../http/context.js";

const idParam = z.object({ id: z.uuid() });

export function agentMemoryRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;

  app.get(
    "/api/agents/:id/memory",
    { schema: { params: idParam, response: { 200: memoryFolderSchema } } },
    async (req) => memoryFolderDto(req.params.id, await engine.memory.folder(spaceOf(req), req.params.id)),
  );
}
