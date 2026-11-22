// Session actions (architecture 6.3): what the owner does with an agent's work. Status and diff
// are always allowed; commit and discard refuse while a run holds the checkout (CHAT-28); pushing
// and opening a pull request are outward, so they go through an approval bound to the exact
// branch, commit and remote (CHAT-27).
import { chown, mkdir } from "node:fs/promises";
import path from "node:path";

import type { Approval, Disposable, EventBus, Logger, SpaceRef } from "@polvo/kernel";
import {
  appendMessage,
  getAgent,
  getChildByThread,
  getSession,
  getSessionWorkspace,
  getSpaceSettings,
  getCredentialBySlot,
  getThread,
  getWorkspace,
  listAudit,
  listSessionWorkspaces,
  listStaleSessions,
  setWorkspaceStatus,
  updateSession,
  updateSessionWorkspace,
  updateWorkspace,
} from "@polvo/db";
import type { Session, SessionChanges, SessionWorkspace, Workspace } from "@polvo/db";
import { isWorkspaceError, stripUserInfo } from "@polvo/workspaces";
import type { CheckoutRef, CheckoutStatus, FilePatch, Release, Workspaces } from "@polvo/workspaces";

import type { ApprovalView, EngineApprovals } from "../approvals/index.js";
import type { EngineAudit } from "../audit/index.js";
import { inSpace } from "../core/context.js";
import type { SpaceRuntime, Spaces } from "../core/context.js";
import { EngineError, isEngineError } from "../core/errors.js";
import type { SecretRedactor } from "../redact/index.js";
import type { CredentialStore } from "../secrets/index.js";
import { CHECKS_AUDIT_ACTION } from "../checks/index.js";
import { MERGED_INTO_LEAD_REFUSAL, sentences } from "../orchestration/refusals.js";
import { publishBranch, remoteNameCandidates } from "../proposals/publish.js";
import { createProposals } from "../proposals/service.js";
import type { Proposals } from "../proposals/service.js";
import { checkoutRefOf, extraCheckoutRefOf } from "./workdir.js";
import type { Workdirs } from "./workdir.js";
import { adoptBeforeRead, neverComputerRun } from "./adopt.js";
import type { IsComputerRun } from "./adopt.js";
import {
  branchSlug,
  commitMessageOf,
  composePrBody,
  createWriteups,
} from "./writeup.js";
import type { ChecksNote, Writeup, WriteupDeps, WriteupFacts } from "./writeup.js";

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
   * `body`. Absent on a "Push branch" card, a card of an extra folder, and cards made before
   * proposals.
   */
  proposalId?: string;
  /** The proposal's text version when the card was made (title, body and draft). */
  textVersion?: string;
}

/** What an approved push or pull request did (orchestration design 12.3, `onPublished`). */
export interface PublishedInfo {
  sessionId: string;
  threadId: string | null;
  kind: "pr" | "push";
  ok: boolean;
  prUrl: string | null;
  error: string | null;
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
}

