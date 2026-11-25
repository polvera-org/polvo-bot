// @polvo/plugin-research: the research pipeline as tools, automation steps and a bundled routine.
export {
  createResearchPlugin,
  researchPlugin,
  PLUGIN_ID,
  type ResearchPluginOptions,
} from "./plugin.js";
export {
  bundle,
  digest,
  digestGraph,
  editor,
  listings,
  KEYS,
  type Listing,
} from "./bundle/index.js";
export {
  parseConfig,
  settings,
  SLOTS,
  THOROUGHNESS,
  type ResearchConfig,
  type Source,
  type Topic,
} from "./config.js";
export {
  buildContributions,
  runKeyOf,
  stageOutput,
  STAGE_SPECS,
  type StageOutput,
  type ToolDeps,
} from "./tools.js";
export { httpClients } from "./clients/http.js";
export { ClientError, type ClientFactory, type Clients } from "./clients/types.js";
export { ResearchError, type ResearchErrorCode } from "./errors.js";
export { spaceStore, type Store } from "./store/db.js";
export { STAGES, type Stage } from "./store/runs.js";
