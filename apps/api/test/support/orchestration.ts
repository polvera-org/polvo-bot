// Orchestration in a test world (design 11.8): the extension registered on the world's engine and
// provided on its kernel, as `compose.ts` does it, with a short batch window. `world.ts` builds its
// own engine and does not know orchestration; this file adds it without editing that one.
import { OrchestrationService, createOrchestration } from "@polvo/engine";
import type { Orchestration, OrchestrationConfig } from "@polvo/engine";

import type { World } from "./world.js";

export function withOrchestration(world: World, config: Partial<OrchestrationConfig> = {}): Orchestration {
  const orchestration = createOrchestration(world.engine, { reportBatchMs: 20, ...config });
  world.engine.extend(orchestration.extension);
  world.kernel.services.provide(OrchestrationService, orchestration);
  return orchestration;
}
