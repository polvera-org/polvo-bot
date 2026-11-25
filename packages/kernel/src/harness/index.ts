// @polvo/kernel/harness: process helpers for harness adapters. An adapter's `start` and `resume`
// call its own `prepare`, then `runHarnessProcess` (one-shot) or `runHarnessDuplex` (a child that
// talks over stdin for its whole life).

export {
  AGENT_BIN_DIR,
  buildHarnessEnv,
  type ComputerEnvOptions,
  type HarnessEnvOptions,
} from "./env.js";
export {
  CHOOM_BIN,
  NO_USERNS,
  PRLIMIT_BIN,
  PYTHON_BIN,
  RUN_OOM_SCORE,
  SETPRIV_BIN,
  binOutsideHomeError,
  describeLimitStop,
  dropPrivileges,
  eventQueue,
  execCapture,
  probeChildCaps,
  spawnHarness,
  withOomScore,
  withProcessLimits,
  type EventQueue,
  type ExecResult,
  type ProcExit,
  type SpawnFn,
  type SpawnHarnessOptions,
  type SpawnedHarness,
} from "./proc.js";
export { createJsonLineParser, parseJsonLine } from "./jsonl.js";
export { frameNonce, runContextBlock, withRunContext } from "./context.js";
export { failedHandle, runHarnessProcess, type ProcessRunOptions } from "./run.js";
export { runHarnessDuplex, type DuplexRunOptions, type HarnessTransport } from "./duplex.js";
export { createRunWatchdog, type RunWatchdog } from "./watchdog.js";
export { RunNetwork, type RunNetworkService } from "./run-network.js";
export {
  RunPermissions,
  type RunPermissionRequest,
  type RunPermissionsService,
} from "./run-permissions.js";
export { addRunUserHold, holdRunUser, withRunUser, type RunUserHold } from "./run-user-holds.js";
export {
  BILLING_KEY,
  DEFAULT_SUBSCRIPTION_MAX_TURNS,
  DEFAULT_SUBSCRIPTION_TIMEOUT_MIN,
  SUBSCRIPTION_MAX_TURNS_KEY,
  SUBSCRIPTION_TIMEOUT_MIN_KEY,
  billingFromSettings,
  billingSettingsFields,
} from "./billing.js";
