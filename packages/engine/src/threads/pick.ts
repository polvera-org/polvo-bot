// Threads: the composer's pick (workspace-composer plan S4). What the chat thinks with and the
// folders it works in, each with its target branch, applied in one go: the PATCH of a thread and
// a message with a pick both come here. Folders first, then harness and model, so a pick that
// needs a new segment opens one, not two.
//
//   nothing differs                 -> nothing happens, even while a run is going (I6)
//   a run is going                  -> busy, nothing changes (I5)
//   another start folder, used      -> a new segment in it, seeded with the hand-over note
//   another target, nothing kept    -> the checkout is dropped and cut again from the new target
//   another target, work kept       -> asked first; discard drops it, commit keeps it on the old
//                                      segment's branch and opens a new segment (I2)
//   extras added or removed         -> the selection changes; a removed extra's checkout stays
//   another harness or model, used  -> a new segment with the note, the pick carried over
import type { SpaceRef } from "@polvo/kernel";
import {
  ensureCurrentSegment,
  getActiveRun,
  getAgent,
  getSession,
  getWorkspace,
  listSessionRuns,
  listSessionWorkspaces,
  replaceSessionFolders,
  updateSession,
} from "@polvo/db";
import type { Session, SessionWorkspace, Thread, Workspace } from "@polvo/db";
import type { CheckoutRef } from "@polvo/workspaces";

import type { SpaceRuntime } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import { effectiveBase, selectedFolders } from "../sessions/folders-of.js";
import { checkoutRefOf, extraCheckoutRefOf } from "../sessions/workdir.js";
import type { ThreadsCtx } from "./ctx.js";
import { key, refOf, threadOf } from "./ctx.js";
import { handOverNote, segmentNote } from "./handover.js";
import { nextSegment } from "./segments.js";
import type { CommandResult, FolderPick, ThreadPick, WorkDecision } from "./types.js";

type PickOptions = { decision?: WorkDecision; commitMessage?: string; by: { userId: string } };

const BUSY: CommandResult = { ok: false, reason: "busy", runId: null };

/**
 * A harness and model the space offers. Throws `harness_unavailable` otherwise. Shared with
 * `setModel`, which checks the same way.
 */
export async function checkModel(
  c: ThreadsCtx,
  space: SpaceRef,
  pick: { harness: string; model: string | null },
): Promise<void> {
  const harness = c.deps.registry(space.id).harness(pick.harness);
  if (!harness)
    throw new EngineError(
      "harness_unavailable",
      `The harness "${pick.harness}" is not enabled in this space.`,
    );
  if (pick.model === null) return;
  const models = await harness.models().catch((err: unknown) => {
    c.log.warn(
      { err, harness: pick.harness },
      "could not list a harness's models: the pick is refused",
    );
    return [];
  });
  if (!models.some((m) => m.id === pick.model))
    throw new EngineError(
      "harness_unavailable",
      `The harness "${pick.harness}" does not offer the model "${pick.model}".`,
    );
}

/** The harness and model the pick names, or null when it names neither. */
async function modelOf(
  space: SpaceRef,
  threadId: string,
  pick: ThreadPick,
): Promise<{ harness: string; model: string | null } | null> {
  if (pick.harness === undefined && pick.model === undefined) return null;
  // A harness alone is Auto: its model is cleared, not kept from another harness.
  if (pick.harness !== undefined) return { harness: pick.harness, model: pick.model ?? null };
  const current = await ensureCurrentSegment(space, threadId);
  if (!current.harness) throw new EngineError("invalid", "Pick a program first, then a model.");
  return { harness: current.harness, model: pick.model ?? null };
}

/**
 * The picked folders, each checked: it exists and is not archived, and a target branch is a git
 * folder's, never an agent's, and a plain ref name (I3, `effectiveBase` checks the name).
 */
async function foldersOf(c: ThreadsCtx, space: SpaceRef, folders: FolderPick[]): Promise<Workspace[]> {
  const out: Workspace[] = [];
  for (const f of folders) {
    const workspace = await getWorkspace(space, f.workspaceId);
    if (!workspace || workspace.archivedAt)
      throw new EngineError("workspace_unavailable", "That folder does not exist.");
    if (f.baseBranch !== null && !workspace.baseBranch && workspace.status === "ready")
      throw new EngineError(
        "invalid",
        `The folder "${workspace.name}" is not a git repository: it has no branches.`,
      );
    if (f.baseBranch !== null) effectiveBase({ baseBranch: null }, f.baseBranch);
    if (f.baseBranch !== null && workspace.baseBranch && workspace.status === "ready")
      await mustHaveBranch(c, space, workspace, f.baseBranch);
    out.push(workspace);
  }
  return out;
}

