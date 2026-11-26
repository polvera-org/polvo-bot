// The harness CLI installer of the workspace container (design amendment 1). See installer.ts.
export { HARNESS_ROOT, createHarnessInstaller, hostArch } from "./installer.js";
export type {
  HarnessArch,
  HarnessInstallStatus,
  HarnessInstaller,
  HarnessInstallerOptions,
  HarnessRecipe,
  InstallPhase,
  RecipeStep,
} from "./installer.js";
export { InstallFailure } from "./fetch.js";
export {
  CLAUDE_DOWNLOADS,
  CURSOR_DOWNLOADS,
  claudeRecipe,
  cursorRecipe,
  dearmor,
  verifyDetached,
} from "./recipes.js";
export type { ClaudePin, CursorPin } from "./recipes.js";
export { NPM_REGISTRY, npmRecipe } from "./npm.js";
export type { NpmPin } from "./npm.js";
