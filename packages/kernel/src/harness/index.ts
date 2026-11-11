// @polvo/kernel/harness: process helpers for harness adapters. An adapter's `start` and `resume`
// call its own `prepare`, then `runHarnessProcess`.

export { buildHarnessEnv, type HarnessEnvOptions } from "./env.js";
export {
  SETPRIV_BIN,
  dropPrivileges,
  eventQueue,
  execCapture,
  probeChildCaps,
  spawnHarness,
  type EventQueue,
  type ExecResult,
  type ProcExit,
  type SpawnFn,
  type SpawnHarnessOptions,
  type SpawnedHarness,
} from "./proc.js";
export { createJsonLineParser, parseJsonLine } from "./jsonl.js";
export { failedHandle, runHarnessProcess, type ProcessRunOptions } from "./run.js";
export { createRunWatchdog, type RunWatchdog } from "./watchdog.js";
export { RunNetwork, type RunNetworkService } from "./run-network.js";