/**
 * A target must be one of the folder's own branches, by its exact name: a cut from anything else
 * ("HEAD", "origin/main", a typo) would fail on every run. Fetched once before refusing, so a
 * branch made since the last fetch is found.
 */
async function mustHaveBranch(c: ThreadsCtx, space: SpaceRef, workspace: Workspace, branch: string) {
  const has = async (refresh: boolean) =>
    (
      await c.actions.workspaceBranches(space, workspace.id, { q: branch, limit: 1000, refresh })
    ).items.some((b) => b.name === branch);
  if ((await has(false)) || (await has(true))) return;
  throw new EngineError("invalid", `The folder "${workspace.name}" has no branch "${branch}".`, {
    reason: "branch_not_found",
  });
}

/**
 * The answer "this folder has unsaved work", from a checkout's status. `kept`: commits made in
 * the app count too (a recut would lose them); a carried checkout keeps them, so they do not.
 */
async function unsavedOf(
  c: ThreadsCtx,
  ref: CheckoutRef,
  options: WorkDecision[],
  kept = true,
): Promise<CommandResult | null> {
  const st = await c.workspaces.status(ref);
  if (st.clean && (!kept || st.appCommits === 0)) return null;
  return {
    ok: false,
    reason: "unsaved_work",
    files: st.stat.files.length,
    additions: st.stat.ins,
    deletions: st.stat.del,
    appCommits: st.appCommits,
    options,
  };
}

