/**
 * @polvo/db: the database behind every service: opening it, migrations, repositories (in their
 * public `(space, …)` form) and usecases. No handle, query or driver leaves this package.
 * Research tables and their repositories are exported from `@polvo/db/research`.
 * See README.md for the schema map and conventions.
 */

import * as evals from "./repos/evals.js";
import { landlordFns, spaceFns, spaceTxFns } from "./scope.js";
import * as landlord from "./repos/landlord.js";
import * as push from "./repos/push.js";
import * as navPrefs from "./repos/nav-prefs.js";
import * as tabLayouts from "./repos/tab-layouts.js";
import * as auth from "./repos/auth.js";
import * as settings from "./repos/settings.js";
import * as workspaces from "./repos/workspaces.js";
import * as agents from "./repos/agents.js";
import * as skills from "./repos/skills.js";
import * as credentials from "./repos/credentials.js";
import * as pluginState from "./repos/plugin-state.js";
import * as threads from "./repos/threads.js";
import * as sessions from "./repos/sessions.js";
import * as messages from "./repos/messages.js";
import * as runs from "./repos/runs.js";
import * as approvals from "./repos/approvals.js";
import * as automations from "./repos/automations.js";
import * as spend from "./repos/spend.js";
import * as channels from "./repos/channels.js";
import * as audit from "./repos/audit.js";
import * as permissionRules from "./repos/permission-rules.js";
import * as orchestration from "./repos/orchestration.js";
import * as review from "./repos/review.js";
import * as changeProposals from "./repos/change-proposals.js";
import * as promptVersions from "./repos/prompt-versions.js";
import * as attachments from "./repos/attachments.js";
import * as reviewDecisions from "./repos/review-decisions.js";
import * as work from "./repos/work.js";
import * as egress from "./repos/egress.js";

export * from "./types.js";
export { schemaNameForSpace } from "./tenant.js";
export { DbError, SpaceNotFoundError, isUniqueViolation, pgErrorCode } from "./errors.js";
export type { DbErrorCode } from "./errors.js";

export { dbConfigFrom, describeDb, implicitSqliteWarning } from "./config.js";
export type { DbConfig, DbEnv } from "./config.js";
export { closeDatabase, openDatabase } from "./lifecycle.js";
export { DatabaseLockedError, LockFileInvalidError } from "./sqlite/lockfile.js";
export {
  SQLITE_BACKUP_FORMAT,
  SQLITE_BACKUP_MANIFEST,
  SqliteBackupError,
  backupSqlite,
  restoreSqlite,
  sqliteUserCount,
} from "./sqlite/backup.js";
export type {
  SqliteBackupErrorCode,
  SqliteBackupFile,
  SqliteBackupManifest,
  SqliteRestoreResult,
} from "./sqlite/backup.js";
export type { OpenDatabase } from "./lifecycle.js";
export type { SpaceRef } from "./db.js";
export {
  IDENTITY_QUERIES,
  LIVE_SERVER_MESSAGE,
  createTestDatabases,
  sameServerAddress,
  serverIdentity,
  serverOf,
  testDbName,
} from "./testdb/index.js";
export type {
  TestDatabases,
  TestDatabasesDeps,
  TestDatabasesLogger,
  TestDatabasesRedactor,
} from "./testdb/index.js";

export { migrateAll } from "./pg/migrate.js";
export type { MigrateLogger, MigrateOptions } from "./pg/migrate.js";

export { AUTH_SCHEMA, authDatabase } from "./auth.js";
export type { AuthDatabase } from "./auth.js";

// Repositories: the public form of each `(db, …)` function (see ./scope.ts).
export const {
  getUser,
  getUserByEmail,
  claimBootstrap,
  getBootstrap,
  takeOverStaleBootstrap,
  releaseBootstrap,
  setBootstrapOwner,
  hasAnyUser,
  getSpace,
  getSpaceBySlug,
  listSpaces,
  listSpacesForUser,
  updateSpace,
  setSpaceArchived,
  getMembership,
  listMembers,
  addMember,
  createInvitation,
  getInvitationByTokenHash,
  markInvitationAccepted,
} = landlordFns(landlord);
export { provisionSpace, destroySpace, purgeSpace, purgeInstance } from "./repos/landlord.js";
export type {
  User,
  Space,
  SpaceMember,
  Invitation,
  Bootstrap,
  SpaceCreate,
  SpacePatch,
} from "./repos/landlord.js";

