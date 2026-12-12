// Where a session's runs happen: a checkout of its workspace on branch `agent/<slug>`, or a
// scratch folder when the session has no workspace (WS-6). Created on the session's first run
// and kept until the owner discards it; a new thread segment may carry it over.
import { randomUUID } from "node:crypto";

import { exists } from "@polvo/base/node";
import type { Logger, PinnedCheckout, SpaceRef } from "@polvo/kernel";
import { getThread, getWorkspace, updateSession, upsertSessionWorkspace } from "@polvo/db";
import type { Agent, Session, SessionWorkspace, Workspace } from "@polvo/db";
import { isBranchName, isWorkspaceError, makeSlug } from "@polvo/workspaces";
import type { CheckoutRef, GitAuth, Workspaces } from "@polvo/workspaces";

import type { SpaceRuntime, Spaces } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import type { SecretRedactor } from "../redact/index.js";
import { prepareCause } from "./errors.js";
import { effectiveBase, selectedFolders } from "./folders-of.js";
import type { CredentialStore } from "../secrets/index.js";

export interface Workdir {
  /** The child's cwd. */
  path: string;
  /** Null in a scratch session. */
  checkout: CheckoutRef | null;
  workspace: Workspace | null;
  session: Session;
  /**
   * The agent's memory folder (real path, outside `path`), linked in at `.polvo/memory/<agent>`.
   * Null for an untrusted run: nothing is carried in (design §6.1.3).
   */
  memoryDir: string | null;
  /**
   * The space's shared knowledge folder (real path, `<memory root>/_shared`, agent memory design
   * 3.1), linked in at `.polvo/memory/_shared`. Null exactly when `memoryDir` is.
   */
  knowledgeDir: string | null;
  /** True when this call created the folder. */
  created: boolean;
  /**
   * The agent's extra folders this run may also use: one checkout each, beside `path`. Empty for a
   * helper's session and an untrusted run.
   */
  extras: ExtraWorkdir[];
  /** Extra folders that could not be prepared, as one sentence each for the run's notice. */
  skipped: string[];
}

/** A session's checkout of one of its agent's extra folders. */
export interface ExtraWorkdir {
  workspace: Workspace;
  path: string;
  branch: string;
  checkout: CheckoutRef;
}

/** Where a session's checkout of an extra folder lives: a sibling of its default checkout. */
export const extraCheckoutName = (sessionId: string, workspaceId: string): string =>
  `${sessionId}--${workspaceId}`;

/** A `session_workspaces` row as `@polvo/workspaces` wants it. Null once discarded. */
export function extraCheckoutRefOf(
  spaces: Spaces,
  rt: SpaceRuntime,
  row: Pick<SessionWorkspace, "workspaceId" | "checkoutPath" | "branch" | "baseSha">,
): CheckoutRef | null {
  if (!row.checkoutPath) return null;
  return {
    mirrorPath: spaces.paths(rt).mirror(row.workspaceId),
    checkoutPath: row.checkoutPath,
    branch: row.branch,
    baseSha: row.baseSha,
    runAs: rt.runAs,
  };
}

export interface WorkdirDeps {
  spaces: Spaces;
  workspaces: Workspaces;
  credentials: CredentialStore;
  redactor: SecretRedactor;
  log: Logger;
}

/** The session's checkout as `@polvo/workspaces` wants it. Null for scratch or before the first run. */
export function checkoutRefOf(
  spaces: Spaces,
  rt: SpaceRuntime,
  session: Pick<Session, "workspaceId" | "checkoutPath" | "branch" | "baseSha">,
): CheckoutRef | null {
  if (!session.workspaceId || !session.checkoutPath || !session.branch || !session.baseSha)
    return null;
  return {
    mirrorPath: spaces.paths(rt).mirror(session.workspaceId),
    checkoutPath: session.checkoutPath,
    branch: session.branch,
    baseSha: session.baseSha,
    runAs: rt.runAs,
  };
}

/** The memory a session's folders link in: the agent's own folder and the space's shared one. */
interface MemoryOf {
  agentSlug: string;
  dir: string;
  knowledgeDir: string;
}

