export { checkAddress, embeddedV4, isPublicAddress } from "./address.js";
export type { AddressVerdict } from "./address.js";
export {
  checkHost,
  egressPolicy,
  hostAllowed,
  isLocalName,
  normalizeHost,
  normalizeHostPattern,
} from "./policy.js";
export type { EgressPolicy, PolicyVerdict } from "./policy.js";
export { createEgressProxy } from "./proxy.js";
export {
  CREDENTIAL_GRANT_MAX_LIFETIME_MS,
  CREDENTIAL_REVOKE_GRACE_MS,
  CREDENTIAL_UPSTREAM_TIMEOUT_MS,
  DEFAULT_MODEL_PROXY_PORT,
  MODEL_PROXY_MAX_BODY,
  createModelProxy,
  parseCredentialTarget,
} from "./model-proxy.js";
export type {
  CredentialProxyAuth,
  CredentialProxyGrant,
  CredentialProxyUsage,
  CredentialTarget,
  IssuedCredentialGrant,
  ModelProxy,
  ModelProxyOptions,
} from "./model-proxy.js";
export type {
  EgressDecision,
  EgressProxy,
  EgressProxyOptions,
  EgressRefusal,
  Resolver,
} from "./proxy.js";
