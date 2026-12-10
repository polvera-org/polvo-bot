// @polvo/kernel/harness: process helpers for harness adapters. An adapter's `start` and `resume`
// call its own `prepare`, then `runHarnessProcess` (one-shot) or `runHarnessDuplex` (a child that
// talks over stdin for its whole life). Every process starts through a `Launcher`: the bound one
// (`currentLauncher`), the local launcher unless the host bound another; a harness run through
// the one bound for runs (`currentRunLauncher`), when the host bound one.

export {
  AGENT_BIN_DIR,
  browserSocketDir,
  buildHarnessEnv,
  type ComputerEnvOptions,
  type HarnessEnvOptions,
} from "./env.js";
export {
  HOST,
  LauncherError,
  groupOf,
  runIdentity,
  type Capability,
  type ExecOutcome,
  type ExecSpec,
  type HostEndpoint,
  type LaunchExit,
  type LaunchFolder,
  type LaunchFolderRole,
  type LaunchHandle,
  type LaunchIdentity,
  type LaunchNetwork,
  type LaunchSpec,
  type Launcher,
  type LauncherCapabilities,
  type ReapResult,
} from "./launcher.js";
export { checkLaunchSpec, launchNetworkOf, launchSpecOf } from "./launch-spec.js";
export { bindLauncher, bindRunLauncher, currentLauncher, currentRunLauncher } from "./bound.js";
export {
  createLocalLauncher,
  localUidBusy,
  type LocalLauncher,
  type LocalLauncherOptions,
} from "./local/index.js";
export { describeLimitStop, execCapture, type ExecResult } from "./proc.js";
export { binOutsideHomeError } from "./launch-spec.js";
export { eventQueue, type EventQueue } from "./queue.js";
export { createJsonLineParser, createLineSplitter, linesOf, parseJsonLine } from "./jsonl.js";
export { frameNonce, runContextBlock, withRunContext } from "./context.js";
export { failedHandle, runHarnessProcess, type ProcessRunOptions } from "./run.js";
export { runHarnessDuplex, type DuplexRunOptions, type HarnessTransport } from "./duplex.js";
export { createRunWatchdog, type RunWatchdog } from "./watchdog.js";
export { addRunUserHold, type RunUserHold } from "./local/index.js";
// The fixed text of the local launcher's `sweep`, for tests that read it.
export { BUSY_SCRIPT, KILL_SCRIPT, STOP_SCRIPT } from "./local/index.js";
// What a child that ended left behind (`describeLimitStop` reads it); the user namespace filter
// and the python a sandbox step's network setup runs (engine sandbox/netns.ts); the spawn stand-in
// a test hands `createLocalLauncher`. The rest of the local launcher stays inside it.
export { NO_USERNS, PYTHON_BIN, type ProcExit, type SpawnFn } from "./local/index.js";
export {
  BILLING_KEY,
  DEFAULT_SUBSCRIPTION_MAX_TURNS,
  DEFAULT_SUBSCRIPTION_TIMEOUT_MIN,
  SUBSCRIPTION_MAX_TURNS_KEY,
  SUBSCRIPTION_TIMEOUT_MIN_KEY,
  billingFromSettings,
  billingSettingsFields,
} from "./billing.js";
