// Where the pipeline reports a plugin's tool failures (design §5.1, H-04). The sink is looked up
// on each call: the host provides it after the engine is built, and tests may not provide one.
import type { PluginFailureSink } from "@polvo/kernel";
import { PluginFailures, noopPluginFailures } from "@polvo/kernel";

import type { ToolPipelineDeps } from "./types.js";

const NOOP = noopPluginFailures();

export const failuresOf = (deps: Pick<ToolPipelineDeps, "services">): PluginFailureSink =>
  deps.services.maybe(PluginFailures) ?? NOOP;
