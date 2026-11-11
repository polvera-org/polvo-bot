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
export { createKernel, validateManifest } from "./runtime/kernel.js";
export { createServices } from "./runtime/services.js";
export { createEventBus } from "./runtime/events.js";
