// @polvo/plugin-antigravity: Google's Antigravity CLI (`agy acp`) as a harness, on `@polvo/acp`.
export {
  antigravityPlugin,
  createAntigravityPlugin,
  hostSettings,
  ANTIGRAVITY_API_KEY_SLOT,
  ANTIGRAVITY_FACTS,
  ANTIGRAVITY_PLUGIN_ID,
} from "./plugin.js";
export {
  antigravityAppTool,
  antigravityDescribe,
  antigravityHomes,
  antigravityLinks,
  antigravityProfile,
  signInDir,
  AGY_AUTO_UPDATE_OFF,
  ANTIGRAVITY_LOGIN_STORE,
  AGY_TOKEN_FILE,
  ANTIGRAVITY_CAPABILITIES,
  ANTIGRAVITY_ID,
  ANTIGRAVITY_MODEL_HOSTS,
  ANTIGRAVITY_NO_READ_ONLY,
  type AcpLink,
} from "./profile.js";
export { ANTIGRAVITY_DEFAULT_MODEL, ANTIGRAVITY_MODELS } from "./models.js";
export {
  antigravityLoginReader,
  antigravityLoginRecipe,
  checkAntigravityCode,
  ANTIGRAVITY_LOGIN_FAILED,
  ANTIGRAVITY_LOGIN_HOSTS,
} from "./login.js";
export { ANTIGRAVITY_CLI_PIN, ANTIGRAVITY_MANIFESTS, type AntigravityPin } from "./pin.js";
export {
  antigravityRecipe,
  antigravityUrl,
  ANTIGRAVITY_BIN,
  ANTIGRAVITY_DOWNLOADS,
  type AntigravityRecipe,
  type AntigravityRecipeStep,
  type InstallFailureOf,
} from "./recipe.js";
