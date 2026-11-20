// Pull request proposals (pr-proposals design 2): a chat's branch, pinned at a commit, that goes
// out as a pull request once the owner approves it, stacked on its lead's when it is a stacked
// child's. The service is made with the session actions (it reads and commits chats' copies with
// them): `engine.internals.actions.proposals`. The agent tools (S6), the routes (S7) and the
// watcher (S8) use the functions below.
export {
  PROPOSAL_BODY_MAX,
  PROPOSAL_LIVE_PER_LEAD,
  PROPOSAL_LIVE_PER_SPACE,
  PROPOSAL_REFUSALS,
  PROPOSAL_TITLE_MAX,
  STALE_NOTE,
  cleanBody,
  cleanTitle,
  createProposals,
  isWaiting,
} from "./service.js";
export type {
  ProposalActor,
  ProposalChange,
  ProposalDecision,
  ProposalDeps,
  ProposalOutcome,
  ProposalRefusal,
  ProposalSessionOps,
  ProposalUpdate,
  ProposalView,
  Proposals,
  ProposeInput,
} from "./service.js";
export { nextRemoteNames, publishBranch, remoteNameCandidates } from "./publish.js";
export type { PublishBinding, PublishDeps, Published } from "./publish.js";
export {
  BLOCKABLE,
  LOWER_LIVE,
  baseOfRow,
  chainTo,
  folderBase,
  lowerWontLand,
  parentReady,
  stackBase,
  stackOrder,
} from "./stack.js";
export type { ResolvedBase } from "./stack.js";