export async function applyPick(
  c: ThreadsCtx,
  space: SpaceRef,
  threadId: string,
  pick: ThreadPick,
  o: PickOptions,
): Promise<CommandResult> {
  if (c.state.compacting.has(threadId)) return BUSY;
  await threadOf(space, threadId);
  // Everything that can refuse without the lock is checked first, before anything changes (I4).
  const model = await modelOf(space, threadId, pick);
  if (model) await checkModel(c, space, model);
  const workspaces = pick.folders ? await foldersOf(c, space, pick.folders) : null;
  // Outside the lock, as for a harness switch: asking the old agent can take a while. Only when
  // the pick may open a segment; made again under the lock when it is stale.
  const before = await ensureCurrentSegment(space, threadId);
  const mayOpen =
    (model !== null && (model.harness !== before.harness || model.model !== before.model)) ||
    (pick.folders !== undefined && (pick.folders[0]?.workspaceId ?? null) !== before.workspaceId) ||
    o.decision === "commit";
  const early = mayOpen ? await segmentNote(c, space, threadId) : null;

  return c.locks.run(key(space, threadId), async () => {
    const thread = await threadOf(space, threadId);
    if (c.state.compacting.has(threadId)) return BUSY;
    let current = await ensureCurrentSegment(space, threadId);
    const plan = await planOf(space, { thread, current, pick, model, workspaces });
    if (!plan.changes) return { ok: true, ref: refOf(threadId, current), carried: !!current.checkoutPath };
    const active = await getActiveRun(space, current.id);
    if (active !== null || c.runs.isActive(current.id))
      return { ok: false, reason: "busy", runId: active?.id ?? null };
    if (plan.foldersChange && thread.parentThreadId)
      throw new EngineError("child_chat", "A child chat keeps the folder it was started in.");
    const ran = (await listSessionRuns(space, current.id)).length;
    const used = ran > 0 || !!current.checkoutPath;
    const rt = await c.spaces.resolve(space);
    const mainRef = checkoutRefOf(c.spaces, rt, current);

    // Questions first: nothing changes until every one is answered (I4).
    const ask = await questionOf(c, { rt, plan, decision: o.decision, mainRef, ran });
    if (ask) return ask;

    const fresh = early && early.sessionId === current.id && early.runs === ran;
    // Nothing said in this segment yet: the note it began with (if any) is still the one to hand on.
    const noteNow = async () =>
      ran === 0 ? current.summary : fresh ? early.note : await handOverNote(c, space, current.id, {});
    const pin = model
      ? { ...model, pickedBy: "owner" as const, pickReason: "Picked by hand." }
      : undefined;
    let pinned = false;
    const opened = async (r: CommandResult): Promise<CommandResult | null> => {
      if (!r.ok) {
        if (r.reason === "unsaved_work" && early?.note && fresh)
          c.state.handOverNotes.set(current.id, { runs: ran, note: early.note });
        return r;
      }
      c.state.handOverNotes.delete(current.id);
      current = (await getSession(space, r.ref.sessionId)) ?? current;
      pinned = plan.modelChange;
      return null;
    };
    const segmentWith = (p: Parameters<typeof nextSegment>[3]) =>
      nextSegment(c, space, { ...thread, currentSessionId: current.id }, {
        ...p,
        by: o.by,
        ...(o.decision ? { decision: o.decision } : {}),
        ...(o.commitMessage !== undefined ? { commitMessage: o.commitMessage } : {}),
        ...(plan.modelChange && pin ? { pin } : keepPin()),
      });
    // A segment the folders open keeps what the chat thinks with, as a compaction does.
    const keepPin = () =>
      current.harness
        ? {
            pin: {
              harness: current.harness,
              model: current.model,
              pickedBy: current.pickedBy,
              pickReason: current.pickReason,
            },
          }
        : {};

    // 1. The start folder and its target.
    if (plan.primaryChange) {
      if (!used) {
        current =
          (await updateSession(space, current.id, {
            workspaceId: plan.primary,
            baseBranch: plan.primaryBase,
          })) ?? current;
      } else {
        const summary = await noteNow();
        const stop = await opened(
          await segmentWith({
            reason: "workspace_changed",
            workspaceId: plan.primary,
            ...(summary ? { summary } : {}),
          }),
        );
        if (stop) return stop;
        current = (await updateSession(space, current.id, { baseBranch: plan.primaryBase })) ?? current;
      }
    } else if (plan.baseChange) {
      const dirty = mainRef ? await unsavedOf(c, mainRef, ["commit", "discard"]) : null;
      if (dirty && o.decision === "commit") {
        // The work stays on this segment's branch; the new target gets a segment of its own.
        const summary = await noteNow();
        const stop = await opened(
          await segmentWith({ reason: "new", fresh: true, ...(summary ? { summary } : {}) }),
        );
        if (stop) return stop;
      } else if (dirty && o.decision !== "discard") {
        // Kept work is only ever dropped on the owner's discard (I2); `questionOf` asks first.
        return dirty;
      } else if (mainRef) {
        await c.actions.discardRef(space, current, mainRef, { confirm: dirty !== null, by: o.by });
      }
      current = (await updateSession(space, current.id, { baseBranch: plan.primaryBase })) ?? current;
    }

    // 2. The extra folders: the selection, and a checkout cut from an old target is dropped.
    if (plan.extrasChange) {
      const rows = await listSessionWorkspaces(space, current.id);
      for (const was of plan.recutExtras) {
        const row = rows.find((r) => r.workspaceId === was.workspaceId);
        const ref = row ? extraCheckoutRefOf(c.spaces, rt, row) : null;
        if (row && ref)
          await c.actions.discardRef(space, current, ref, { confirm: true, by: o.by }, row);
      }
      await replaceSessionFolders(space, current.id, plan.extras);
      current = (await getSession(space, current.id)) ?? current;
    }

    // 3. Harness and model, unless a segment opened above already took them.
    if (plan.modelChange && pin && !pinned) {
      const runs = (await listSessionRuns(space, current.id)).length;
      if (runs === 0) {
        current = (await updateSession(space, current.id, pin)) ?? current;
      } else if (current.harness !== pin.harness || current.model !== pin.model) {
        const summary = await noteNow();
        const stop = await opened(await segmentWith({ reason: "new", ...(summary ? { summary } : {}) }));
        if (stop) return stop;
      }
    }
    c.presence.changed(space, threadId);
    return { ok: true, ref: refOf(threadId, current), carried: !!current.checkoutPath };
  });
}