export const {
  upsertPushSubscription,
  listPushSubscriptions,
  deletePushSubscription,
  deletePushSubscriptionByEndpoint,
  removeGonePushSubscriptions,
  markPushSent,
  getPushPrefs,
  setPushPrefs,
} = landlordFns(push);
export { DEFAULT_PUSH_PREFS } from "./repos/push.js";
export type { PushSubscriptionRow, PushPrefs } from "./repos/push.js";

export const { getNavPrefs, putNavPrefs } = landlordFns(navPrefs);
export type { NavPrefs } from "./repos/nav-prefs.js";

export const { getTabLayout, putTabLayout } = landlordFns(tabLayouts);
export type { StoredTabLayout, SavedTabLayout } from "./repos/tab-layouts.js";

export const { isBootstrapClaimOpenFor } = landlordFns(auth);

export const { getSpaceSettings, updateSpaceSettings, getMainAgent } = spaceFns(settings);
export type { SpaceSettings, SpaceSettingsPatch } from "./repos/settings.js";

export const {
  createWorkspace,
  getWorkspace,
  listWorkspaces,
  updateWorkspace,
  setWorkspaceStatus,
  findManagedWorkspace,
  insertManagedWorkspace,
  setWorkspaceArchived,
} = spaceFns(workspaces);
export type {
  Workspace,
  WorkspaceCreate,
  WorkspacePatch,
  ManagedWorkspaceCreate,
} from "./repos/workspaces.js";

export const {
  createAgent,
  getAgent,
  getAgentBySlug,
  getAgentWithGrants,
  listAgents,
  setAgentPaused,
  updateAgent,
  listAgentSkills,
  getAttachedSkillBody,
  listAgentCredentialIds,
  listGrantedCredentialIds,
  listAgentWorkspaceIds,
  listAllAgentWorkspaceIds,
  addDelegationEdge,
  removeDelegationEdge,
  listDelegationEdges,
  listDelegates,
  hasDelegationEdge,
  getAgentsByIds,
} = spaceFns(agents);
export const {
  deleteAgent,
  setAgentSkills,
  setAgentCredentials,
  setAgentWorkspaces,
  setDelegates,
} = spaceTxFns(agents);
export type {
  Agent,
  AgentCreate,
  AgentPatch,
  AgentWithGrants,
  CharacterLook,
  DelegationEdge,
} from "./repos/agents.js";

export const {
  createSkill,
  getSkill,
  getSkillByName,
  listSkills,
  updateSkill,
  deleteSkill,
  listAgentIdsUsingSkill,
} = spaceFns(skills);
export type { Skill, SkillFile, SkillCreate, SkillPatch } from "./repos/skills.js";

export const {
  createCredential,
  getCredential,
  getCredentialSecret,
  getCredentialBySlot,
  listCredentials,
  updateCredential,
  upsertSlotCredential,
  deleteCredential,
  touchCredentialUsed,
} = spaceFns(credentials);
export type {
  Credential,
  CredentialMeta,
  CredentialSecret,
  CredentialCreate,
  CredentialPatch,
} from "./repos/credentials.js";

export const { listPluginStates, getPluginState, savePluginState, setPluginError, savePluginData } =
  spaceFns(pluginState);
export type { PluginStateRow } from "./repos/plugin-state.js";

export const {
  getDefaultThread,
  getOrCreateDefaultThread,
  createThread,
  getThreadByOriginKey,
  releaseThreadOriginKey,
  listAgentThreads,
  countOtherThreads,
  archiveAgentThreads,
  latestChannelBindingOfThread,
  getOrCreateRoutineThread,
  getThread,
  getThreadByAgent,
  getThreadByAutomation,
  listThreads,
  pageThread,
  getSegment,
  getCurrentSegment,
  markThreadRead,
  setThreadState,
  recordThreadActivity,
  setThreadTitle,
  setThreadArchived,
  getOrCreateAgentThread,
} = spaceFns(threads);
export const { startSegment, moveQueuedMessages, ensureCurrentSegment, newSegment, clearThread } =
  spaceTxFns(threads);
