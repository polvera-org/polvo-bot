// Session actions: the public types (re-exported by `../actions.ts`).
import type { Logger, EventBus } from "@polvo/kernel";
import type { CheckoutStatus, Workspaces } from "@polvo/workspaces";

import type { EngineApprovals } from "../../approvals/index.js";
import type { EngineAudit } from "../../audit/index.js";
import type { Spaces } from "../../core/context.js";
import type { PullRequestProposals } from "../../extension/index.js";
import type { SecretRedactor } from "../../redact/index.js";
import type { CredentialStore } from "../../secrets/index.js";
import type { IsComputerRun } from "../adopt.js";
import type { Workdirs } from "../workdir.js";
import type { WriteupDeps } from "../writeup.js";

export interface SessionStatus {
  /** `none`: no run has happened yet, so there is no folder. */
  kind: "checkout" | "scratch" | "none";
  running: boolean;
  branch: string | null;
  /** Absent for scratch and none. */
  status: CheckoutStatus | null;
  prUrl: string | null;
}

export interface PrBinding {
  kind: "pr" | "push";
  sessionId: string;
  workspaceId: string;
  /** The local `agent/*` branch: what the card's commit is checked against. */
  branch: string;
  /**
   * Where it lands on the remote: `polvo/<slug>` (decision 13), or the local name for a branch
   * pushed under it before. Absent on approvals made before this field: the local name.
   */
  remoteBranch?: string;
  tipSha: string;
  remoteUrl: string;
  base: string;
  title: string;
  body: string;
  /**
   * The owner's "Open a pull request" makes a proposal and this card approves it (pr-proposals
   * design 2.3): approving the card is `proposals.decide("approve")` for `tipSha`, `title` and
   * `body`. Absent on a "Push branch" card, a card of an extra folder, a card made with no
   * proposals registered (`pullRequests`), and cards made before proposals.
   */
  proposalId?: string;
  /** The proposal's text version when the card was made (title, body and draft). */
  textVersion?: string;
}

export interface SessionActionsDeps {
  spaces: Spaces;
  workspaces: Workspaces;
  workdirs: Workdirs;
  credentials: CredentialStore;
  approvals: EngineApprovals;
  audit: EngineAudit;
  redactor: SecretRedactor;
  events: EventBus;
  log: Logger;
  /** The fake GitHub's git base in tests (`POLVO_GITHUB_GIT_BASE`); github.com otherwise. */
  githubGitBase?: string | null;
  /**
   * `runs.ask`, for writeups written by the chat's own agent. Absent: the plain writeup from the
   * changed files.
   */
  ask?: WriteupDeps["ask"];
  /**
   * Whether the session's active run is a computer run (agent-computer design 8.2): a leased
   * `commitRef` then adopts the agent's commits first. Absent: never (standard runs).
   */
  isComputerRun?: IsComputerRun;
  /** The registered proposals, read at each call. Absent or null: plain cards only. */
  pullRequests?: () => PullRequestProposals | null;
}

/** One folder of a chat, against its base branch (`GET /sessions/:id/freshness`). */
export interface FolderFreshness {
  workspaceId: string;
  name: string;
  baseBranch: string;
  /** Commits the base gained since this chat's copy was made or synced. Null: could not tell. */
  behind: number | null;
  /** Commits the chat's branch holds that the base does not have. Null: could not tell. */
  ahead: number | null;
}

/**
 * `fetchError`: the fetch from where the folder came from failed (a short, redacted reason), so the
 * result is against what the mirror already had. Absent when the fetch worked. `merged`: kept
 * changes were brought up to date with a merge commit. `conflicts`: that merge would conflict in
 * these paths, so nothing moved.
 */
export type SyncResult = (
  | { status: "synced" | "current"; behind: 0; merged?: true }
  | { status: "conflicts"; behind: number | null; conflicts: string[] }
  | { status: "unsaved" | "kept_changes" | "diverged"; behind: number | null }
) & { fetchError?: string };
