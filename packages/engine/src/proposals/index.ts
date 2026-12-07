// Pull request proposals (pr-proposals design 2): a chat's branch, pinned at a commit, that goes
// out as a pull request once the owner approves it, stacked on its lead's when it is a stacked
// child's. The service is made by `createProposalExtension` (extension.ts) from the session
// actions it reads and commits chats' copies with, and is `orchestration.proposals`. The agent
// tools (S6), the routes (S7) and the watcher (S8, `watch.ts`) use the functions below.
// `createOrchestration` starts the watcher and stops it with `dispose`.
//
// The agent's tools and guide, and the owner's card (`pullRequests`), are the `proposals`
// extension. `createOrchestration` registers it with the engine, so it comes with orchestration
// wherever that is registered (the API, the tests' crews), with the lead chats' lock shared.
export {
  PROPOSAL_BODY_MAX,
  PROPOSAL_LIVE_PER_LEAD,
  PROPOSAL_LIVE_PER_SPACE,
  PROPOSAL_REFUSALS,
  PROPOSAL_TITLE_MAX,
  MERGED_UNKNOWN_NOTE,
  BASE_MOVED_NOTE,
  DIVERGED_NOTE,
  NEEDS_SYNC_NOTE,
  REMOTE_MOVED_NOTE,
  STALE_NOTE,
  UNSAVED_NOTE,
  cleanBody,
  cleanTitle,
  createProposals,
  isWaiting,
  proposalTextVersion,
  landedNote,
  unaskedAllowed,
  unaskedOpenedNote,
  unaskedPushedNote,
} from "./service.js";
export type {
  ProposalActor,
  ProposalChange,
  ProposalDecision,
  ProposalDeps,
  ProposalDiff,
  ProposalOutcome,
  ProposalRefusal,
  ProposalSeen,
  ProposalSessionOps,
  ProposalUpdate,
  ProposalView,
  Proposals,
  ProposeInput,
} from "./service.js";
export {
  BLOCKABLE,
  LOWER_LIVE,
  baseOfRow,
  chainTo,
  folderBase,
  lowerUnpushed,
  lowerWontLand,
  parentReady,
  stackBase,
  stackOrder,
} from "./stack.js";
export type { ResolvedBase } from "./stack.js";
export { createProposalExtension } from "./extension.js";
export type { ProposalExtension } from "./extension.js";
export {
  gitStatusInput,
  lineOfProposal,
  listPullRequestsInput,
  proposalTools,
  proposalsGuide,
  proposePullRequestInput,
  stateSentence,
  updatePullRequestInput,
  withdrawPullRequestInput,
} from "./tools.js";
export type {
  ProposalLine,
  ProposalToolsDeps,
  ProposalToolsOptions,
  ProposePullRequestInput,
  UpdatePullRequestInput,
  WithdrawPullRequestInput,
} from "./tools.js";
export {
  WATCH_AUTH_ERROR,
  WATCH_BATCH,
  WATCH_GONE_ERROR,
  WATCH_INTERVAL_MS,
  WATCH_MAX_BACKOFF_MS,
  WATCH_REFUSED_RETRY_MS,
  createProposalWatcher,
} from "./watch.js";
export type { ProposalWatcher, ProposalWatcherDeps, WatchReport } from "./watch.js";
export { PROPOSAL_TOOL_REFUSALS, refusalOf as proposalRefusalOf } from "./refusals.js";
export type { ProposalToolRefusal, ProposalToolRefusalReason } from "./refusals.js";