export { DEFAULT_PROTECTOR, SIDEBAR_OTHER_CHATS } from "./repos/threads.js";
export type {
  DeletedChats,
  ThreadListItem,
  ThreadItem,
  ThreadPage,
  SegmentStart,
  Thread,
} from "./repos/threads.js";

export const {
  createSession,
  getSession,
  updateSession,
  isSessionPr,
  touchSession,
  listSessions,
  listThreadSegments,
  listChildSessions,
  listCallSessions,
  listSessionTree,
  endSession,
  endOpenCallSessions,
  listCallSessionsWithout,
  listStaleSessions,
  listSessionWorkspaces,
  deleteSessionWorkspace,
  getSessionWorkspace,
  upsertSessionWorkspace,
  updateSessionWorkspace,
  moveSessionWorkspaces,
  listSessionFolders,
} = spaceFns(sessions);
export const { replaceSessionFolders } = spaceTxFns(sessions);
export type {
  CallSessionRow,
  SessionCreate,
  SessionPatch,
  SessionWorkspacePatch,
  Session,
  SessionFolder,
  SessionWorkspace,
} from "./repos/sessions.js";

export const {
  appendMessage,
  getMessage,
  getMessageByKey,
  listSessionMessages,
  listDiagnosticMessages,
  listQueuedMessages,
  settleQueuedMessage,
  setMessageRun,
  setMessageCard,
  listUncarriedCallMessages,
} = spaceFns(messages);
export type { MessageAppend, Message } from "./repos/messages.js";

export const {
  createRun,
  getRun,
  listRuns,
  diagnosticUsageTotals,
  getRunByIdempotencyKey,
  getActiveRun,
  listSessionRuns,
  listScorecardRunIntervals,
  listActiveRuns,
  listChildRuns,
  markRunRunning,
  finishRun,
  setRunHarness,
  setRunMemory,
  setRunMemoryUndo,
  setRunProcess,
  checkpointRunUsage,
  addRunToolCost,
  addDelegatedCost,
  appendRunEvents,
  listRunEvents,
  listAgentRunsSince,
  lastContextTokens,
  lastContextLimitTokens,
  firstContextTokens,
  firstContextTokensAfter,
  lastRunCompacted,
  requireRun,
} = spaceFns(runs);
export { runSpend } from "./repos/runs.js";
export type {
  Grants,
  RunCreate,
  RunListOptions,
  RunCreateResult,
  RunEventInsert,
  Run,
  RunEventRow,
} from "./repos/runs.js";

export const {
  createApproval,
  getApproval,
  listApprovals,
  decideApproval,
  consumeApproval,
  expireDueApprovals,
  cancelApprovals,
} = spaceFns(approvals);
export type { ApprovalRow, ApprovalCreate } from "./repos/approvals.js";

export const {
  createAutomation,
  getAutomation,
  listAutomations,
  listAutomationInstances,
  findBundledCopy,
  updateAutomation,
  setAutomationEnabled,
  disableAutomationsRequiring,
  deleteAutomation,
  fireAutomation,
  getAutomationRun,
  lockAutomationRun,
  listAutomationRuns,
  listRecentAutomationRuns,
  getLatestAutomationRun,
  listActiveAutomationRuns,
  startAutomationRun,
  finishAutomationRun,
  setAutomationRunCard,
  addAutomationRunCost,
  automationSpendSince,
  createNodeRuns,
  listNodeRuns,
  getNodeRun,
  updateNodeRun,
  listWaitingNodeRuns,
  listDueNodeRetries,
  listRunningNodeRuns,
} = spaceFns(automations);
export type {
  Automation,
  AutomationRun,
  AutomationNodeRun,
  AutomationCreate,
  AutomationPatch,
  FireInput,
  NodeRunPatch,
} from "./repos/automations.js";

export const { recordSpend, spaceSpendSince, agentSpendSince } = spaceFns(spend);
export { weekStart, dayStart, monthStart } from "./repos/spend.js";
export type { SpendRow } from "./repos/spend.js";

export const { getChannelBinding, bindChannel, setChannelPlace, claimInbound } = spaceFns(channels);
export type { ChannelBinding } from "./repos/channels.js";

export const { writeAudit, listAudit } = spaceFns(audit);
export type { AuditInput, AuditRow } from "./repos/audit.js";

export const { listPermissionRules, addPermissionRule, removePermissionRule } =
  spaceFns(permissionRules);
