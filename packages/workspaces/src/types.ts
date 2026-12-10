// The public types of `createWorkspaces` and its operations. Split from workspaces.ts, which
// re-exports them.
import type { Logger } from "@polvo/kernel";
import type { Launcher } from "@polvo/kernel/harness";

import type { RunAs } from "./proc.js";
import type { FetchLike } from "./remote.js";

export interface CheckoutRef {
  mirrorPath: string;
  checkoutPath: string;
  /** `agent/<slug>` */
  branch: string;
  baseSha: string;
  runAs: RunAs | null;
}

/** What `adoptAgentCommits` did. */
export interface AdoptResult {
  /** The mirror's branch moved to the checkout's HEAD. */
  adopted: boolean;
  /** Commits on the new tip that the old tip did not have. */
  commits: number;
  /** The new tip does not descend from the old one; the old tip is kept under `refs/polvo/prev/`. */
  rewritten: boolean;
  /** The mirror's branch tip after the call. */
  tipSha: string;
}

export interface FileStat {
  path: string;
  /** A added, M modified, D deleted, T type changed (file <-> symlink). */
  status: "A" | "M" | "D" | "T";
  ins: number;
  del: number;
  binary: boolean;
  /** Sensitive file: listed, content never shown, never committed. */
  hidden: boolean;
}

export interface DiffStat {
  files: FileStat[];
  ins: number;
  del: number;
}

/** Changed files the snapshot left out, with why. */
export interface SkippedFile {
  path: string;
  reason: "too_large" | "foreign_owner" | "nested_repo";
}

export interface CheckoutStatus {
  /** The working tree (minus `.polvo/`) equals the branch tip, and nothing was skipped. */
  clean: boolean;
  /** Branch tip in the mirror: the last app commit, or the base commit. */
  tipSha: string;
  baseSha: string;
  /** App commits on the branch beyond the base. */
  appCommits: number;
  stat: DiffStat;
  skipped: SkippedFile[];
}

export interface FilePatch {
  path: string;
  /** Unified diff, or null for a sensitive file or one over the size caps. */
  patch: string | null;
  hidden: boolean;
  truncated: boolean;
}

export interface CommitInput {
  message: string;
  /**
   * A pinned fix checkout: the files the commit changes that the pull request's own diff does not
   * touch are named after the message's first paragraph (`pinned-own.ts`), and returned as `outside`.
   */
  nameOutside?: boolean;
  author: { name: string; email: string };
  committer?: { name: string; email: string };
}

export interface CommitResult {
  sha: string | null;
  /** With `nameOutside`: the files the commit changes outside the pull request's own diff. */
  outside: string[];
  stat: DiffStat;
  skipped: string[];
  skippedFiles: SkippedFile[];
  checkoutSynced: boolean;
}

export interface WorkspacesOptions {
  /** Every mirror, checkout, scratch and memory path must sit inside this directory. */
  dataDir?: string | null;
  /** Allow `file://` and absolute-path remotes for clone URLs and push (tests, local setups). */
  allowLocalRemotes?: boolean;
  /**
   * Dev and test only: a loopback `http://` git base (a fake GitHub's `POLVO_GITHUB_GIT_BASE`; the
   * API passes it only outside production). Remotes under it may use plain http, with a token
   * credential. Every other http remote stays refused. Default: none.
   */
  allowLoopbackHttp?: { base: string } | null;
  /** Extra sensitive-path rule, e.g. the redactor's `isSensitivePath`. */
  isSensitivePath?: (p: string) => boolean;
  /** Changed files larger than this are not snapshotted (diff, commit, memory). Default 25 MB. */
  maxFileBytes?: number;
  /** Per-file patch cap. Default 256 KB. */
  maxPatchBytes?: number;
  /** All patches of one diff. Default 2 MB. */
  maxDiffBytes?: number;
  /** Files that get a patch in one diff. Default 300. */
  maxPatchFiles?: number;
  /** Default https://api.github.com. */
  githubApiBase?: string;
  fetch?: FetchLike;
  /** Trust-on-first-use known_hosts file for ssh credentials stored without host keys. */
  knownHostsFile?: string;
  /** What starts every git and file command. Default: the bound launcher (`currentLauncher()`). */
  launcher?: Launcher;
  /** Where temporary credential files go. Default os.tmpdir(). Must not be agent-readable. */
  tmpDir?: string;
  /** Clone, fetch and push timeout. Default 10 minutes. */
  networkTimeoutMs?: number;
  /** The pack `adoptAgentCommits` takes from a checkout. Default 64 MB. */
  maxAdoptBytes?: number;
  /**
   * Where handled failures go: a best-effort step that left something behind, a GitHub call that
   * answered `failed`. Default: nothing is logged.
   */
  log?: Logger;
}
