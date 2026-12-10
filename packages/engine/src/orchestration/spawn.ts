// What `spawn` does (design 11.4): a child chat with its own copy, cut from the lead's tip
// (stacked, after the lead's unsaved work is committed under the lead's run lease) or from the
// base branch (independent), and its task sent. The call does not wait for the child's run.
import { clip, errorMessage } from "@polvo/base";
import type { SpaceRef } from "@polvo/kernel";
import {
  countLiveChildren,
  createChild,
  ensureCurrentSegment,
  getSession,
  getSpaceSettings,
  getWorkspace,
  hasDelegationEdge,
  listAgentCredentialIds,
  listAgentWorkspaceIds,
  listAgents,
  listChildren,
  listDelegates,
  listWorkspaces,
  setChildState,
  updateSession,
} from "@polvo/db";
import type { Agent, Child, ChildKind, Workspace } from "@polvo/db";

import { billingQuery, describeRefusal } from "../budget/index.js";
import { isEngineError } from "../core/errors.js";
import { firstLine } from "../core/util.js";
import { helperKeeps, intersectGrants, ownGrants } from "../delegation/grants.js";
import type { HostToolContext, HostToolResult } from "../extension/index.js";
import { readPrBranch } from "../computer/index.js";
import { checkoutRefOf } from "../sessions/workdir.js";
import type { Workdir } from "../sessions/workdir.js";
import { taskMessage } from "./prompts.js";
import { refuse, sentences } from "./refusals.js";
import { chatTitle, leadOf } from "./service.js";
import type { Ctx, Lead } from "./service.js";
import type { SpawnInput } from "./tools.js";

/** The longest task text kept on the lead's `child.started` event. */
export const MAX_TASK_SHOWN = 2000;
/** A title made from the task is its first line, cut to this. */
export const TITLE_FROM_TASK = 60;

export interface SpawnOutput {
  child: string;
  chat: string;
  agent: string;
  title: string;
  kind: ChildKind;
  branch: string | null;
  state: "queued";
}

/** By id, then slug, then name (any case). A name that fits several is narrowed to `allowed`. */
export function pickAgent(agents: Agent[], allowed: Agent[], asked: string): Agent | null {
  const wanted = asked.trim().toLowerCase();
  const exact = agents.find((a) => a.id === wanted) ?? agents.find((a) => a.slug === wanted);
  if (exact) return exact;
  const named = agents.filter((a) => a.name.trim().toLowerCase() === wanted);
  if (named.length === 1) return named[0]!;
  const ours = named.filter((a) => allowed.some((b) => b.id === a.id));
  return ours.length === 1 ? ours[0]! : null;
}

export async function spawnCall(
  ctx: Ctx,
  input: SpawnInput,
  hctx: HostToolContext,
): Promise<HostToolResult> {
  const lead = await leadOf(hctx.scope);
  if (!lead) return refuse("not_lead", sentences.notLead);
  return ctx.leadLocks.run(lead.thread.id, () => spawnLocked(ctx, lead, input, hctx));
}