export type { PermissionRuleRow, PermissionRuleCreate } from "./repos/permission-rules.js";

export const {
  createChild,
  getChild,
  getChildByThread,
  listChildren,
  countLiveChildren,
  setChildState,
  storeChildReport,
  listUndeliveredChildren,
  markChildrenDelivered,
  listOrphanChildThreads,
  listChildrenInStates,
  listLeadThreadIds,
  listLeadsWithOpenChildren,
  childCost,
} = spaceFns(orchestration);
export type { ChildGrants, Child, ChildCreate, ChildPatch } from "./repos/orchestration.js";

export const {
  createReviewItem,
  getReviewItem,
  getLiveReviewItem,
  listReviewItems,
  countOpenReviewItems,
  setReviewState,
} = spaceFns(review);
export type { ReviewItem, ReviewItemCreate } from "./repos/review.js";

export const {
  upsertSessionWork,
  getSessionWork,
  listSessionWork,
  listScorecardObservations,
  listScorecardObservationsForPrs,
  listDueSessionWork,
  listActiveSessionWorkOnPr,
  markSessionWorkTried,
} = spaceFns(work);
export type { ActiveWorkOnPr, ScorecardObservation, SessionWork, SessionWorkPatch } from "./repos/work.js";

export const { addRunEgress, listRunEgress, listSpaceEgress, deleteRunEgressBefore } =
  spaceFns(egress);
export type { RunEgress, RunEgressCount, SpaceEgressRow } from "./repos/egress.js";

export * from "./usecases/api.js";
export * from "./usecases/engine.js";
export * from "./usecases/work-reads.js";
export * from "./usecases/automations.js";
export * from "./usecases/github.js";
export * from "./usecases/research.js";
export {
  SETTINGS_FORMAT,
  SETTINGS_TABLES,
  SETTINGS_VERSION,
  SettingsTransferError,
  exportSettings,
  importSettings,
  parseSettingsBundle,
} from "./usecases/settings.js";
export type {
  CredentialSample,
  ImportSettingsOptions,
  ImportSettingsSummary,
  PortableRow,
  PortableValue,
  SettingsBundle,
  SettingsErrorCode,
} from "./usecases/settings.js";

export const {
  createChangeProposal,
  getChangeProposal,
  listChangeProposals,
  countOpenChangeProposals,
  setChangeProposalState,
  updateChangeProposalPayload,
} = spaceFns(changeProposals);
export type { ChangeProposal } from "./repos/change-proposals.js";
export const { submitChangeProposal } = spaceTxFns(changeProposals);

export const { listPromptVersions, getPromptVersion } = spaceFns(promptVersions);
export { promptHash } from "./repos/prompt-versions.js";
export type { PromptVersion, PromptVersionInput } from "./repos/prompt-versions.js";

export const {
  deleteStagedAttachment,
  getAttachment,
  listThreadAttachments,
  markAttachmentsCarded,
  markAttachmentsSent,
} = spaceFns({
  deleteStagedAttachment: attachments.deleteStagedAttachment,
  getAttachment: attachments.getAttachment,
  listThreadAttachments: attachments.listThreadAttachments,
  markAttachmentsCarded: attachments.markAttachmentsCarded,
  markAttachmentsSent: attachments.markAttachmentsSent,
});
export const { insertAttachments } = spaceTxFns({ insertAttachments: attachments.insertAttachments });
export type { Attachment, AttachmentInput, AttachmentOrigin, AttachmentSourceRoot } from "./repos/attachments.js";

export const { listReviewDecisions } = spaceFns({ listReviewDecisions: reviewDecisions.listReviewDecisions });
export const { recordReviewDecisions } = spaceTxFns({
  recordReviewDecisions: reviewDecisions.recordReviewDecisions,
});
export type {
  ReviewDecision,
  ReviewDecisionInput,
  ReviewDecisionSummary,
} from "./repos/review-decisions.js";

export type {
  EvalDefectLinkInput,
  EvalDefectLinkRow,
  EvalResultInput,
  EvalResultKey,
  EvalResultRow,
} from "./repos/evals.js";

export const {
  getEvalResult,
  listEvalResults,
  upsertEvalResult,
  mergeEvalStaticDelta,
  recordEvalDefectLink,
  listEvalDefectLinks,
} = spaceFns(evals);
