// @polvo/kernel: the plugin runtime and every contract a plugin, the engine or the automation
// runner builds against. Imports `zod` and node builtins only.
//
//   @polvo/kernel          contracts, service keys, run events, createKernel
//   @polvo/kernel/harness  process helpers for harness adapters
//   @polvo/kernel/testing  fakes and conformance suites

export * from "./types.js";
export * from "./errors.js";
export * from "./guard.js";
export * from "./kernel.js";
export * from "./plugin.js";
export * from "./services.js";
export * from "./points/harness.js";
export * from "./points/run-events.js";
export * from "./points/tool.js";
export * from "./points/channel.js";
export * from "./points/node.js";
export * from "./points/graph.js";
export * from "./points/bundle.js";
export * from "./points/ui.js";
export * from "./points/secrets.js";
export * from "./points/voice.js";
export * from "./points/evals.js";
export * from "./points/static-folders.js";
export { manifestSchema, pluginUsesSchema, SEMVER_RE } from "./manifest.js";
export { createKernel, validateManifest } from "./runtime/kernel.js";
export { createServices } from "./runtime/services.js";
export { createEventBus } from "./runtime/events.js";
export { DEGRADED_AFTER, FAILURE_WINDOW_MS } from "./runtime/failures.js";
export { SPACE_BOUND_SERVICES } from "./runtime/scoped-services.js";
export {
  CHECK_MS,
  DISPOSE_WAIT_MS,
  MIN_NEXT_MS,
  MIN_POLL_INTERVAL_MS,
  RUN_TIMEOUT_MS,
} from "./runtime/jobs.js";