async function spawnLocked(
  ctx: Ctx,
  lead: Lead,
  input: SpawnInput,
  hctx: HostToolContext,
): Promise<HostToolResult> {
  const { engine, deps, workspaces } = ctx;
  const { scope } = hctx;
  const space: SpaceRef = scope.space;
  const rt = scope.rt;
  const leadThreadId = lead.thread.id;
  const redact = (err: unknown) => deps.redactor.redact(errorMessage(err));

  const facts = {
    agents: await listAgents(space),
    team: await listDelegates(space, lead.agent.id),
    settings: await getSpaceSettings(space),
    leadSession: await ensureCurrentSegment(space, leadThreadId),
    live: await countLiveChildren(space, leadThreadId),
  };
  const allowed = [lead.agent, ...facts.team.filter((a) => a.id !== lead.agent.id)];
  const names = allowed.map((a) => a.name);

  // 2. The target: the caller itself, or an agent on its team.
  const target = pickAgent(facts.agents, allowed, input.agent);
  if (!target) return refuse("unknown_agent", sentences.unknownAgent(input.agent, names));
  if (target.id !== lead.agent.id && !(await hasDelegationEdge(space, lead.agent.id, target.id)))
    return refuse("not_on_team", sentences.notOnTeam(target.name, names));
  if (target.pausedAt) return refuse("agent_paused", sentences.paused(target.name));

  // 3. The limit of live children.
  const max = facts.settings.maxChildren;
  if (max <= 0) return refuse("limit", sentences.spawningOff);
  if (facts.live >= max) return refuse("limit", sentences.limit(facts.live));

  // 4. The folder and the kind. No folder (`folder: "none"`, or a lead in Scratch that names
  // none): a scratch child, with no copy, no branch and no merge. Its report is the result.
  const { leadSession } = facts;
  const leadFolder = leadSession.workspaceId ?? null;
  const scratch = isNone(input.folder) || (!input.folder && !leadFolder);
  if (scratch && input.pr !== undefined) return refuse("needs_repository", sentences.prNeedsFolder);
  if (scratch && input.base) return refuse("needs_repository", sentences.scratchBase);
  let folder: Workspace | null = null;
  if (scratch) {
    // Nothing to look up: the child gets a scratch folder of its own when its run starts.
  } else if (input.folder) {
    const asked = input.folder.trim().toLowerCase();
    const extra = await listAgentWorkspaceIds(space, lead.agent.id);
    const ids = new Set([
      ...(leadFolder ? [leadFolder] : []),
      ...(lead.agent.defaultWorkspaceId ? [lead.agent.defaultWorkspaceId] : []),
      ...extra,
    ]);
    const usable = (await listWorkspaces(space)).filter((w) => ids.has(w.id));
    folder =
      usable.find((w) => w.id === asked) ??
      usable.find((w) => w.name.trim().toLowerCase() === asked) ??
      null;
    if (!folder)
      return refuse(
        "unknown_folder",
        sentences.unknownFolder(
          input.folder,
          usable.map((w) => w.name),
        ),
      );
  } else {
    folder = await getWorkspace(space, leadFolder!);
    if (!folder || folder.archivedAt)
      return refuse("unknown_folder", sentences.unknownFolder("your folder", []));
  }
  if (folder && folder.status !== "ready")
    return refuse("folder_not_ready", sentences.folderNotReady(folder.name));
  if (folder && input.base === "lead" && folder.id !== leadFolder)
    return refuse("stacked_unavailable", sentences.stackedUnavailable);
  const kind: ChildKind = !folder
    ? "scratch"
    : input.base === "branch" || folder.id !== leadFolder
      ? "independent"
      : "stacked";
  // The pull request the child fixes (#530): open, in this folder's repository, a polvo/* branch.
  // Read again at each of the child's runs; checked here so the lead hears of a bad number now.
  if (input.pr !== undefined && kind === "stacked")
    return refuse("pr_needs_independent", sentences.prNeedsIndependent);
  if (folder && input.pr !== undefined) {
    const read = await readPrBranch(deps, space, folder, input.pr);
    if (!read.target.ok) return refuse("pr_not_open", sentences.prNotOpen(read.target.message));
  }

  // 5. The child's budget: a run of its own agent (design 2.6), on its own harness's billing when
  // the agent names one (a subscription child is not refused by a used-up week).
  const plan = await deps.budget.planRun(space, {
    agentId: target.id,
    ...billingQuery(deps.registry(space.id).harness(target.harness ?? "")),
  });
  if (!plan.ok)
    return refuse("budget", sentences.budget(target.name, describeRefusal(plan, space.timezone)));

  // 7. The title (before step 6: the lead's commit message names it).
  // The task redacted whole before any cut: a cut first can split a secret past matching.
  const task = deps.redactor.redact(input.task);
  const title = input.title?.trim() || firstLine(task, TITLE_FROM_TASK) || "Child";

  // 6. A stacked child starts from the lead's tip, with the lead's unsaved work in it.
  let from: { branch: string } | undefined;
  if (kind === "stacked") {
    const leadRef = checkoutRefOf(ctx.spaces, rt, leadSession);
    if (!leadRef) return refuse("needs_repository", sentences.noCopy);
    const pending = await workspaces.pendingMerge(leadRef).catch((err: unknown) => {
      ctx.log.warn({ err, leadThreadId }, "could not read the lead's pending merge: none assumed");
      return null;
    });
    if (pending)
      return refuse(
        "merge_in_progress",
        sentences.mergeInProgress(await whoseBranch(ctx, space, leadThreadId, pending.from)),
      );
    const lease = engine.runs.leaseOf(scope.runId);
    if (!lease) return refuse("unavailable", sentences.noLease);
    if (hctx.signal.aborted) return refuse("unavailable", sentences.runEnding);
    try {
      await ctx.actions.commitRef(space, rt, leadSession, leadRef, {
        message: `Before spawning: ${title}`,
        by: { userId: rt.owner.userId },
        lease,
      });
    } catch (err) {
      return refuse("commit_failed", sentences.commitFailed(redact(err)));
    }
    from = { branch: leadRef.branch };
  }

  // 8. What the child may use: what both it and its lead may use.
  const registry = deps.registry(space.id);
  const credentialIds = await listAgentCredentialIds(space, target.id);
  const grants = intersectGrants(
    scope.grants,
    ownGrants(target, credentialIds, registry),
    helperKeeps(registry),
  );

  // 9. The chat.
  let ref: { threadId: string; sessionId: string };
  try {
    ref = await engine.threads.create(space, target.id, {
      title,
      origin: "child",
      parentThreadId: leadThreadId,
      // Null, not left out: a chat left without one would start in its agent's default folder.
      workspaceId: folder?.id ?? null,
    });
  } catch (err) {
    if (isEngineError(err, "agent_unavailable"))
      return refuse("agent_paused", sentences.paused(target.name));
    return refuse("unavailable", sentences.unavailable(redact(err)));
  }

  // 10. The copy, now, so the answer can name its branch.
  let wd: Workdir;
  try {
    const session = await getSession(space, ref.sessionId);
    if (!session) throw new Error("the child chat has no segment");
    wd = await ctx.workdirs.ensure(space, rt, session, target, from ? { from } : {});
  } catch (err) {
    await engine.threads
      .archive(space, ref.threadId, { host: true })
      .catch((e: unknown) => ctx.log.error({ err: e }, "could not archive a child chat"));
    return refuse("unavailable", sentences.unavailable(redact(err)));
  }

  // 11. The row. From here on the child's runs are planned as a child's (`planRun`).
  const child = await createChild(space, {
    parentThreadId: leadThreadId,
    childThreadId: ref.threadId,
    kind,
    title,
    task: input.task,
    baseSha: wd.session.baseSha ?? null,
    grants,
    spawnedByRunId: scope.runId,
    ...(input.pr !== undefined ? { prNumber: input.pr } : {}),
  });

  // 12. The task. No `computer`: whether the child pushes its own pull request depends on each of
  // its own runs, not on this one, so its run's guide says it (#308).
  const branch = wd.session.branch ?? null;
  try {
    await engine.threads.send(space, ref.threadId, {
      text: taskMessage({
        leadAgent: lead.agent.name,
        leadChat: chatTitle(lead.thread, lead.agent.name),
        branch,
        kind,
        task: input.task,
        ...(input.context ? { context: input.context } : {}),
      }),
      origin: { kind: "delegation", parentRunId: scope.runId },
      idempotencyKey: `orch:task:${child.id}`,
    });
  } catch (err) {
    await abandon(ctx, space, child, wd);
    return refuse("unavailable", sentences.unavailable(redact(err)));
  }

  // 13. The lead's transcript shows it.
  scope.log.append({
    type: "child.started",
    childId: child.id,
    childThreadId: ref.threadId,
    agentId: target.id,
    title,
    kind,
    branch,
    task: clip(task, MAX_TASK_SHOWN),
  });
  const output: SpawnOutput = {
    child: child.id,
    chat: ref.threadId,
    agent: target.name,
    title,
    kind,
    branch,
    state: "queued",
  };
  return { ok: true, output, summary: `Started ${title} (${target.name}, ${kind})` };
}

