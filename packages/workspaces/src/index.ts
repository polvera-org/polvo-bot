// @polvo/workspaces: git and filesystem for workspaces, session checkouts, agent memory and
// attachments (architecture section 6). No database, no kernel, no secrets store.

export { createWorkspaces } from "./workspaces.js";
export type {
  AdoptResult,
  CheckoutRef,
  CheckoutStatus,
  CommitInput,
  CommitResult,
  DiffStat,
  FilePatch,
  FileStat,
  SkippedFile,
  Workspaces,
  WorkspacesOptions,
} from "./workspaces.js";

export type { FolderGuard, FolderState } from "./guard.js";

export { EMPTY_REPOSITORY, WorkspaceError, isWorkspaceError } from "./errors.js";
export type { WorkspaceErrorCode } from "./errors.js";

export { buildGitEnv, hardenedConfig, hostGit } from "./proc.js";
export type { RunAs } from "./proc.js";

export {
  AGENT_BRANCH_RE,
  POLVO_EXCLUDES,
  POLVO_REMOTE_BRANCH_RE,
  assertSlug,
  isBranchName,
  ciConfigPaths,
  dependencyFilePaths,
  foldName,
  hasGitSegment,
  isGitName,
  isSensitiveDir,
  isSensitivePath,
  makeSlug,
  PACKAGE_DEPENDENCY_KEYS,
  slugify,
} from "./paths.js";

export {
  assertPushable,
  assertRemoteBranch,
  prPushTarget,
  classifyRemoteUrl,
  compareUrl,
  getPr,
  isLoopbackHttpUrl,
  landedPr,
  parseGithubRemote,
  pushFailureDetail,
  pushFailureHint,
  pushRefspec,
  remoteFailureCause,
  stripUserInfo,
  updatePr,
} from "./remote.js";
export type {
  FetchLike,
  GitAuth,
  GithubCallOptions,
  GithubFailure,
  GithubResult,
  LandedPr,
  LandedPrInput,
  OpenPrInput,
  OpenPrResult,
  PrRef,
  PrPushTarget,
  PrState,
  UpdatePrInput,
} from "./remote.js";

export { FETCH_REF_RE, isStrippedConfigPath, strippedNotice, strippedOf } from "./pinned.js";
export type { DiffScope, OpenPullHead, StackedOn } from "./pinned-scope.js";

export { attachmentFileName, attachmentPromptLine, sniffImage } from "./attachments.js";
export { ATTACHMENT_HEAD_BYTES, openAttachment, removeAttachment, writeAttachment } from "./attachment-store.js";
export type { ImageType } from "./attachments.js";

export {
  MEMORY_INDEX_FILE,
  MEMORY_INDEX_MAX_BYTES,
  MEMORY_INDEX_MAX_LINES,
  SHARED_DIR,
  SHARED_INDEX_FILE,
  SHARED_INDEX_MAX_BYTES,
  SHARED_INDEX_MAX_LINES,
  memoryIndexCut,
} from "./memory-index.js";
export type { MemoryIndex, MemoryIndexCut, ReadIndexInput } from "./memory-index.js";

export {
  MEMORY_LOG_CUT_MARK,
  MEMORY_LOG_DIR,
  MEMORY_LOG_LINE_CHARS,
  MEMORY_LOG_MAX_FILES,
  MEMORY_LOG_READ_BYTES,
  MEMORY_LOG_TAIL_LINES,
  memoryLogDate,
} from "./memory-log.js";
export type { MemoryLogLine, ReadLogInput } from "./memory-log.js";

export {
  MEMORY_FILE_MAX_BYTES,
  MEMORY_FILES_MAX_ENTRIES,
  MEMORY_FILES_TIMEOUT_MS,
  MEMORY_LIST_MAX_ENTRIES,
  MEMORY_SEARCH_LINE_CHARS,
  MEMORY_SEARCH_MAX_HITS,
  MEMORY_SEARCH_MAX_QUERY,
  MEMORY_WRITE_MAX_BYTES,
} from "./memory-files.js";
export type {
  MemoryFileDelete,
  MemoryFileHead,
  MemoryFileReadOnly,
  MemoryFileWrite,
  MemoryFilesChangeRefusal,
  MemoryFilesEntry,
  MemoryFilesHit,
  MemoryFilesHits,
  MemoryFilesInput,
  MemoryFilesListing,
  MemoryFilesRefusal,
  MemoryFilesRoot,
  MemorySearchOptions,
} from "./memory-files.js";

export {
  MEMORY_DIFF_MAX_FILES,
  MEMORY_LIST_MAX_FILES,
  MEMORY_MERGE_MAX_BYTES,
  MEMORY_MERGE_MAX_FILES,
  MEMORY_UNDO_MAX_FILES,
} from "./memory-history.js";
export type {
  ListMemoryInput,
  MemoryChanges,
  MemoryChangesInput,
  MemoryFolder,
  MemoryFolderFile,
  UndoMemoryInput,
  UndoMemoryResult,
} from "./memory-history.js";
export type {
  CopyMemoryInput,
  CopyMemoryResult,
  MemoryTree,
  MemoryTreeInput,
  MemoryWriteResult,
  ReplaceMemoryInput,
  RestoreMemoryInput,
} from "./memory-merge.js";

export {
  TREE_LIST_MAX_ENTRIES,
  TREE_PATH_MAX,
  TREE_SNIFF_BYTES,
} from "./tree.js";
export type { BlobKind, BlobRead, TreeEntry, TreeEntryKind, TreeListing } from "./tree.js";

export { DISK_LIST_MAX_ENTRIES, DISK_PATH_MAX, DISK_SNIFF_BYTES } from "./disk-tree.js";
export type { DiskEntry, DiskEntryKind, DiskImage, DiskListing, DiskRead, DiskReadKind } from "./disk-tree.js";
export type {
  DiskGitResult,
  DiskGitStatus,
  DiskGitSummary,
  HeadBlob,
  HeadBlobKind,
} from "./disk-git.js";

export { CheckoutLocks, KeyedMutex } from "./locks.js";
export type { LeaseOption, Release } from "./locks.js";

export { MIN_GIT, assertGit, checkGitVersion } from "./merge.js";
export type { MergeAuthor, MergeStat, PendingMerge, TrialMerge } from "./merge.js";
