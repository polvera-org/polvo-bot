/**
 * @polvo/site-kit: the page template and the `polvo-site` CLI an agent runs in its checkout.
 * See README.md (how it works) and AGENT_GUIDE.md (what an agent reads).
 */
export { buildSite, relativizeHtml, type BuildOptions, type BuildResult } from "./build.js";
export { packSite, type PackResult } from "./pack.js";
export { newSite, loadBlockDocs, formatBlockIndex, findBlockDoc, type BlockDoc } from "./scaffold.js";
export { parseManifest, readManifest, SITE_NAME_RE, type SiteManifest, type SitePage } from "./manifest.js";
export { runCli, USAGE, type CliIo } from "./cli.js";
export {
  SiteError,
  SITE_ERROR_CODES,
  PROGRESS_PREFIX,
  MANIFEST_FILE,
  DEFAULT_SITE_DIR,
  DEFAULT_OUT_DIR,
  CACHE_DIR,
  TEMPLATE_DIR,
  KIT_DIR,
  type SiteErrorCode,
} from "./common.js";
