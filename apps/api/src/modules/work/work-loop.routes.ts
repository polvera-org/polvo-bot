// The Work loop's goals (work loop first run design 2.4): what `work-loop.md` in the space's shared
// memory folder holds, for the routine's page. One fixed note, no path from the request; read with
// every path rule of `@polvo/workspaces` and redacted by the engine. A read, open to any member of
// the space like the Work strip: goals change only in the owner's chat with the main agent.
import { readNoteGoals } from "@polvo/engine";
import { workLoopGoalsSchema } from "@polvo/shared";

import type { RouteContext, ZApp } from "../../app.js";
import { workLoopGoalsDto } from "../../dto/memory.js";
import { spaceOf } from "../../http/context.js";

export function workLoopRoutes(app: ZApp, ctx: RouteContext): void {
  const { engine } = ctx.deps;

  app.get("/api/work-loop/goals", { schema: { response: { 200: workLoopGoalsSchema } } }, async (req) =>
    workLoopGoalsDto(await readNoteGoals((space, name) => engine.memory.sharedNote(space, name), spaceOf(req))),
  );
}
