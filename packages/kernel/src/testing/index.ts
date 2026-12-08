// @polvo/kernel/testing: fakes for everything a plugin or the engine depends on, and the
// conformance suites each plugin step runs against its own implementation. No database, no
// network, no test-runner dependency.

export { createMemoryLogger, type LogEntry, type MemoryLogger } from "./logger.js";
export { createFakeSecrets, FakeSecretLeakError, type FakeSecrets } from "./fake-secrets.js";
export {
  createMemoryPluginStateStore,
  createTestHost,
  testSpace,
  type MemoryPluginStateStore,
  type TestHost,
  type TestHostOptions,
} from "./host.js";
export {
  REDACTED,
  createFakeRedactor,
  createFakeServices,
  type FakeApprovals,
  type FakeAudit,
  type FakeBudget,
  type FakeIntake,
  type FakeRedactor,
  type FakeRuns,
  type FakeSegment,
  type FakeServices,
  type FakeSessions,
  type FakeTools,
} from "./fake-services.js";
export { createFakeSandbox, type FakeSandbox, type FakeSandboxStep } from "./fake-sandbox.js";
export { createFakeAgentFiles, type FakeAgentFiles } from "./fake-agent-files.js";
export {
  FAKE_FAST_MODEL_REPLY,
  createFakeFastModel,
  type FakeFastModel,
  type FakeFastModelTurn,
} from "./fake-fast-model.js";
export {
  createFakeBundledAgents,
  createFakeManagedWorkspaces,
  type FakeBundledAgents,
  type FakeManagedWorkspace,
  type FakeManagedWorkspaces,
} from "./fake-managed-workspaces.js";
export { createFakePluginFailures, type FakePluginFailures } from "./fake-plugin-failures.js";
export {
  createFakeVoiceControl,
  createMemoryVoiceKeys,
  type FakeVoiceControl,
  type MemoryVoiceKeys,
} from "./fake-voice.js";
export { createFakeJobClock, type FakeJobClock } from "./fake-job-clock.js";
export {
  AGENT_BROWSER_SHIM,
  BROWSER_PAGE_RGB,
  BROWSER_PAGE_TITLE,
  browserCommands,
  browserMissing,
  readPng,
  serveTestPage,
  shareOf,
  type Png,
  type TestPage,
} from "./browser.js";
export {
  FAKE_ACP_PATH,
  FAKE_CAPABILITIES,
  FAKE_CLI_PATH,
  FAKE_MODELS,
  createFakeHarness,
  fakeScripts,
  type FakeHarness,
  type FakeHarnessOptions,
  type FakeMode,
  type FakeScript,
  type FakeStep,
  type FakeToolResult,
} from "./fake-harness.js";
export {
  assertRunLog,
  checkRunLog,
  collectRun,
  listFiles,
  removeRunDirs,
  tempRunRequest,
} from "./runs.js";
export {
  ConformanceError,
  registerConformance,
  runConformance,
  type ConformanceCase,
} from "./conformance/core.js";
export {
  HARNESS_SCENARIOS,
  harnessConformance,
  runHarnessConformance,
  type HarnessFixtures,
  type HarnessScenario,
} from "./conformance/harness.js";
export { createToolContext, toolConformance, type ToolFixtures } from "./conformance/tool.js";
export { channelConformance, type ChannelFixtures } from "./conformance/channel.js";
export { createNodeRunContext, nodeConformance, type NodeFixtures } from "./conformance/node.js";
export { pluginConformance, type PluginFixtures } from "./conformance/plugin.js";
export {
  createFakeLauncher,
  type FakeExecAnswer,
  type FakeLauncher,
  type FakeLauncherOptions,
  type FakeLaunchCall,
} from "./fake-launcher.js";
export { launcherConformance, type LauncherConformanceOptions } from "./conformance/launcher.js";
// The local launcher's own pieces, for tests that assert its command line or start a child
// beside it. Production code goes through a `Launcher` (@polvo/kernel/harness), which no longer
// exports these.
export { SETPRIV_BIN, dropPrivileges, spawnHarness, withRunUser } from "../harness/local/index.js";
export { probeChildCaps } from "../harness/proc.js";