/** The question the pick must ask before it changes anything, or null when there is none. */
async function questionOf(
  c: ThreadsCtx,
  at: {
    rt: SpaceRuntime;
    plan: Plan;
    decision: WorkDecision | undefined;
    mainRef: CheckoutRef | null;
    ran: number;
  },
): Promise<CommandResult | null> {
  const { rt, plan, decision, mainRef, ran } = at;
  // An extra folder's kept work is only ever discarded by a new target: committing it would need
  // a segment of its own for that folder alone.
  if (decision !== "discard")
    for (const row of plan.recutExtras) {
      const ref = extraCheckoutRefOf(c.spaces, rt, row);
      const ask = ref ? await unsavedOf(c, ref, ["discard"]) : null;
      if (!ask) continue;
      // Asking again with only "discard" would throw away the start folder's work too.
      if (decision === "commit") {
        const name = (await getWorkspace(rt.space, row.workspaceId))?.name;
        throw new EngineError(
          "invalid",
          `The folder "${name ?? "an extra folder"}" has unsaved work a new target would throw away. Commit or discard it there first, then change its target.`,
          { reason: "extra_unsaved_work" },
        );
      }
      return ask;
    }
  if (!mainRef) return null;
  // A new target recuts the checkout: only commit keeps the work and only discard drops it. Any
  // other answer (carry, or one meant for another question) is asked again (I2).
  if (plan.baseChange)
    return decision === "commit" || decision === "discard"
      ? null
      : unsavedOf(c, mainRef, ["commit", "discard"]);
  if (decision) return null;
  // A harness switch carries the checkout to the next segment: only unsaved files are asked about.
  if (plan.modelChange && ran > 0 && !plan.primaryChange)
    return unsavedOf(c, mainRef, ["commit", "discard"], false);
  return null;
}

interface Plan {
  changes: boolean;
  foldersChange: boolean;
  primaryChange: boolean;
  baseChange: boolean;
  extrasChange: boolean;
  modelChange: boolean;
  primary: string | null;
  primaryBase: string | null;
  extras: FolderPick[];
  /** Extra checkouts cut from another target than the one now picked. */
  recutExtras: SessionWorkspace[];
}

/** What the pick changes against the segment as it is. */
async function planOf(
  space: SpaceRef,
  at: {
    thread: Thread;
    current: Session;
    pick: ThreadPick;
    model: { harness: string; model: string | null } | null;
    workspaces: Workspace[] | null;
  },
): Promise<Plan> {
  const { thread, current, pick, model, workspaces } = at;
  const modelChange =
    model !== null && (model.harness !== current.harness || model.model !== current.model);
  const none: Plan = {
    changes: modelChange,
    foldersChange: false,
    primaryChange: false,
    baseChange: false,
    extrasChange: false,
    modelChange,
    primary: current.workspaceId,
    primaryBase: current.baseBranch,
    extras: [],
    recutExtras: [],
  };
  if (!pick.folders || !workspaces) return none;
  const agent = thread.agentId ? await getAgent(space, thread.agentId) : null;
  const view = agent ? await selectedFolders(space, current, agent) : [];
  const head = pick.folders[0] ?? null;
  const primary = head?.workspaceId ?? null;
  const ws = (id: string) => workspaces.find((w) => w.id === id)!;
  // A target equal to the folder's own base is stored as none: the same pick, said two ways.
  const norm = (f: FolderPick): string | null =>
    f.baseBranch !== null && f.baseBranch === ws(f.workspaceId).baseBranch ? null : f.baseBranch;
  const primaryBase = head ? norm(head) : null;
  const primaryChange = primary !== current.workspaceId;
  const baseChange =
    !primaryChange &&
    head !== null &&
    effectiveBase(ws(head.workspaceId), primaryBase) !==
      effectiveBase(ws(head.workspaceId), current.baseBranch);
  const extras = pick.folders.slice(1).map((f) => ({ workspaceId: f.workspaceId, baseBranch: norm(f) }));
  const had = view.filter((f) => !f.primary);
  const extrasChange =
    !current.foldersPickedAt && primaryChange
      ? true
      : extras.length !== had.length ||
        extras.some(
          (f, i) =>
            had[i]!.workspace.id !== f.workspaceId ||
            had[i]!.baseBranch !== effectiveBase(ws(f.workspaceId), f.baseBranch),
        );
  // A folder that is not ready yet may stay in a pick, not join it.
  const known = new Set(view.map((f) => f.workspace.id));
  for (const w of workspaces)
    if (w.status !== "ready" && !known.has(w.id))
      throw new EngineError("workspace_unavailable", `The folder "${w.name}" is not ready yet.`, {
        reason: "not_ready",
      });
  const rows = extrasChange ? await listSessionWorkspaces(space, current.id) : [];
  const recutExtras = rows.filter((r) => {
    if (!r.checkoutPath) return false;
    const f = extras.find((e) => e.workspaceId === r.workspaceId);
    if (!f) return false;
    const w = ws(f.workspaceId);
    return effectiveBase(w, r.baseBranch) !== effectiveBase(w, f.baseBranch);
  });
  return {
    changes: modelChange || primaryChange || baseChange || extrasChange,
    foldersChange: primaryChange || baseChange || extrasChange,
    primaryChange,
    baseChange,
    extrasChange,
    modelChange,
    primary,
    primaryBase,
    extras,
    recutExtras,
  };
}
