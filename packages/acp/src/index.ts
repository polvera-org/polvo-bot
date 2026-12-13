// @polvo/acp: the base every ACP harness plugin builds on (design docs/plans/acp.design.md §3).
// A plugin writes an `AcpProfile` and calls `createAcpHarness(profile, options)`. The scripted
// agent and conformance fixtures for its tests are in `@polvo/acp/testing`.
export { createAcpHarness, acpBilling, type AcpHarness } from "./harness.js";
export type {
  AcpAuth,
  AcpCompaction,
  AcpAuthLender,
  AcpAuthProfile,
  AcpFailure,
  AcpHomes,
  AcpLink,
  AcpPluginOptions,
  AcpProfile,
  LaunchInput,
  SessionInput,
  ToolCallView,
} from "./profile.js";
export { AcpError, type AcpErrorCode } from "./errors.js";
export {
  APPROVALS_KEY,
  approvalsFromSettings,
  approvalsSettingsField,
} from "./settings.js";
export { answerFor, landedIn, permissionRequest, UNFOLLOWABLE, unasked } from "./bridge.js";
export { readOnlyCommand } from "./read-only.js";
export { modeOf } from "./events.js";
export { ATTACHMENTS_LINE, MODE_REPORT_MS, SETUP_TIMEOUT_MS, promptText } from "./session.js";
export { SKILLS_KEEP_MS, placeSkillFiles, removePerRunFolder, stripControlFiles, type LocalOps } from "./local.js";
export {
  SKILLS_INDEX_DESCRIPTION_MAX,
  SKILLS_INDEX_HEAD,
  acpSkillsIndex,
  acpSkillsRoot,
  skillDirName,
  skillFiles,
  skillMarkdown,
  skillsIndex,
  skillsRootOf,
  type SkillFile,
} from "./skills.js";
export { acpComputerRun, checkComputerLaunch, HARNESS_ROOT, type ComputerLaunch } from "./computer.js";
export { loginEnv, plainText, type AcpLoginRecipe, type AcpLoginView } from "./login.js";
