// 1. Find. A disabled plugin's tools are not in the space's registry.
import type { Registered, SpaceRef, ToolDef, ToolOutcome } from "@polvo/kernel";

import type { RunScope } from "../scope.js";
import type { CallVia, PipelineCall, ToolPipelineDeps } from "./types.js";
import { refused } from "./types.js";

export const onSurface = (tool: ToolDef, surface: "agent" | "automation"): boolean =>
  !tool.surface || tool.surface.includes(surface);

/**
 * The registered tool, or a refusal when the space has none by that name on the caller's surface.
 * A voice call's talker speaks for the agent, so it is on the agent surface.
 */
export function findTool(
  deps: ToolPipelineDeps,
  space: SpaceRef,
  call: PipelineCall,
  scope: RunScope | null,
  via: CallVia | null = null,
): Registered<ToolDef> | ToolOutcome {
  const found = deps.registry(space.id).tool(call.tool);
  const surface = scope || via ? "agent" : "automation";
  if (!found || !onSurface(found.value, surface))
    return refused("unavailable", `There is no tool "${call.tool}" in this space.`);
  return found;
}