/** A child whose task could not be sent: its copy goes (the branch stays), its chat is archived. */
async function abandon(ctx: Ctx, space: SpaceRef, child: Child, wd: Workdir): Promise<void> {
  const failed = (what: string) => (err: unknown) =>
    ctx.log.error({ childId: child.id, err }, what);
  if (wd.checkout)
    await ctx.workspaces
      .removeChild(wd.checkout, { keepBranch: true })
      .then(() => updateSession(space, wd.session.id, { checkoutPath: null }))
      .catch(failed("could not remove an abandoned child's copy"));
  await ctx.engine.threads
    .archive(space, child.childThreadId, { host: true })
    .catch(failed("could not archive an abandoned child's chat"));
  await setChildState(space, child.id, "failed", { patch: { closedAt: new Date() } }).catch(
    failed("could not close an abandoned child"),
  );
}

/** `folder: "none"` (any case): a child with no folder. */
const isNone = (folder: string | undefined): boolean => folder?.trim().toLowerCase() === "none";

/** The title of the lead's child on `branch`, or the branch itself. */
async function whoseBranch(
  ctx: Ctx,
  space: SpaceRef,
  leadThreadId: string,
  branch: string,
): Promise<string> {
  const found = await (async () => {
    for (const c of await listChildren(space, leadThreadId)) {
      const s = await ensureCurrentSegment(space, c.childThreadId);
      if (s.branch === branch) return c.title;
    }
    return null;
  })().catch((err: unknown) => {
    ctx.log.warn(
      { err, leadThreadId },
      "could not name the child on a branch: the branch is named",
    );
    return null;
  });
  return found ?? branch;
}
