export { checkAddress, embeddedV4, isPublicAddress } from "./address.js";
export type { AddressVerdict } from "./address.js";
export {
  EGRESS_ALLOW_ENV,
  checkHost,
  egressAllowFromEnv,
  egressPolicy,
  hostAllowed,
  isLocalName,
  normalizeHost,
} from "./policy.js";
export type { EgressPolicy, PolicyVerdict } from "./policy.js";
export { createEgressProxy } from "./proxy.js";
export {
  DEFAULT_MODEL_PROXY_PORT,
  MODEL_PROXY_MAX_BODY,
  createModelProxy,
} from "./model-proxy.js";
export type { ModelProxy, ModelProxyOptions } from "./model-proxy.js";
export type {
  EgressDecision,
  EgressProxy,
  EgressProxyOptions,
  EgressRefusal,
  Resolver,
} from "./proxy.js";
