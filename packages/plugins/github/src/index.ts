// @polvo/plugin-github: PR reviews by a bot account, as automation steps, tools and bundled automations.
export {
  createGithubPlugin,
  githubPlugin,
  GITHUB_EVENT,
  GITHUB_FACTS,
  GITHUB_SETUP_GUIDE,
  type GithubPluginOptions,
} from "./plugin.js";
export {
  GitHubControl,
  GitHubOff,
  createControl,
  type CheckedToken,
  type GitHubControlService,
  type GithubRepoState,
  type GithubSeenRepo,
  type GithubUsage,
} from "./control.js";
export { GITHUB_QUEUE_KINDS, githubQueue, type GithubQueueItem, type GithubQueueKind } from "./queue.js";
export { sayReady, headChecks, fixTally } from "./ready.js";
export {
  checksStateOf,
  createWork,
  GitHubWork,
  workPullOf,
  type GitHubWorkService,
  type WorkChecks,
  type WorkPull,
} from "./work.js";
export type { ScorecardCandidate, ScorecardFact, ScorecardSize } from "./scorecard-api.js";
export type { ScorecardEvidence, ScorecardPullEvidence, ScorecardReadOptions } from "./scorecard.js";
export { createLookup, GitHubLookup, SUGGESTED_SCRIPTS, suggestChecks, type GitHubLookupService } from "./lookup.js";
export {
  bundle,
  KEYS,
  reviewFixPrs,
  reviewFixPrsGraph,
  reviewPrs,
  reviewPrsGraph,
  reviewResolvePrs,
  reviewResolvePrsGraph,
} from "./bundle.js";
export { buildNodes, reviewOutput, reviewResult, type ScopeOf } from "./nodes.js";
export { buildTools, REVIEW_TOOL_WAIT_MS } from "./tools.js";
export { PLUGIN_ID } from "./common.js";
export {
  CURSOR_REFUSED,
  UNTRUSTED_HARNESSES,
  finishReview,
  ledgerOf,
  startReview,
  type ReviewRequest,
} from "./review.js";
export { resolves } from "./deliver.js";
export { FIX_ESTIMATE_MICROUSD, findingsInScope, resumeFix, runFix } from "./fix.js";
export {
  BATCH_TIMEOUT_MS,
  CHECK_OUTPUT_BYTES,
  CHECK_TIMEOUT_MS,
  checkFailuresPrompt,
  checksOutcome,
  compareChecks,
  INSTALL_COMMAND,
  type CheckFailure,
  type CheckResult,
  type CheckRow,
  type CheckVerdict,
} from "./checks.js";
export { approvalCard, resumeEscalate, runEscalate } from "./escalate.js";
export {
  ANSWER_MAX,
  answerInApp,
  answerMarker,
  answerOf,
  answeredFindings,
  askQuestions,
  deferAnswers,
  DEFERRED_REFUSALS,
  dueAnswers,
  findThread,
  IN_APP_AUTHOR,
  QUESTION_LABEL,
  readAnswers,
  repostInAppAnswer,
  type AnswerComment,
  type AnsweredFinding,
  type InAppAnswer,
  type ThreadAnswer,
} from "./questions.js";
export { armPullRequest, payloadOf, pollOnce, POLL_BACKOFF, POLL_JITTER } from "./trigger.js";
export {
  buildChecksTable,
  buildEscalation,
  buildFixPr,
  buildFixReply,
  buildQuestion,
  buildReview,
  buildReviewsUsed,
  DEV_MODE_CHECKS,
  fixCommitMessage,
  fixMarker,
  fixTitle,
  NO_CHECKS,
  SANDBOX_LIMITS,
  diffIndex,
  escalateMarker,
  HOW_TO_ANSWER,
  inlineText,
  questionMarker,
  POLVO_MARKER_RE,
  buildReady,
  READY_MARKER_RE,
  readyMarker,
  reviewMarker,
  reviewsMarker,
  rightLines,
  toGithubMarkdown,
} from "./markdown.js";
export { countFindings, parseFindings, RUBRIC_VERSION } from "./findings.js";
export {
  FINDINGS_FORMAT,
  FINDINGS_FORMAT_V2,
  fixPrompt,
  NEEDS_HUMAN_RUBRIC,
  reviewPrompt,
  type FixAnswer,
  type LedgerLine,
} from "./prompt.js";
export { createGithubApi, GithubError, isGithubError, type GhThread, type GithubApi } from "./api.js";
export { cloneUrlOf, githubEnv, DEFAULT_API_BASE, DEFAULT_GIT_BASE, type GithubEnv } from "./env.js";
export {
  connectionDto,
  checkToken,
  missingConnection,
  parseExpiry,
  tokenKindOf,
  RECHECK_MS,
  TOKEN_PAGE_URL,
  TOKEN_SLOT,
} from "./connection.js";
export { dayOf, nextMidnight, runDto } from "./store.js";
export { NoToken, type PluginDeps, type Scope } from "./scope.js";
export { hasValidMark, isOwnCommit, MARK_KEY_ENV, markKeyOf, runMark, type MarkKey } from "./mark.js";
export { prEvalSections, type PrSectionsInput } from "./eval-sections.js";
