// @polvo/base: the error base and the small helpers every package shares. Isomorphic (no node
// builtins); the node-only helpers are in `@polvo/base/node`.
export { CodedError, isCodedError } from "./errors.js";
export type { CodedErrorOptions } from "./errors.js";
export { clip, errorMessage, isRecord, slugify } from "./text.js";
export { sleep } from "./time.js";
export { isHtmlPreviewPath } from "./file-preview.js";

/**
 * What a routine's `core.prompt_agent` step holds as its `agentId` to ask the space's main agent,
 * whoever it is when the step runs (`getMainAgent` in `@polvo/db`). Bundled routines use it, so an
 * installed copy is the same graph in every space and follows a change of main agent.
 */
export const MAIN_AGENT_REF = "main";
export {
  CREDENTIAL_PROXY_DEFAULTS,
  CREDENTIAL_PROXY_PROVIDERS,
  CREDENTIAL_PROXY_SPECS,
  CREDENTIAL_PROXY_TOKEN_PATTERN,
  CREDENTIAL_PROXY_TOKEN_PREFIX,
  PROXYABLE_CREDENTIAL_TYPES,
  PROXY_ROUTE_WILDCARD_MIN_SEGMENTS,
  isBlockedManagementPath,
  isCredentialProxyToken,
  isProxyRouteAllowed,
  matchCredentialProxyProvider,
  primaryConcreteHost,
} from "./credential-proxy.js";
export type { CredentialProxyProvider, CredentialProxySpec } from "./credential-proxy.js";
export { MODEL_ID, modelIdsFromSetting, modelPriceLines, modelPricesFromSetting, parseModelPriceLine, providerSettingsKeys } from "./model-settings.js";
export * from "./evals.js";
export {
  ATTACHMENT_NAME_MAX,
  MAX_ATTACHMENT_BYTES,
  attachmentPreviewOf,
  detectMediaType,
  safeAttachmentName,
} from "./file-preview.js";
export type { AttachmentPreview } from "./file-preview.js";
