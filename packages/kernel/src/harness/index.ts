// @polvo/kernel/harness: process helpers for harness adapters. An adapter's `start` and `resume`
// call its own `prepare`, then `runHarnessProcess` (one-shot) or `runHarnessDuplex` (a child that
// talks over stdin for its whole life). Every process starts through a `Launcher`: the bound one
// (`currentLauncher`), the local launcher unless the host bound another.

export {
  AGENT_BIN_DIR,
  buildHarnessEnv,
  type ComputerEnvOptions,
  type HarnessEnvOptions,
} from "./env.js";
export {
  HOST,
  LauncherError,
  runIdentity,
  type Capability,
  type ExecOutcome,
  type ExecSpec,
  type HostEndpoint,
  type LaunchExit,
  type LaunchFolder,
  type LaunchHandle,
  type LaunchIdentity,
  type LaunchNetwork,
  type LaunchSpec,
  type Launcher,
  type LauncherCapabilities,
  type ReapResult,
} from "./launcher.js";
export { checkLaunchSpec, launchNetworkOf, launchSpecOf } from "./launch-spec.js";
export { bindLauncher, currentLauncher } from "./bound.js";
export {
  createLocalLauncher,
  localUidBusy,
  type LocalLauncher,
  type LocalLauncherOptions,
} from "./local/index.js";
export {
  binOutsideHomeError,
  describeLimitStop,
  eventQueue,
  execCapture,
  probeChildCaps,
  type EventQueue,
  type ExecResult,
  type ProcExit,
} from "./proc.js";
export { createJsonLineParser, createLineSplitter, linesOf, parseJsonLine } from "./jsonl.js";
export { frameNonce, runContextBlock, withRunContext } from "./context.js";
export { failedHandle, runHarnessProcess, type ProcessRunOptions } from "./run.js";
export { runHarnessDuplex, type DuplexRunOptions, type HarnessTransport } from "./duplex.js";
export { createRunWatchdog, type RunWatchdog } from "./watchdog.js";
export { addRunUserHold, type RunUserHold } from "./local/index.js";
// Kept for the engine's sandbox and recovery until they call `Launcher.sweep` and `Launcher.reap`.
export {
  BUSY_SCRIPT,
  KILL_SCRIPT,
  STOP_SCRIPT,
  inspectProcess,
  parseElapsed,
  stopOrphanProcess,
  type OrphanProcessResult,
  type ProcessInfo,
} from "./local/index.js";
// The local launcher's pieces, still used outside it until every caller goes through a
// `Launcher`. Lint rule `polvo/no-spawn` refuses each of these names outside the files that wait
// for that (eslint.config.js). `NO_USERNS`, `PYTHON_BIN` (sandbox/netns.ts) and `SpawnFn` (tests)
// stay.
export {
  CHOOM_BIN,
  NO_USERNS,
  PRLIMIT_BIN,
  PYTHON_BIN,
  RUN_OOM_SCORE,
  SETPRIV_BIN,
  dropPrivileges,
  holdRunUser,
  spawnHarness,
  withOomScore,
  withProcessLimits,
  withRunUser,
  type SpawnFn,
  type SpawnHarnessOptions,
  type SpawnedHarness,
} from "./local/index.js";
export {
  BILLING_KEY,
  DEFAULT_SUBSCRIPTION_MAX_TURNS,
  DEFAULT_SUBSCRIPTION_TIMEOUT_MIN,
  SUBSCRIPTION_MAX_TURNS_KEY,
  SUBSCRIPTION_TIMEOUT_MIN_KEY,
  billingFromSettings,
  billingSettingsFields,
} from "./billing.js";