export function createWorkdirs(deps: WorkdirDeps) {
  const { spaces, workspaces } = deps;

  async function memoryOf(rt: SpaceRuntime, agent: Pick<Agent, "slug">) {
    const { dir, knowledgeDir } = await workspaces.ensureMemory({
      root: spaces.paths(rt).memoryRoot,
      agentSlug: agent.slug,
      gid: rt.gid,
      runAs: rt.runAs,
    });
    return { agentSlug: agent.slug, dir, knowledgeDir };
  }

  /**
   * The session's folders, created if this is their first run: the default one (the cwd), then one
   * checkout per extra folder of its agent. A broken default fails; a broken extra is skipped.
   * Without `extras`: the default folder only, for callers that need just the cwd. `extras: false`:
   * the default folder only, for a harness that cannot be given more; each extra folder of the
   * segment is named in `skipped`, so the run's notice says it is not in this run. `from` (orchestration's `spawn`, a stacked
   * child): a new copy starts at the tip of that `agent/` branch instead of the base branch.
   *
   * A child chat (orchestration) works in one folder: it gets no extra folders, and when its copy
   * is gone it is refused instead of given a fresh copy from the base branch, which would drop its
   * branch and its stacking without a word.
   */
  async function ensure(
    space: SpaceRef,
    rt: SpaceRuntime,
    session: Session,
    agent: Agent,
    o: { extras?: boolean; from?: { branch: string } } = {},
  ): Promise<Workdir> {
    const memory = await memoryOf(rt, agent);
    const child = await isChildChat(space, session);
    const main = await ensureDefault(space, rt, session, agent, {
      memory,
      child,
      ...(o.from ? { from: o.from } : {}),
    });
    if (child || o.extras === undefined) return { ...main, extras: [], skipped: [] };
    if (!o.extras) return { ...main, extras: [], skipped: await notMounted(space, main.session, agent) };
    const { extras, skipped } = await ensureExtras(space, rt, main.session, agent, memory);
    return { ...main, extras, skipped };
  }

  /**
   * `extras: false` is a run whose harness cannot be given more than one folder: the extra
   * folders stay selected but are not mounted, and the run's notice says so, one sentence each
   * (workspace-composer plan 3.2).
   */
  async function notMounted(space: SpaceRef, session: Session, agent: Agent): Promise<string[]> {
    if (session.parentSessionId) return [];
    const folders = (await selectedFolders(space, session, agent)).filter((f) => !f.primary);
    return folders.map(
      (f) =>
        `The folder "${f.workspace.name}" is not available to this program, so it is not in this run.`,
    );
  }

  /** True when the session is a segment of a child chat (a chat with a lead). */
  async function isChildChat(space: SpaceRef, session: Session): Promise<boolean> {
    const threadId = session.threadId;
    if (!threadId) return false;
    const thread = await getThread(space, threadId);
    return Boolean(thread?.parentThreadId);
  }

  /**
   * Refreshes a mirror's base branch; a failed fetch is not fatal (the last known base is used).
   * Returns the failure, redacted, so a folder that then cannot be prepared can say why; null when
   * it fetched.
   */
  async function refreshBase(
    space: SpaceRef,
    rt: SpaceRuntime,
    workspace: Workspace,
  ): Promise<string | null> {
    const mirrorPath = spaces.paths(rt).mirror(workspace.id);
    try {
      if (workspace.cloneCredentialId)
        await deps.credentials.withGitAuth(space, workspace.cloneCredentialId, (auth) =>
          workspaces.updateBase({ mirrorPath, auth }),
        );
      else await workspaces.updateBase({ mirrorPath });
      return null;
    } catch (err) {
      deps.log.warn({ workspaceId: workspace.id, err }, "could not refresh the workspace's base");
      return deps.redactor.redactError(err);
    }
  }

  /**
   * One checkout per folder the agent has now that is not the session's own, beside it, in the space's own
   * checkouts root. A helper's session gets none: it works in its caller's folder.
   */
  async function ensureExtras(
    space: SpaceRef,
    rt: SpaceRuntime,
    session: Session,
    agent: Agent,
    memory: MemoryOf,
  ): Promise<{ extras: ExtraWorkdir[]; skipped: string[] }> {
    const extras: ExtraWorkdir[] = [];
    const skipped: string[] = [];
    if (session.parentSessionId) return { extras, skipped };
    const folders = (await selectedFolders(space, session, agent)).filter((f) => !f.primary);
    if (folders.length === 0) return { extras, skipped };
    const paths = spaces.paths(rt);
    for (const { workspace, checkout: row, baseBranch, override } of folders) {
      if (row?.checkoutPath && (await exists(row.checkoutPath, { follow: true }))) {
        await workspaces
          .linkMemory({
            path: row.checkoutPath,
            agentSlug: memory.agentSlug,
            memoryDir: memory.dir,
            knowledgeDir: memory.knowledgeDir,
            runAs: rt.runAs,
          })
          .catch((err: unknown) => deps.log.warn({ err }, "could not link agent memory"));
        const ref = extraCheckoutRefOf(spaces, rt, {
          workspaceId: workspace.id,
          checkoutPath: row.checkoutPath,
          branch: row.branch,
          baseSha: row.baseSha,
        })!;
        extras.push({ workspace, path: row.checkoutPath, branch: row.branch, checkout: ref });
        continue;
      }
      if (workspace.status !== "ready" || !baseBranch) {
        skipped.push(
          workspace.status === "cloning"
            ? `The folder "${workspace.name}" is still being cloned, so it is not available in this run.`
            : `The folder "${workspace.name}" is not ready, so it is not available in this run.`,
        );
        continue;
      }
      const fetchError = await refreshBase(space, rt, workspace);
      const make = (slug: string) =>
        workspaces.createCheckout({
          mirrorPath: paths.mirror(workspace.id),
          checkoutPath: paths.checkout(extraCheckoutName(session.id, workspace.id)),
          baseBranch,
          slug,
          runAs: rt.runAs,
          gid: rt.gid,
          memory,
        });
      // The default folder's branch name when it is free there, else a fresh one.
      let slug = session.slug ?? makeSlug(session.title || agent.name);
      let made: { branch: string; baseSha: string; checkoutPath: string };
      try {
        try {
          made = await make(slug);
        } catch (err) {
          if (!isWorkspaceError(err, "conflict")) throw err;
          slug = makeSlug(session.title || agent.name);
          made = await make(slug);
        }
      } catch (err) {
        deps.log.warn({ workspaceId: workspace.id, err }, "could not prepare an extra folder");
        const cause = prepareCause(err, baseBranch, fetchError);
        skipped.push(
          cause
            ? `The folder "${workspace.name}" could not be prepared: ${cause}. It is not available in this run.`
            : `The folder "${workspace.name}" could not be prepared, so it is not available in this run.`,
        );
        continue;
      }
      await upsertSessionWorkspace(space, {
        sessionId: session.id,
        workspaceId: workspace.id,
        slug,
        branch: made.branch,
        baseSha: made.baseSha,
        checkoutPath: made.checkoutPath,
        baseBranch: override,
      });
      extras.push({
        workspace,
        path: made.checkoutPath,
        branch: made.branch,
        checkout: {
          mirrorPath: paths.mirror(workspace.id),
          checkoutPath: made.checkoutPath,
          branch: made.branch,
          baseSha: made.baseSha,
          runAs: rt.runAs,
        },
      });
    }
    return { extras, skipped };
  }

  /** The default folder's refusal: its cause when one is known (#227), else git's own words. */
  function notPrepared(
    workspace: Workspace,
    err: Error,
    baseBranch: string,
    fetchError: string | null,
  ): EngineError {
    const cause = prepareCause(err, baseBranch, fetchError);
    return new EngineError(
      "workspace_unavailable",
      `Could not prepare a folder in "${workspace.name}": ${cause ? `${cause}.` : deps.redactor.redact(err.message)}`,
    );
  }

  /** The session's default folder (the cwd), created if this is its first run. */
  async function ensureDefault(
    space: SpaceRef,
    rt: SpaceRuntime,
    session: Session,
    agent: Pick<Agent, "name">,
    o: {
      memory: MemoryOf;
      child?: boolean;
      from?: { branch: string };
    },
  ): Promise<Omit<Workdir, "extras" | "skipped">> {
    const { memory } = o;
    const paths = spaces.paths(rt);
    const workspace = session.workspaceId ? await getWorkspace(space, session.workspaceId) : null;

    if (session.checkoutPath && (await exists(session.checkoutPath, { follow: true }))) {
      // A carried checkout may belong to a thread whose agent memory link predates it; relinking is idempotent.
      await workspaces
        .linkMemory({
          path: session.checkoutPath,
          agentSlug: memory.agentSlug,
          memoryDir: memory.dir,
          knowledgeDir: memory.knowledgeDir,
          runAs: rt.runAs,
        })
        .catch((err: unknown) => deps.log.warn({ err }, "could not link agent memory"));
      return {
        path: session.checkoutPath,
        checkout: checkoutRefOf(spaces, rt, session),
        workspace,
        session,
        memoryDir: memory.dir,
        knowledgeDir: memory.knowledgeDir,
        created: false,
      };
    }

    // A child's copy that is gone: its work is on its branch, and a fresh copy from the base
    // branch would leave that branch behind (orchestration design 11.4, review m9).
    if (o.child && session.workspaceId && session.branch)
      throw new EngineError(
        "workspace_unavailable",
        `This child's copy is gone. Its work is on the branch ${session.branch}.`,
      );

    if (!session.workspaceId) {
      const { path } = await workspaces.createScratch({
        path: paths.scratch(session.id),
        gid: rt.gid,
        runAs: rt.runAs,
        memory,
      });
      const updated = await updateSession(space, session.id, {
        checkoutPath: path,
        changes: "none",
      });
      return {
        path,
        checkout: null,
        workspace: null,
        session: updated ?? session,
        memoryDir: memory.dir,
        knowledgeDir: memory.knowledgeDir,
        created: true,
      };
    }

    if (!workspace || workspace.archivedAt)
      throw new EngineError("workspace_unavailable", "This chat's workspace no longer exists.");
    if (workspace.status !== "ready")
      throw new EngineError(
        "workspace_unavailable",
        workspace.status === "cloning"
          ? `The workspace "${workspace.name}" is still being cloned.`
          : `The workspace "${workspace.name}" could not be cloned: ${workspace.statusDetail ?? "unknown error"}`,
      );
    // The owner's target branch for this chat, else the repository's (checked again: git argv).
    const baseBranch = effectiveBase(workspace, session.baseBranch);
    if (!baseBranch)
      throw new EngineError(
        "workspace_unavailable",
        `The workspace "${workspace.name}" has no base branch.`,
      );
    const mirrorPath = paths.mirror(workspace.id);

    // A fresh checkout starts from the newest base it can get. One cut from another chat's branch
    // starts at that branch's tip, which the base does not move.
    const fetchError = o.from ? null : await refreshBase(space, rt, workspace);

    let created: { branch: string; baseSha: string; checkoutPath: string };
    const slug = makeSlug(session.title || agent.name);
    try {
      created = await workspaces.createCheckout({
        mirrorPath,
        checkoutPath: paths.checkout(session.id),
        baseBranch,
        slug,
        runAs: rt.runAs,
        gid: rt.gid,
        memory,
        ...(o.from ? { from: o.from } : {}),
      });
    } catch (err) {
      if (isWorkspaceError(err)) throw notPrepared(workspace, err, baseBranch, fetchError);
      throw err;
    }
    const updated = await updateSession(space, session.id, {
      slug,
      branch: created.branch,
      baseSha: created.baseSha,
      tipSha: created.baseSha,
      checkoutPath: created.checkoutPath,
      changes: "none",
    });
    const next = updated ?? session;
    return {
      path: created.checkoutPath,
      checkout: checkoutRefOf(spaces, rt, next),
      workspace,
      session: next,
      memoryDir: memory.dir,
      knowledgeDir: memory.knowledgeDir,
      created: true,
    };
  }

  /**
   * A checkout of content nobody vetted, pinned to one commit (contract G3(b), design §6.2), in a
   * fresh folder of its own. No memory link. `stale` when the ref moved, as EngineError "conflict".
   */
  async function createPinned(
    space: SpaceRef,
    rt: SpaceRuntime,
    workspace: Workspace,
    pin: PinnedCheckout,
  ): Promise<PinnedWorkdir> {
    if (pin.mode === "edit" && !pin.branch)
      throw new EngineError("invalid", "An edit checkout needs its agent/* branch.");
    if (pin.merge && (pin.mode !== "edit" || !pin.baseRef || !isBranchName(pin.baseRef)))
      throw new EngineError(
        "invalid",
        "A merge needs an edit checkout and the pull request's base branch.",
      );
    const mirrorPath = spaces.paths(rt).mirror(workspace.id);
    // A base name git allows but our check refuses (rare) would fail the whole review: the diff is
    // made against the folder's base instead, and meta.json says so (review m5).
    const usable = !pin.baseRef || isBranchName(pin.baseRef);
    const baseNote = usable
      ? undefined
      : `The pull request's base branch name could not be used, so the diff is against the folder's base branch${workspace.baseBranch ? ` (${workspace.baseBranch})` : ""} instead. It may include changes that are not part of this pull request.`;
    const create = (auth?: GitAuth) =>
      workspaces.createPinnedCheckout({
        mirrorPath,
        checkoutPath: spaces.paths(rt).checkout(`pin-${randomUUID()}`),
        fetchRef: pin.fetchRef,
        sha: pin.sha,
        mode: pin.mode,
        ...(pin.mode === "edit" && pin.branch ? { branch: pin.branch } : {}),
        // A pull request's own base, not the folder's: they differ when the PR targets another
        // branch than the repository's default (the review of polvo-bot#1 saw "main" for "dev").
        baseBranch: (usable && pin.baseRef) || workspace.baseBranch,
        ...(baseNote ? { baseNote } : {}),
        ...(pin.stackedOn?.length ? { stackedOn: pin.stackedOn } : {}),
        // A base sync: the base merged in, only into the pull request's own, usable base.
        ...(pin.merge ? { merge: pin.merge } : {}),
        runAs: rt.runAs,
        gid: rt.gid,
        ...(auth ? { auth } : {}),
      });
    try {
      const made = workspace.cloneCredentialId
        ? await deps.credentials.withGitAuth(space, workspace.cloneCredentialId, create)
        : await create();
      return { ...made, mirrorPath, mode: pin.mode };
    } catch (err) {
      if (isWorkspaceError(err, "stale"))
        throw new EngineError("conflict", "stale", { reason: "stale" }, { cause: err });
      if (isWorkspaceError(err, "conflict"))
        throw new EngineError("conflict", deps.redactor.redact(err.message), undefined, {
          cause: err,
        });
      // A base sync whose merge is not the agent's to resolve (guarded conflicts, nothing to merge).
      if (pin.merge && isWorkspaceError(err, "refused"))
        throw new EngineError(
          "refused",
          deps.redactor.redact(err.message),
          { reason: "merge_refused" },
          { cause: err },
        );
      if (isWorkspaceError(err))
        throw new EngineError(
          "workspace_unavailable",
          `Could not prepare a pinned folder in "${workspace.name}": ${deps.redactor.redact(err.message)}`,
          undefined,
          { cause: err },
        );
      throw err;
    }
  }

  /** Remove a pinned checkout; `keepBranch` leaves an edit branch for publishing. */
  async function removePinned(rt: SpaceRuntime, p: PinnedWorkdir, keepBranch: boolean) {
    await workspaces.removePinnedCheckout({
      mirrorPath: p.mirrorPath,
      checkoutPath: p.checkoutPath,
      pinRef: p.pinRef,
      branch: keepBranch ? null : p.branch,
      runAs: rt.runAs,
    });
  }

  return { ensure, memoryOf, createPinned, removePinned };
}

export interface PinnedWorkdir {
  checkoutPath: string;
  mirrorPath: string;
  /** Null for a read checkout (detached at the sha). */
  branch: string | null;
  baseSha: string;
  pinRef: string;
  /** Paths stripped from the folder (folders once), for the agent's notice. */
  stripped: string[];
  mode: "read" | "edit";
}

export type Workdirs = ReturnType<typeof createWorkdirs>;