/** One folder of a chat, against its base branch (`GET /sessions/:id/freshness`). */
export interface FolderFreshness {
  workspaceId: string;
  name: string;
  baseBranch: string;
  /** Commits the base gained since this chat's copy was made or synced. Null: could not tell. */
  behind: number | null;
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

/** A failure's redacted text as one short line the owner can read. */
export function shortReason(detail: string): string {
  const line = detail.replace(/\s+/g, " ").trim() || "unknown error";
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** The GitHub plugin's token slot: what a github.com folder clones, fetches and pushes with. */
export const GITHUB_PLUGIN_ID = "github";
export const GITHUB_TOKEN_SLOT = "token";

/** A clone URL on GitHub (or on the configured fake in tests). */
export function isGithubUrl(url: string, gitBase?: string | null): boolean {
  if (gitBase && (url === gitBase || url.startsWith(gitBase.endsWith("/") ? gitBase : `${gitBase}/`)))
    return true;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.toLowerCase() === "github.com";
  } catch {
    return false;
  }
}

/** "owner/repo" of a GitHub clone URL, for messages. */
const repoNameOf = (url: string): string =>
  url.replace(/^[a-z]+:\/\/[^/]+\//i, "").replace(/\.git$/, "") || url;

/**
 * A clone that GitHub refused, in the owner's words: what to do, not git's output. Anything
 * else keeps git's (redacted) words.
 */
export function cloneProblem(
  workspace: Pick<Workspace, "cloneUrl" | "cloneCredentialId" | "sourceKind">,
  detail: string,
  gitBase?: string | null,
): string {
  const url = workspace.cloneUrl;
  if (workspace.sourceKind !== "clone" || !url || !isGithubUrl(url, gitBase)) return detail;
  const refused = /authentication|could not read username|not found|403|401|terminal prompts disabled|repository .* does not exist/i;
  if (!refused.test(detail)) return detail;
  const repo = repoNameOf(url);
  return workspace.cloneCredentialId
    ? `Your GitHub token can't read ${repo}. In GitHub, give the token access to this repository (Contents: read and write), then try again.`
    : `polvo can't read ${repo}. If it is private, connect GitHub first (Plugins → GitHub), then add the folder again.`;
}

/** How long a folder's base counts as fresh before the next look asks GitHub again. */
const FETCH_TTL_MS = 60_000;

/** Turns a `@polvo/workspaces` refusal into the engine's typed error. Other errors pass through. */
export function asEngineError(err: unknown, redactor: SecretRedactor): unknown {
  if (!isWorkspaceError(err)) return err;
  if (err.code === "busy")
    return new EngineError(
      "busy",
      "A run is active in this chat. Stop it or wait for it to finish.",
    );
  if (err.code === "notfound") return new EngineError("no_checkout", redactor.redact(err.message));
  return new EngineError("refused", redactor.redact(err.message), { code: err.code });
}

/**
 * `EngineError.detail.reason` of a session action refused on a helper's session. Commit, discard
 * and pull requests exist only on the root session (architecture 8): a helper works in its
 * caller's folder, and only the caller's thread may act on it.
 */
export const HELPER_SESSION_REFUSAL = "helper_session";

function refuseOnHelper(session: Session): void {
  if (session.parentSessionId)
    throw new EngineError(
      "refused",
      "This is a helper's part of the work. Commit, discard or open a pull request from the chat that asked for it.",
      { reason: HELPER_SESSION_REFUSAL, rootSessionId: session.rootSessionId },
    );
}

export { nextRemoteNames, remoteNameCandidates } from "../proposals/publish.js";

export function createSessionActions(d: SessionActionsDeps) {
  const { spaces, workspaces, approvals, audit, redactor } = d;
  const isComputerRun = d.isComputerRun ?? neverComputerRun;
  const writeups = createWriteups({ ...(d.ask ? { ask: d.ask } : {}), redactor });
  /** workspace id → when its base was last fetched. */
  const fetchedAt = new Map<string, number>();

  /**
   * The writeup of this copy's work (decisions 11, 14). The agent is asked only when nothing holds
   * the copy: a run's lock would make the ask wait for the whole run.
   */
  async function writeupOf(
    space: SpaceRef,
    session: Session,
    ref: CheckoutRef,
    o: Pick<WriteupFacts, "kind" | "files" | "baseBranch"> & { lease?: Release | undefined },
  ): Promise<{ writeup: Writeup; agentName: string }> {
    const agent = session.agentId
      ? await inSpace(space, (db) => getAgent(db, session.agentId!)).catch(() => null)
      : null;
    const facts: WriteupFacts = {
      ...o,
      chatTitle: session.title ?? "",
      agentName: agent?.name ?? "",
    };
    const free = !o.lease && !workspaces.isRunning(ref.checkoutPath);
    const writeup = free
      ? await writeups.writeup(space, session.id, facts)
      : writeups.plain(facts);
    return { writeup, agentName: facts.agentName };
  }

  /** The newest folder check recorded for the session by `run_checks`. */
  async function checksOf(space: SpaceRef, sessionId: string): Promise<ChecksNote | null> {
    const rows = await inSpace(space, (db) => listAudit(db, { target: sessionId, action: CHECKS_AUDIT_ACTION, limit: 1 })).catch(
      () => [],
    );
    const row = rows[0];
    if (!row) return null;
    const x = row.detail as { result?: unknown; sha?: unknown; dirty?: unknown; detail?: unknown };
    if (x.result !== "passed" && x.result !== "failed") return null;
    return {
      result: x.result,
      sha: typeof x.sha === "string" ? x.sha : null,
      dirty: x.dirty === true,
      detail: typeof x.detail === "string" ? x.detail : "",
    };
  }

  /**
   * The remote name of a branch going out (decision 13). A branch pushed before keeps the name it
   * has there, so the same pull request is updated: the recorded `polvo/*` name, or its own name
   * when it was pushed before remote names existed. Otherwise `polvo/<slug>`, with `-2`, `-3`, `-4`
   * or the short commit when the remote already has that name for another commit.
   */
  async function remoteNameFor(
    space: SpaceRef,
    workspace: Workspace,
    ref: CheckoutRef,
    o: { slug: string; tipSha: string; pushedBefore: boolean },
  ): Promise<string> {
    const recorded = await workspaces.remoteBranchOf(ref).catch(() => null);
    if (recorded) return recorded;
    if (o.pushedBefore) return ref.branch;
    const candidates = remoteNameCandidates(`polvo/${o.slug}`, o.tipSha);
    const headOf = async (branch: string): Promise<string | null> => {
      const look = (auth?: Parameters<Workspaces["remoteHead"]>[0]["auth"]) =>
        workspaces.remoteHead({
          mirrorPath: ref.mirrorPath,
          remoteUrl: workspace.remoteUrl!,
          branch,
          ...(auth ? { auth } : {}),
        });
      return workspace.pushCredentialId
        ? d.credentials.withGitAuth(space, workspace.pushCredentialId, look)
        : look();
    };
    for (const name of candidates) {
      let head: string | null;
      try {
        head = await headOf(name);
      } catch (err) {
        // The remote cannot be asked now: the push itself refuses a name that is taken (no force).
        d.log.warn({ err: redactor.redactError(err) }, "could not look up a remote branch name");
        return name;
      }
      if (head === null || head === o.tipSha) return name;
    }
    return candidates[candidates.length - 1]!;
  }
  const published = new Set<(space: SpaceRef, info: PublishedInfo) => void | Promise<void>>();

  /** Called at the end of `executeApproved`, whether it worked or not. A throw is logged. */
  function onPublished(
    fn: (space: SpaceRef, info: PublishedInfo) => void | Promise<void>,
  ): Disposable {
    published.add(fn);
    return { dispose: () => void published.delete(fn) };
  }

  async function tellPublished(space: SpaceRef, info: PublishedInfo): Promise<void> {
    for (const fn of [...published]) {
      try {
        await fn(space, info);
      } catch (err) {
        d.log.error({ err: redactor.redactError(err) }, "a published listener failed");
      }
    }
  }

  /**
   * The session and the checkout an action is about: the default folder when `workspaceId` is
   * absent or the session's own, else the session's checkout of that extra folder (`folder`).
   */
  async function load(space: SpaceRef, sessionId: string, workspaceId?: string | null) {
    const rt = await spaces.resolve(space);
    const session = await inSpace(space, (db) => getSession(db, sessionId));
    if (!session) throw new EngineError("not_found", "That chat does not exist.");
    if (!workspaceId || workspaceId === session.workspaceId)
      return { rt, session, ref: checkoutRefOf(spaces, rt, session), folder: null };
    const folder = await inSpace(space, (db) => getSessionWorkspace(db, session.id, workspaceId));
    if (!folder) throw new EngineError("no_checkout", "This chat has no checkout of that folder.");
    return { rt, session, ref: extraCheckoutRefOf(spaces, rt, folder), folder };
  }

  /**
   * A stacked child its lead merged has no copy or branch left: its work is in the lead's branch
   * and goes out with the lead's pull request. Said as that, not as "no workspace folder".
   */
  async function refuseOnMergedChild(space: SpaceRef, session: Session): Promise<void> {
    if (!session.threadId) return;
    const threadId = session.threadId;
    const merged = await inSpace(space, async (db) => {
      const child = await getChildByThread(db, threadId);
      if (child?.state !== "merged") return null;
      const lead = await getThread(db, child.parentThreadId);
      const leadAgent = lead?.agentId ? await getAgent(db, lead.agentId) : null;
      const title = lead
        ? lead.title.trim() || (lead.isDefault ? (leadAgent?.name ?? "the lead") : "New chat")
        : "the lead's chat";
      return { leadThreadId: child.parentThreadId, title };
    });
    if (!merged) return;
    throw new EngineError("refused", sentences.mergedIntoLead(merged.title), {
      reason: MERGED_INTO_LEAD_REFUSAL,
      leadThreadId: merged.leadThreadId,
    });
  }

  function need(ref: CheckoutRef | null): CheckoutRef {
    if (!ref) throw new EngineError("no_checkout", "This chat has no workspace folder.");
    return ref;
  }

  const changed = (space: SpaceRef, session: Pick<Session, "id" | "threadId">) => {
    d.events.emit("session.changed", {
      spaceId: space.id,
      sessionId: session.id,
      threadId: session.threadId,
    });
  };

  async function status(
    space: SpaceRef,
    sessionId: string,
    o: { workspaceId?: string | null } = {},
  ): Promise<SessionStatus> {
    const { session, ref, folder } = await load(space, sessionId, o.workspaceId);
    const at = folder ?? session;
    const base = { branch: at.branch, prUrl: at.prUrl };
    if (!at.checkoutPath) return { kind: "none", running: false, status: null, ...base };
    const running = workspaces.isRunning(at.checkoutPath);
    if (!ref) return { kind: "scratch", running, status: null, ...base };
    try {
      return { kind: "checkout", running, status: await workspaces.status(ref), ...base };
    } catch (err) {
      throw asEngineError(err, redactor);
    }
  }

  /**
   * A patch shows what the agent wrote, and an agent can write a secret into any file (SAFE-4):
   * known secrets (credentials, the checkout's `.env` values, read again now) are masked.
   */
  async function redactedPatches<T extends { patches: FilePatch[] }>(
    c: CheckoutRef,
    d: T,
  ): Promise<T> {
    await redactor.refreshDotenv(c.checkoutPath).catch(() => undefined);
    return { ...d, patches: d.patches.map(redactPatch) };
  }
  const redactPatch = (p: FilePatch): FilePatch =>
    p.patch === null ? p : { ...p, patch: redactor.redact(p.patch) };

  async function diff(space: SpaceRef, sessionId: string, o: { workspaceId?: string | null } = {}) {
    const { ref } = await load(space, sessionId, o.workspaceId);
    try {
      const c = need(ref);
      return await redactedPatches(c, await workspaces.diff(c));
    } catch (err) {
      throw asEngineError(err, redactor);
    }
  }

  /**
   * `base..tip` of a folder's mirror: a pull request proposal's pinned range (pr-proposals design
   * 2.7). Redacted as the chat's diff is; the checkout's `.env` values are read again when it has one.
   */
  async function rangeDiff(
    space: SpaceRef,
    o: { workspaceId: string; base: string; tip: string; checkoutPath: string | null },
  ) {
    const rt = await spaces.resolve(space);
    try {
      if (o.checkoutPath) await redactor.refreshDotenv(o.checkoutPath).catch(() => undefined);
      const d = await workspaces.rangeDiff({
        mirrorPath: spaces.paths(rt).mirror(o.workspaceId),
        base: o.base,
        tip: o.tip,
      });
      return { ...d, patches: d.patches.map(redactPatch) };
    } catch (err) {
      throw asEngineError(err, redactor);
    }
  }

  async function diffFile(
    space: SpaceRef,
    sessionId: string,
    file: string,
    o: { workspaceId?: string | null } = {},
  ): Promise<FilePatch> {
    const { ref } = await load(space, sessionId, o.workspaceId);
    try {
      const c = need(ref);
      const one = await redactedPatches(c, { patches: [await workspaces.diffFile(c, file)] });
      return one.patches[0]!;
    } catch (err) {
      throw asEngineError(err, redactor);
    }
  }

  /**
   * Commits the working tree as the owner. `sha: null`: there was nothing to commit. An empty
   * `message` gets the writeup's (decision 15): written by the chat's agent for reviewers, never
   * its reply to the owner.
   */
  async function commitRef(
    space: SpaceRef,
    rt: SpaceRuntime,
    session: Session,
    ref: CheckoutRef,
    o: {
      message?: string;
      by: { userId: string };
      /** Set when `ref` is the session's checkout of an extra folder: its row is updated instead. */
      folder?: SessionWorkspace | null;
      /**
       * The calling run's lease of this copy (orchestration design 2.1): a host tool commits the
       * lead's work while the lead's run holds the copy. Without it a run's lock answers `busy`.
       */
      lease?: Release;
    },
  ) {
    const folder = o.folder ?? null;
    let message = (o.message ?? "").trim();
    let result: Awaited<ReturnType<Workspaces["commit"]>>;
    // A computer run's own commits come into the mirror before anything reads the branch (8.2).
    // An adopt refusal stops the action: it throws, nothing is folded.
    let adopted: Awaited<ReturnType<typeof adoptBeforeRead>> = null;
    try {
      adopted = await adoptBeforeRead(workspaces, isComputerRun, session.id, ref, o.lease);
    } catch (err) {
      throw asEngineError(err, redactor);
    }
    if (adopted?.adopted) {
      const patch = { tipSha: adopted.tipSha };
      await inSpace<unknown>(space, (db) =>
        folder
          ? updateSessionWorkspace(db, session.id, folder.workspaceId, patch)
          : updateSession(db, session.id, patch),
      );
    }
    try {
      if (!message) {
        const st = await workspaces.status(ref);
        // Nothing to save: no run for a message nobody reads; `commit` answers sha null.
        const files = st.stat.files.map((f) => f.path);
        const workspace =
          files.length > 0
            ? await inSpace(space, (db) => getWorkspace(db, folder?.workspaceId ?? session.workspaceId!))
            : null;
        message =
          files.length > 0
            ? commitMessageOf(
                (
                  await writeupOf(space, session, ref, {
                    kind: "commit",
                    files,
                    baseBranch: workspace?.baseBranch ?? null,
                    lease: o.lease,
                  })
                ).writeup,
              )
            : "chore: save changes";
      }
      result = await workspaces.commit(
        ref,
        {
          message,
          author: { name: rt.owner.name, email: rt.owner.email },
        },
        o.lease ? { lease: o.lease } : undefined,
      );
    } catch (err) {
      throw asEngineError(err, redactor);
    }
    if (result.sha) {
      const sha = result.sha;
      const patch = {
        tipSha: sha,
        changes: (result.skippedFiles.length > 0 ? "uncommitted" : "committed") as SessionChanges,
      };
      await inSpace<unknown>(space, (db) =>
        folder
          ? updateSessionWorkspace(db, session.id, folder.workspaceId, patch)
          : updateSession(db, session.id, patch),
      );
      await audit.record(space, {
        actor: { kind: "owner", ref: o.by.userId },
        action: "session.commit",
        target: session.id,
        detail: {
          sha,
          branch: ref.branch,
          files: result.stat.files.length,
          ...(folder ? { workspaceId: folder.workspaceId } : {}),
        },
      });
      changed(space, session);
    }
    return { ...result, message };
  }

  async function commit(
    space: SpaceRef,
    sessionId: string,
    o: { message?: string; by: { userId: string }; workspaceId?: string | null },
  ) {
    const { rt, session, ref, folder } = await load(space, sessionId, o.workspaceId);
    refuseOnHelper(session);
    return commitRef(space, rt, session, need(ref), { ...o, folder });
  }

  /** Removes the checkout and its branch. Without `confirm`, unsaved work answers `needsConfirm` (CHAT-26). */
  async function discardRef(
    space: SpaceRef,
    session: Session,
    ref: CheckoutRef,
    o: { confirm?: boolean; by: { userId: string } },
    /** Set when `ref` is the session's checkout of an extra folder: its row is updated instead. */
    folder: SessionWorkspace | null = null,
  ): Promise<{ needsConfirm: boolean }> {
    let result: { needsConfirm: boolean };
    try {
      result = await workspaces.discard(ref, { force: o.confirm === true });
    } catch (err) {
      throw asEngineError(err, redactor);
    }
    if (result.needsConfirm) return result;
    const patch = { checkoutPath: null, changes: "discarded" as const };
    await inSpace<unknown>(space, (db) =>
      folder
        ? updateSessionWorkspace(db, session.id, folder.workspaceId, patch)
        : updateSession(db, session.id, patch),
    );
    redactor.forgetDotenv(ref.checkoutPath);
    await audit.record(space, {
      actor: { kind: "owner", ref: o.by.userId },
      action: "session.discard",
      target: session.id,
      detail: { branch: ref.branch, ...(folder ? { workspaceId: folder.workspaceId } : {}) },
    });
    changed(space, session);
    return result;
  }

  async function discard(
    space: SpaceRef,
    sessionId: string,
    o: { confirm?: boolean; by: { userId: string }; workspaceId?: string | null },
  ): Promise<{ needsConfirm: boolean }> {
    const { rt, session, ref, folder } = await load(space, sessionId, o.workspaceId);
    refuseOnHelper(session);
    if (ref) return discardRef(space, session, ref, o, folder);
    // An extra folder already discarded: nothing left to remove.
    if (folder) return { needsConfirm: false };
    if (!session.checkoutPath) return { needsConfirm: false };
    // A scratch folder: nothing in git to lose track of, but the files go.
    if (workspaces.isRunning(session.checkoutPath))
      throw new EngineError(
        "busy",
        "A run is active in this chat. Stop it or wait for it to finish.",
      );
    if (!o.confirm) return { needsConfirm: true };
    await workspaces.removeDirectory({ path: session.checkoutPath, runAs: rt.runAs });
    await inSpace(space, (db) =>
      updateSession(db, session.id, { checkoutPath: null, changes: "discarded" }),
    );
    changed(space, session);
    return { needsConfirm: false };
  }

  /**
   * Asks to push the branch and (unless `pushOnly`) open a pull request. Nothing leaves until the
   * owner approves the card; the approval is bound to this branch at this commit on this remote.
   *
   * The owner's "Open a pull request" on a chat's main folder (pr-proposals design 2.3): the
   * chat's proposal is made (or updated: re-pinned to this commit) on its lead chat, and the card
   * is its approval, so the button keeps working end to end. A stacked child's proposal stacks on
   * its lead's and goes out after it. `pushOnly` and extra folders keep the plain card.
   */
  async function requestPr(
    space: SpaceRef,
    sessionId: string,
    o: {
      title?: string;
      body?: string;
      pushOnly?: boolean;
      by: { userId: string };
      workspaceId?: string | null;
    },
  ): Promise<{ approvalId: string }> {
    const { session, ref: maybe, folder } = await load(space, sessionId, o.workspaceId);
    refuseOnHelper(session);
    await refuseOnMergedChild(space, session);
    const ref = need(maybe);
    const workspaceId = folder ? folder.workspaceId : session.workspaceId!;
    const workspace = await inSpace(space, (db) => getWorkspace(db, workspaceId));
    if (!workspace?.remoteUrl)
      throw new EngineError("refused", "This workspace has no remote to push to.");
    if (!workspace.baseBranch)
      throw new EngineError("refused", "This workspace has no base branch.");
    let st: CheckoutStatus;
    try {
      st = await workspaces.status(ref);
    } catch (err) {
      throw asEngineError(err, redactor);
    }
    if (!st.clean)
      throw new EngineError("unsaved_work", "Commit or discard the uncommitted changes first.", {
        files: st.stat.files.length,
      });
    if (st.appCommits === 0) throw new EngineError("refused", "There is nothing to push yet.");
    const settings = await inSpace(space, (db) => getSpaceSettings(db));
    const remote = stripUserInfo(workspace.remoteUrl);
    const at = folder ?? session;

    if (!o.pushOnly && !folder && session.threadId) {
      const p = await proposals.propose(space, {
        sourceThreadId: session.threadId,
        sessionId: session.id,
        ...(o.title?.trim() ? { title: o.title } : {}),
        ...(o.body !== undefined ? { body: o.body } : {}),
        commitUnsaved: false,
        by: { kind: "owner", userId: o.by.userId },
      });
      const remoteBranch = p.remoteBranch ?? ref.branch;
      const binding: PrBinding = {
        kind: "pr",
        sessionId: session.id,
        workspaceId: workspace.id,
        branch: ref.branch,
        remoteBranch,
        tipSha: p.tipSha,
        remoteUrl: workspace.remoteUrl,
        base: p.baseBranch,
        title: p.title,
        body: p.body,
        proposalId: p.id,
        textVersion: p.textVersion,
      };
      const stacked = p.baseKind === "stack";
      return approvals.request(space, {
        origin: { kind: "session_action", sessionId: session.id, action: "pr" },
        sessionId: session.id,
        ...(session.agentId ? { agentId: session.agentId } : {}),
        action: "Open pull request",
        summary: `Push ${remoteBranch} to ${remote} and open a pull request into ${p.baseBranch}.${
          stacked ? " It goes out once the pull request under it is open." : ""
        }`,
        details: [
          { label: "Branch", value: remoteBranch },
          { label: "Remote", value: remote },
          ...(stacked ? [{ label: "Into", value: p.baseBranch }] : []),
          { label: "Commit", value: p.tipSha.slice(0, 12) },
          { label: "Commits", value: String(st.appCommits) },
          { label: "Title", value: p.title },
          ...(p.body ? [{ label: "Description", value: p.body }] : []),
        ],
        binding,
        expiresInMs: settings.chatApprovalMinutes * 60_000,
      });
    }

    // The writeup (decisions 11-15): asked before the card, so the owner approves what goes out.
    // An explicit title and body (an owner's, or a lead's for its child) win; then no run is needed.
    const title = o.title?.trim() || null;
    const recorded = await workspaces.remoteBranchOf(ref).catch(() => null);
    const pushedBefore = !!at.prUrl;
    const needsText = !o.pushOnly && (!title || o.body === undefined);
    const needsName = !recorded && !pushedBefore && !title;
    let written: { writeup: Writeup; agentName: string } | null = null;
    if (needsText || needsName) {
      const files = await workspaces
        .branchChanges(ref)
        .then((c) => c.files)
        .catch(() => [] as string[]);
      written = await writeupOf(space, session, ref, {
        kind: "pr",
        files,
        baseBranch: workspace.baseBranch,
      });
    }
    const slug = (title ? branchSlug(title) : null) ?? written?.writeup.branch ?? "changes";
    const remoteBranch = await remoteNameFor(space, workspace, ref, {
      slug,
      tipSha: st.tipSha,
      pushedBefore,
    });
    const body =
      o.body ??
      (written
        ? composePrBody(written.writeup, {
            checks: await checksOf(space, session.id),
            tipSha: st.tipSha,
            chatTitle: redactor.redact(session.title ?? ""),
            agentName: written.agentName,
          })
        : "");
    const binding: PrBinding = {
      kind: o.pushOnly ? "push" : "pr",
      sessionId: session.id,
      workspaceId: workspace.id,
      branch: ref.branch,
      remoteBranch,
      tipSha: st.tipSha,
      remoteUrl: workspace.remoteUrl,
      base: workspace.baseBranch,
      title:
        title ||
        written?.writeup.prTitle ||
        redactor.redact(session.title?.trim() ?? "") ||
        remoteBranch,
      body,
    };
    return approvals.request(space, {
      origin: { kind: "session_action", sessionId: session.id, action: "pr" },
      sessionId: session.id,
      ...(session.agentId ? { agentId: session.agentId } : {}),
      action: o.pushOnly ? "Push branch" : "Open pull request",
      summary: o.pushOnly
        ? `Push ${remoteBranch} to ${remote}.`
        : `Push ${remoteBranch} to ${remote} and open a pull request into ${workspace.baseBranch}.`,
      details: [
        { label: "Branch", value: remoteBranch },
        { label: "Remote", value: remote },
        { label: "Commit", value: st.tipSha.slice(0, 12) },
        { label: "Commits", value: String(st.appCommits) },
        ...(o.pushOnly
          ? []
          : [
              { label: "Title", value: binding.title },
              ...(body ? [{ label: "Description", value: body }] : []),
            ]),
      ],
      binding,
      expiresInMs: settings.chatApprovalMinutes * 60_000,
    });
  }

  /** Runs an approved push or pull request, on the binding and nothing else. Used once per approval. */
  async function executeApproved(
    space: SpaceRef,
    approval: Approval | ApprovalView,
  ): Promise<void> {
    const b = approval.binding as PrBinding | null;
    if (!b || (b.kind !== "pr" && b.kind !== "push")) return;
    const used = await approvals.consume(space, approval.id, {
      tool: "session:pr",
      sessionId: b.sessionId,
    });
    if (!used) return;
    if (b.proposalId) return approvedProposal(space, approval, b, b.proposalId);
    const say = (text: string, card?: unknown) =>
      inSpace(space, (db) =>
        appendMessage(db, {
          sessionId: b.sessionId,
          author: { kind: "system" },
          text,
          ...(card ? { card } : {}),
        }),
      ).then(() => undefined);
    const by = { kind: "owner" as const, ref: approval.decidedBy ?? null };
    const outcome: { ok: boolean; prUrl: string | null; error: string | null } = {
      ok: false,
      prUrl: null,
      error: null,
    };
    try {
      const { session, ref: maybe, folder } = await load(space, b.sessionId, b.workspaceId);
      const ref = need(maybe);
      const workspace = await inSpace(space, (db) => getWorkspace(db, b.workspaceId));
      if (!workspace) throw new EngineError("refused", "The workspace no longer exists.");
      // The card showed one commit on one branch going to one remote. Anything else is a new request.
      const st = await workspaces.status(ref);
      if (
        ref.branch !== b.branch ||
        st.tipSha !== b.tipSha ||
        !st.clean ||
        workspace.remoteUrl !== b.remoteUrl
      ) {
        outcome.error = "the branch changed after the approval";
        await say(
          "Nothing was pushed: the branch changed after you approved. Ask again to push the new state.",
        );
        return;
      }
      const out = await publishBranch(d, space, {
        ref,
        pushCredentialId: workspace.pushCredentialId,
        remoteUrl: b.remoteUrl,
        tipSha: b.tipSha,
        remoteBranch: b.remoteBranch ?? b.branch,
        base: b.base,
        title: b.title,
        body: b.body,
        openPr: b.kind === "pr",
      });
      const remoteBranch = out.remoteBranch;
      const prUrl = out.prUrl;
      const compare = out.compareUrl;
      outcome.ok = true;
      outcome.prUrl = prUrl;
      const link: string | null = prUrl ?? compare;
      const opened = {
        ...(prUrl ? { prUrl, changes: "pr_open" as const } : {}),
        tipSha: b.tipSha,
      };
      await inSpace<unknown>(space, (db) =>
        folder
          ? updateSessionWorkspace(db, session.id, folder.workspaceId, opened)
          : updateSession(db, session.id, opened),
      );
      await say(
        prUrl
          ? `Opened a pull request for ${remoteBranch}.`
          : b.kind === "pr"
            ? `Pushed ${remoteBranch}. Open the pull request from the link.`
            : `Pushed ${remoteBranch}.`,
        link
          ? { kind: "link", title: prUrl ? b.title : `Compare ${remoteBranch}`, url: link }
          : undefined,
      );
      await audit.record(space, {
        actor: by,
        action: b.kind === "pr" ? "session.pr" : "session.push",
        target: b.sessionId,
        detail: { approvalId: approval.id, branch: b.branch, remoteBranch, sha: b.tipSha, prUrl },
      });
      changed(space, session);
    } catch (err) {
      const shown = asEngineError(err, redactor);
      const message = redactor.redactError(shown);
      d.log.warn({ sessionId: b.sessionId, err: message }, "push failed");
      outcome.ok = false;
      outcome.error = message;
      await say(`The push did not go through: ${message}`).catch(() => undefined);
      await audit.record(space, {
        actor: by,
        action: b.kind === "pr" ? "session.pr" : "session.push",
        target: b.sessionId,
        detail: { approvalId: approval.id, ok: false, error: message },
      });
    } finally {
      const session = await inSpace(space, (db) => getSession(db, b.sessionId)).catch(() => null);
      if (session?.threadId)
        d.events.emit("thread.changed", { spaceId: space.id, threadId: session.threadId });
      await tellPublished(space, {
        sessionId: b.sessionId,
        threadId: session?.threadId ?? null,
        kind: b.kind,
        ...outcome,
      });
    }
  }

  /**
   * An approved card of a proposal: the owner's approval of that proposal at the card's commit.
   * The publish itself tells the chat how it went; here only what did not start is said.
   */
  async function approvedProposal(
    space: SpaceRef,
    approval: Approval | ApprovalView,
    b: PrBinding,
    proposalId: string,
  ): Promise<void> {
    const say = (text: string) =>
      inSpace(space, (db) =>
        appendMessage(db, { sessionId: b.sessionId, author: { kind: "system" }, text }),
      ).then(() => undefined);
    let error: string | null = null;
    try {
      const outcome = await proposals.approveFromCard(space, proposalId, {
        userId: approval.decidedBy ?? "",
        tipSha: b.tipSha,
        title: b.title,
        body: b.body,
        ...(b.textVersion ? { textVersion: b.textVersion } : {}),
      });
      if (outcome === "changed") {
        error = "the branch or its text changed after the card was made";
        await say(
          "Nothing was pushed: the branch or the pull request's text changed after this card was made. Ask again to see and approve what would go out now.",
        );
      } else if (outcome === "waiting_parent")
        await say("Approved. It goes out once the pull request under it is open.");
      return;
    } catch (err) {
      error = redactor.redactError(asEngineError(err, redactor));
      d.log.warn({ sessionId: b.sessionId, err: error }, "push failed");
      await say(`The push did not go through: ${error}`).catch(() => undefined);
    } finally {
      if (error) {
        const session = await inSpace(space, (db) => getSession(db, b.sessionId)).catch(() => null);
        await tellPublished(space, {
          sessionId: b.sessionId,
          threadId: session?.threadId ?? null,
          kind: "pr",
          ok: false,
          prUrl: null,
          error,
        });
      }
    }
  }

  /** WS-8: chats whose folder has seen no activity for the space's stale period. Report only. */
  async function listStale(space: SpaceRef): Promise<Session[]> {
    return inSpace(space, async (db) => {
      const settings = await getSpaceSettings(db);
      return listStaleSessions(db, new Date(Date.now() - settings.staleAfterDays * 86_400_000));
    });
  }

  /** Saves an uploaded image into the session's folder, creating the folder if this is its first use. */
  async function saveAttachment(
    space: SpaceRef,
    sessionId: string,
    o: { messageId: string; data: Buffer },
  ): Promise<{ path: string; mime: string }> {
    const { rt, session } = await load(space, sessionId);
    const agent = session.agentId
      ? await inSpace(space, (db) => getAgent(db, session.agentId!))
      : null;
    if (!agent) throw new EngineError("agent_unavailable", "This chat's agent no longer exists.");
    try {
      const workdir = await d.workdirs.ensure(space, rt, session, agent);
      const saved = await workspaces.saveAttachment({
        path: workdir.path,
        messageId: o.messageId,
        data: o.data,
        runAs: rt.runAs,
      });
      return { path: saved.relPath, mime: saved.type.mime };
    } catch (err) {
      throw asEngineError(err, redactor);
    }
  }

  /** Clones a workspace's mirror and records the outcome on its row. Never throws for a clone failure. */
  async function prepareWorkspace(space: SpaceRef, workspaceId: string): Promise<Workspace | null> {
    const rt = await spaces.resolve(space);
    const workspace = await inSpace(space, (db) => getWorkspace(db, workspaceId));
    if (!workspace) throw new EngineError("not_found", "That workspace does not exist.");
    const mirrorPath = spaces.paths(rt).mirror(workspace.id);
    const source =
      workspace.sourceKind === "path"
        ? ({ kind: "path", path: workspace.sourcePath! } as const)
        : ({ kind: "clone", url: workspace.cloneUrl! } as const);
    try {
      // Mirrors are host-owned; the space's harness group may read them (architecture 6.1).
      await mkdir(path.dirname(mirrorPath), { recursive: true, mode: 0o750 });
      if (rt.gid !== null)
        await chown(path.dirname(mirrorPath), process.getuid?.() ?? -1, rt.gid).catch(
          () => undefined,
        );
      const clone = (auth?: Parameters<Workspaces["createMirror"]>[0]["auth"]) =>
        workspaces.createMirror({ source, mirrorPath, gid: rt.gid, ...(auth ? { auth } : {}) });
      let made: { defaultBranch: string; remoteUrl: string | null } | null = null;
      if (workspace.cloneCredentialId)
        await d.credentials.withGitAuth(space, workspace.cloneCredentialId, async (auth) => {
          made = await clone(auth);
        });
      else made = await clone();
      const result = made;
      return await inSpace(space, async (db) => {
        if (result)
          await updateWorkspace(db, workspace.id, {
            ...(workspace.baseBranch ? {} : { baseBranch: result.defaultBranch }),
            ...(workspace.remoteUrl || !result.remoteUrl ? {} : { remoteUrl: result.remoteUrl }),
          });
        return setWorkspaceStatus(db, workspace.id, "ready");
      });
    } catch (err) {
      const detail = redactor.redactError(asEngineError(err, redactor));
      d.log.warn({ workspaceId, err: detail }, "workspace clone failed");
      return inSpace(space, (db) =>
        setWorkspaceStatus(db, workspace.id, "error", cloneProblem(workspace, detail, d.githubGitBase)),
      );
    }
  }

  /** The GitHub token's credential id for a GitHub clone URL, when the plugin has one. */
  async function gitCredentialFor(space: SpaceRef, cloneUrl: string): Promise<string | null> {
    if (!isGithubUrl(cloneUrl, d.githubGitBase)) return null;
    return inSpace(
      space,
      async (db) => (await getCredentialBySlot(db, GITHUB_PLUGIN_ID, GITHUB_TOKEN_SLOT))?.id ?? null,
    );
  }

  /**
   * Fetches a folder's base from where it came from, at most once a minute unless `force`. A
   * failure is logged and returned as a short redacted reason; null means fetched (or cached).
   */
  async function fetchBase(
    space: SpaceRef,
    rt: SpaceRuntime,
    workspace: Workspace,
    force = false,
  ): Promise<string | null> {
    const last = fetchedAt.get(workspace.id) ?? 0;
    if (!force && Date.now() - last < FETCH_TTL_MS) return null;
    const mirrorPath = spaces.paths(rt).mirror(workspace.id);
    try {
      if (workspace.cloneCredentialId)
        await d.credentials.withGitAuth(space, workspace.cloneCredentialId, (auth) =>
          workspaces.updateBase({ mirrorPath, auth }),
        );
      else await workspaces.updateBase({ mirrorPath });
      fetchedAt.set(workspace.id, Date.now());
      return null;
    } catch (err) {
      const detail = redactor.redactError(err);
      d.log.warn({ workspaceId: workspace.id, err: detail }, "could not fetch the folder's base");
      return shortReason(detail);
    }
  }

  /** The chat's folders that are git checkouts, the default first. */
  async function foldersOf(space: SpaceRef, session: Session) {
    const rows = await inSpace(space, (db) => listSessionWorkspaces(db, session.id));
    const out: { workspaceId: string; baseSha: string }[] = [];
    if (session.workspaceId && session.checkoutPath && session.baseSha)
      out.push({ workspaceId: session.workspaceId, baseSha: session.baseSha });
    for (const r of rows) if (r.checkoutPath) out.push({ workspaceId: r.workspaceId, baseSha: r.baseSha });
    return out;
  }

  async function freshness(space: SpaceRef, sessionId: string): Promise<FolderFreshness[]> {
    const rt = await spaces.resolve(space);
    const session = await inSpace(space, (db) => getSession(db, sessionId));
    if (!session) throw new EngineError("not_found", "That chat does not exist.");
    const items: FolderFreshness[] = [];
    for (const f of await foldersOf(space, session)) {
      const workspace = await inSpace(space, (db) => getWorkspace(db, f.workspaceId));
      if (!workspace || workspace.archivedAt || !workspace.baseBranch) continue;
      await fetchBase(space, rt, workspace);
      const behind = await workspaces
        .behind({
          mirrorPath: spaces.paths(rt).mirror(workspace.id),
          baseBranch: workspace.baseBranch,
          baseSha: f.baseSha,
        })
        .catch(() => null);
      items.push({ workspaceId: workspace.id, name: workspace.name, baseBranch: workspace.baseBranch, behind });
    }
    return items;
  }

  /**
   * "Fetch and sync" one folder of a chat: never while a run uses it, never over unsaved work.
   * Kept changes that have not landed get the base merged in, as the owner; a merge that would
   * conflict changes nothing and answers the paths.
   */
  async function sync(
    space: SpaceRef,
    sessionId: string,
    o: { workspaceId?: string | null; by: { userId: string } },
  ): Promise<SyncResult> {
    const { rt, session, ref: maybe, folder } = await load(space, sessionId, o.workspaceId);
    const ref = need(maybe);
    const workspaceId = folder ? folder.workspaceId : session.workspaceId!;
    const workspace = await inSpace(space, (db) => getWorkspace(db, workspaceId));
    if (!workspace?.baseBranch) throw new EngineError("no_checkout", "That folder has no base branch.");
    if (workspaces.isRunning(ref.checkoutPath))
      throw new EngineError("busy", "A run is active in this chat. Stop it or wait for it to finish.");
    // A failed fetch does not stop the sync: it runs against what the mirror has, and says so.
    const fetchError = await fetchBase(space, rt, workspace, true);
    const fetched = fetchError ? { fetchError } : {};
    let res: Awaited<ReturnType<Workspaces["syncToBase"]>>;
    try {
      res = await workspaces.syncToBase(ref, workspace.baseBranch, {
        author: { name: rt.owner.name, email: rt.owner.email },
      });
    } catch (err) {
      throw asEngineError(err, redactor);
    }
    if (res.status !== "synced" && res.status !== "current") {
      const behind = await workspaces
        .behind({
          mirrorPath: spaces.paths(rt).mirror(workspace.id),
          baseBranch: workspace.baseBranch,
          baseSha: ref.baseSha,
        })
        .catch(() => null);
      return res.status === "conflicts"
        ? { status: res.status, behind, conflicts: res.conflicts, ...fetched }
        : { status: res.status, behind, ...fetched };
    }
    if (res.status === "synced") {
      // Kept work that landed in the base: its pull request is done, the next push opens a new one.
      // Kept work that did not land keeps its pull request; only the base moved under it.
      const patch = res.landed
        ? { baseSha: res.baseSha, tipSha: res.baseSha, prUrl: null, changes: "none" as const }
        : { baseSha: res.baseSha, tipSha: res.tipSha ?? res.baseSha };
      await inSpace<unknown>(space, (db) =>
        folder
          ? updateSessionWorkspace(db, session.id, folder.workspaceId, patch)
          : updateSession(db, session.id, patch),
      );
      await audit.record(space, {
        actor: { kind: "owner", ref: o.by.userId },
        action: "session.sync",
        target: session.id,
        detail: {
          branch: ref.branch,
          baseSha: res.baseSha,
          workspaceId,
          ...(res.landed ? { landed: true } : {}),
          ...(res.merged ? { merged: true, tipSha: res.tipSha } : {}),
        },
      });
      changed(space, session);
    }
    return { status: res.status, behind: 0, ...(res.merged ? { merged: true as const } : {}), ...fetched };
  }

  // Proposals (pr-proposals design 2.3) read and commit the chat's copy with the actions above.
  const proposals: Proposals = createProposals({
    workspaces,
    credentials: d.credentials,
    audit,
    redactor,
    events: d.events,
    log: d.log.child({ area: "proposals" }),
    session: {
      load,
      commitRef,
      writeupOf,
      checksOf,
      remoteNameFor,
      refuseOnMergedChild,
      rangeDiff,
      tellPublished,
    },
  });
  // The owner denied the card of a proposal: the proposal is rejected. Expired or cancelled cards
  // leave it proposed, on the lead chat, for a later decision.
  approvals.onResolved((space, approval) => {
    const b = approval.binding as PrBinding | null;
    if (approval.status !== "denied" || approval.origin.kind !== "session_action" || !b?.proposalId)
      return;
    return proposals
      .decide(space, b.proposalId, {
        decision: "reject",
        by: { userId: approval.decidedBy ?? "" },
      })
      .then(
        () => undefined,
        (err: unknown) => {
          if (!isEngineError(err, "not_open"))
            d.log.warn({ err: redactor.redactError(err) }, "a denied proposal card was not applied");
        },
      );
  });

  return {
    proposals,
    load,
    status,
    freshness,
    sync,
    gitCredentialFor,
    diff,
    diffFile,
    rangeDiff,
    commit,
    commitRef,
    isComputerRun,
    discard,
    discardRef,
    requestPr,
    executeApproved,
    onPublished,
    listStale,
    saveAttachment,
    prepareWorkspace,
  };
}

export type SessionActions = ReturnType<typeof createSessionActions>;
