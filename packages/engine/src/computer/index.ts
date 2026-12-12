// The agent's computer (design docs/plans/agent-computer.design.md): the credential broker, the
// tools a computer run is not offered, and the egress log.
export {
  BROKER_AUDIT_ACTION,
  BROKER_GH_PATH,
  BROKER_GIT_MAX_BODY,
  BROKER_HOSTS,
  BROKER_MAX_LENDS,
  BROKER_PATH,
  BROKER_PUSH_PATH,
  createCredentialBroker,
  parseCredentialRequest,
  repoOfPath,
  writeBrokerTokenFile,
} from "./broker.js";
export type {
  BrokerGrant,
  CredentialBroker,
  CredentialBrokerDeps,
  IssuedBrokerToken,
} from "./broker.js";
export {
  COMPUTER_HIDDEN_TOOLS,
  HIDDEN_TOOL_MESSAGE,
  computerToolNames,
  hiddenFromComputer,
} from "./tools.js";
export { EGRESS_FLUSH_MS, createEgressLog } from "./egress-log.js";
export type { EgressLog, EgressLogDeps } from "./egress-log.js";
export { PR_READ_TIMEOUT_MS, childPrEnv, childPushGrant, prPushEnv, readPrBranch, runPrEnv } from "./pr-branch.js";
export type { ChildPushGrant } from "./pr-branch.js";
export { decideGh, ghCommand, withHead } from "./gh-policy.js";
export { BUILTIN_PROTECTED, decideRefUpdate, decideUpdates, protectedNames } from "./push-policy.js";
export type { ChildGrant, PushPolicyInput, RefUpdate } from "./push-policy.js";
export { forwardGitHub, parseGitTarget, parseReceivePack, redactBytes, redactText } from "./git-proxy.js";
export type { PrBranch, PrBranchDeps } from "./pr-branch.js";
