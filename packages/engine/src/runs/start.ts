// Starting a run: the checks before its session exists, the session outside a thread (a delegated
// child, an automation node's own, work handed off from a call), and the untrusted profile's
// pinned checkout. Every path ends in `startInSession` (start-session.ts).
import type { Origin, SpaceRef, StartRunInput, StartedRun } from "@polvo/kernel";
import {
  createSession,
  getAgent,
  getAutomation,
  getAutomationRun,
  getRunByIdempotencyKey,
  getSession,
  getWorkspace,
  updateSession,
} from "@polvo/db";
import type { Agent, Run, Session } from "@polvo/db";

import { EngineError, pausedError } from "../core/errors.js";
import { firstLine } from "../core/util.js";
import type { ExtensionRunPlan } from "../extension/index.js";
import { isOwnerRoutineRun } from "./computer.js";
import type { ComputerOrigin } from "./computer.js";
import type { Active, RunCtx, RunOps } from "./ctx.js";
import type { InternalStart } from "./types.js";

export function createStartOps(
  c: RunCtx,
): Pick<RunOps, "started" | "start" | "computerOriginOf" | "planOf"> {
  const { r, deps, log, computerRuns } = c;
  const { spaces, workdirs } = r;
  const { config } = deps;
  /** Who started the run, for the computer decision (design 2). Asked only with the switch on. */
  async function computerOriginOf(
    a: Pick<Active, "space" | "rt" | "origin">,
  ): Promise<ComputerOrigin> {
    const o = a.origin;
    switch (o.kind) {
      case "owner":
        return { kind: "owner", spaceOwner: o.userId === a.rt.owner.userId };
      case "delegation":
        // A child, a helper, a report wake-up: what the run it came from was.
        return { kind: "inherited", parent: computerRuns.of(o.parentRunId) };
      case "automation": {
        // Review N1, N2: the run's own record (who fired it, the editors of the copy it runs),
        // checked against the row. A run of another routine, or a missing one: no.
        const [row, run] = await (async () =>
          [
            await getAutomation(a.space, o.automationId),
            await getAutomationRun(a.space, o.automationRunId),
          ] as const)().catch((err: unknown) => {
          log.warn({ spaceId: a.space.id, err, automationId: o.automationId }, "could not read a routine run: no computer");
          return [null, null] as const;
        });
        const own = run !== null && run.automationId === o.automationId ? run : null;
        return { kind: "routine", ownerRoutine: isOwnerRoutineRun(row, own, a.rt.owner.userId) };
      }
      case "channel": {
        // The channel plugin's sender allowlist (design 19). No answer or an error: no.
        let trusted = false;
        try {
          trusted = (await r.channelSenderTrusted?.(a.space, o)) === true;
        } catch (err) {
          log.warn({ spaceId: a.space.id, err }, "could not check a channel sender");
        }
        return { kind: "channel", senderTrusted: trusted };
      }
    }
  }

  // --- starting -----------------------------------------------------------------------------

  async function started(space: SpaceRef, run: Run): Promise<StartedRun> {
    const session = await getSession(space, run.sessionId);
    return {
      sessionId: run.sessionId,
      runId: run.id,
      threadId: session?.threadId ?? null,
      segmentIndex: session?.segmentIndex ?? null,
    };
  }

  async function start(
    space: SpaceRef,
    input: StartRunInput,
    internal: InternalStart = {},
  ): Promise<StartedRun> {
    if (c.state.shuttingDown) throw new EngineError("shutting_down", "The app is shutting down.");
    if (input.threadId && input.sessionId)
      throw new EngineError("invalid", "Pass a thread or a session, not both.");
    if (input.parentSessionId && (input.threadId || input.sessionId || internal.parent))
      throw new EngineError(
        "invalid",
        "Work under a session starts a session of its own: pass no thread, session or parent run.",
      );
    if (input.idempotencyKey) {
      const key = input.idempotencyKey;
      const dup = await getRunByIdempotencyKey(space, key);
      if (dup) return started(space, dup);
    }
    const p = {
      prompt: input.prompt,
      origin: input.origin,
      ...(input.harness ? { harness: input.harness } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    };
    if (input.checkout || (input.profile ?? "standard") !== "standard")
      return startUntrusted(space, input, internal, p);
    if (input.threadId) {
      if (!c.state.threadStarter)
        throw new EngineError("invalid", "Threads are not available in this engine.");
      return c.state.threadStarter(space, input.threadId, input, internal);
    }
    if (input.sessionId) {
      const id = input.sessionId;
      const session = await getSession(space, id);
      if (!session) throw new EngineError("not_found", "That session does not exist.");
      if (session.agentId !== input.agentId)
        throw new EngineError("invalid", "That session belongs to another agent.");
      return c.ops.startInSession(space, session, p, internal);
    }

    // A session outside any thread: a delegated child, an automation node's own session, or work
    // handed off from a call (`parentSessionId`: a parent session with no live run behind it).
    const agent = await getAgent(space, input.agentId);
    if (!agent || agent.deletedAt)
      throw new EngineError("agent_unavailable", "That agent does not exist.");
    // Before its session is made: a refused start leaves nothing behind.
    if (agent.pausedAt) throw pausedError(agent.name);
    const parent = internal.parent;
    const under = input.parentSessionId
      ? await parentSessionOf(space, input.parentSessionId, agent.id)
      : null;
    const parentSession = parent ? await getSession(space, parent.sessionId) : under;
    const share = !!(parent && internal.shareParentWorkdir && parentSession);
    const session = await (async () => {
      const created = await createSession(space, {
        kind: input.origin.kind === "automation" ? "routine" : "chat",
        agentId: agent.id,
        title: input.title ?? firstLine(input.prompt, 80),
        workspaceId: share
          ? parentSession.workspaceId
          : input.workspaceId !== undefined
            ? input.workspaceId
            : agent.defaultWorkspaceId,
        parentSessionId: parent?.sessionId ?? under?.id ?? null,
        rootSessionId: parentSession ? (parentSession.rootSessionId ?? parentSession.id) : null,
        depth: parent ? parent.depth + 1 : under ? under.depth + 1 : 0,
        originKind: input.origin.kind,
        originRef: input.origin,
        automationId: input.origin.kind === "automation" ? input.origin.automationId : null,
      });
      if (!share) return created;
      return (
        (await updateSession(space, created.id, {
          slug: parentSession.slug,
          branch: parentSession.branch,
          baseSha: parentSession.baseSha,
          tipSha: parentSession.tipSha,
          checkoutPath: parentSession.checkoutPath,
        })) ?? created
      );
    })();
    return c.ops.startInSession(space, session, p, internal);
  }

  /**
   * The session `parentSessionId` names, for a run started under it. It must exist in this space
   * (another space's session is not found), be the same agent's, and be a voice call that is
   * still going: work is handed off from a call only (voice calls plan §7). An ended call would
   * hide the work from its transcript; a chat segment would make the run a hidden child of that
   * chat. `detail.reason` says which: `not_a_call` or `call_ended`.
   */
  async function parentSessionOf(
    space: SpaceRef,
    id: string,
    agentId: string,
  ): Promise<Session> {
    const session = await getSession(space, id);
    if (!session) throw new EngineError("not_found", "That parent session does not exist.");
    if (session.agentId !== agentId)
      throw new EngineError("invalid", "That parent session belongs to another agent.");
    if (session.kind !== "call")
      throw new EngineError("invalid", "Work can be handed off only from a call.", {
        reason: "not_a_call",
      });
    if (session.endedAt !== null)
      throw new EngineError("invalid", "Work can be handed off only from a call that is still going.", {
        reason: "call_ended",
      });
    return session;
  }

  /**
   * Profile "untrusted" (design §6.1, enforced here and in the harness, never by a prompt): a
   * harness that implements it, a fresh pinned checkout, a session of its own that takes no
   * second run. Refuses rather than degrades. A refused start leaves nothing behind.
   */
  async function startUntrusted(
    space: SpaceRef,
    input: StartRunInput,
    internal: InternalStart,
    p: Parameters<RunOps["startInSession"]>[2],
  ): Promise<StartedRun> {
    if (input.profile !== "untrusted")
      throw new EngineError("invalid", 'A pinned checkout needs the run profile "untrusted".');
    const pin = input.checkout;
    if (!pin)
      throw new EngineError("invalid", 'An "untrusted" run needs a pinned checkout to work in.');
    if (
      input.threadId ||
      input.sessionId ||
      input.parentSessionId ||
      input.workspaceId !== undefined
    )
      throw new EngineError(
        "invalid",
        "A pinned checkout cannot be combined with a thread, a session or a workspace.",
      );
    if (internal.parent || internal.shareParentWorkdir || internal.grants)
      throw new EngineError("unavailable", "An untrusted run cannot be delegated.");
    if (pin.mode !== "read" && pin.mode !== "edit")
      throw new EngineError("invalid", "A pinned checkout is read or edit.");
    const agent = await getAgent(space, input.agentId);
    if (!agent || agent.deletedAt)
      throw new EngineError("agent_unavailable", "That agent does not exist.");
    if (agent.pausedAt) throw pausedError(agent.name);
    const harnessId = input.harness ?? agent.harness;
    const harness = harnessId ? deps.registry(space.id).harness(harnessId) : undefined;
    if (!harness || harness.capabilities.untrusted !== true)
      throw new EngineError(
        "unavailable",
        harness
          ? `${harness.name} cannot run on unvetted content safely yet. Pick Claude for this.`
          : "Pick a harness that can run on unvetted content (Claude) for this.",
        { reason: "harness_not_untrusted" },
      );
    const workspace = await getWorkspace(space, pin.workspaceId);
    if (!workspace || workspace.archivedAt || workspace.status !== "ready")
      throw new EngineError("workspace_unavailable", "That workspace is not ready.");
    const rt = await spaces.resolve(space);
    if (config.isolation === "none" && !c.state.warnedDevUntrusted) {
      c.state.warnedDevUntrusted = true;
      log.warn(
        { spaceId: space.id },
        "development mode: untrusted runs share your user and HOME; they are confined by tool rules only",
      );
    }
    const pinned = await workdirs.createPinned(space, rt, workspace, pin);
    let session: Session | null = null;
    try {
      session = await (async () => {
        const created = await createSession(space, {
          kind: input.origin.kind === "automation" ? "routine" : "chat",
          agentId: agent.id,
          title: input.title ?? firstLine(input.prompt, 80),
          workspaceId: workspace.id,
          parentSessionId: null,
          rootSessionId: null,
          depth: 0,
          originKind: input.origin.kind,
          originRef: input.origin,
          automationId: input.origin.kind === "automation" ? input.origin.automationId : null,
        });
        return (
          (await updateSession(space, created.id, {
            slug: pinned.branch ? pinned.branch.slice("agent/".length) : null,
            branch: pinned.branch,
            baseSha: pinned.baseSha,
            tipSha: pinned.baseSha,
            checkoutPath: pinned.checkoutPath,
            changes: "none",
          })) ?? created
        );
      })();
      return await c.ops.startInSession(
        space,
        session,
        { ...p, harness: harness.id },
        { ...internal, untrusted: { pinned } },
      );
    } catch (err) {
      // ignore: undo after a failed start; its error is rethrown below
      await workdirs.removePinned(rt, pinned, false).catch(() => undefined);
      if (session) {
        const id = session.id;
        // ignore: undo after a failed start; its error is rethrown below
        await updateSession(space, id, { endedAt: new Date(), checkoutPath: null }).catch(
          () => undefined,
        );
      }
      throw err;
    }
  }

  /** What `extension.planRun` decided; the first plan wins, a throw counts as null. */
  async function planOf(
    space: SpaceRef,
    input: { session: Session; agent: Agent; origin: Origin },
  ): Promise<ExtensionRunPlan | null> {
    for (const ext of r.extensions.all()) {
      if (!ext.planRun) continue;
      try {
        const plan = await ext.planRun(space, input);
        if (plan) return plan;
      } catch (err) {
        log.error(
          { spaceId: space.id, extension: ext.name, err },
          "an extension could not plan a run",
        );
      }
    }
    return null;
  }

  return { started, start, computerOriginOf, planOf };
}
