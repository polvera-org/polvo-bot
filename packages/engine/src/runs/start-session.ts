// A run in exactly this session: the harness pick, the message and run rows, the in-memory run,
// and its place in the queue (design 8.2) or, for a helper, its caller's slot.
import { agentToolGrants } from "@polvo/kernel";
import type { Grants, Origin, RunOutcome, SpaceRef, StartedRun } from "@polvo/kernel";
import {
  appendMessage,
  appendRunEvents,
  createRun,
  getActiveRun,
  getAgent,
  getSession,
  listAgentCredentialIds,
  listSessionRuns,
  listThreadSegments,
  setMessageRun,
  settleQueuedMessage,
  updateSession,
} from "@polvo/db";
import type { Session } from "@polvo/db";

import { EngineError, pausedError } from "../core/errors.js";
import { deferred } from "../core/util.js";
import { RunLog } from "../events/index.js";
import { authorOf } from "./ctx.js";
import type { Active, RunCtx, RunOps } from "./ctx.js";
import { pickHarness } from "./routing.js";
import type { InternalStart } from "./types.js";

export function createStartSessionOps(c: RunCtx): Pick<RunOps, "startInSession"> {
  const { deps, log, state } = c;
  const { spaces, hub, presence, tasks } = c.r;
  const { config, redactor, budget, events } = deps;
  const { active, bySession, queues } = state;
  async function startInSession(
    space: SpaceRef,
    session: Session,
    p: {
      prompt: string;
      origin: Origin;
      harness?: string;
      model?: string;
      idempotencyKey?: string;
    },
    internal: InternalStart = {},
  ): Promise<StartedRun & { messageId: string }> {
    if (c.state.shuttingDown) throw new EngineError("shutting_down", "The app is shutting down.");
    const rt = await spaces.resolve(space);
    const { agent, prior, busy } = {
      agent:
        (session.agentId ?? internal.agentId)
          ? await getAgent(space, (session.agentId ?? internal.agentId)!)
          : null,
      prior: await listSessionRuns(space, session.id),
      busy: await getActiveRun(space, session.id),
    };
    if (!agent || agent.deletedAt)
      throw new EngineError("agent_unavailable", "This chat's agent no longer exists.");
    // Paused by the owner: no new work of any kind (chat, automation step, delegation).
    if (agent.pausedAt) throw pausedError(agent.name);
    if (busy)
      throw new EngineError("busy", "A run is already active in this chat.", {
        activeRunId: busy.id,
      });
    if (session.endedAt)
      throw new EngineError(
        "invalid",
        "That part of the thread has ended. Send to the thread instead.",
      );

    // The pick for a segment is made once, before its first run, and pinned (CHAT-6).
    const registry = deps.registry(space.id);
    let pick: Awaited<ReturnType<typeof pickHarness>> | null = null;
    let harnessId = session.harness;
    let model = session.model;
    if (!harnessId) {
      pick = await pickHarness({
        space,
        registry,
        router: deps.router,
        redactor,
        log,
        agent,
        prompt: p.prompt,
        hasAttachments: (internal.attachments?.length ?? 0) > 0,
        manual: p.harness ? { harness: p.harness, model: p.model ?? null } : null,
        // A helper uses its agent's own harness when it has one set (architecture 8); with none
        // set, the router picks from the task, like any first prompt.
        route:
          p.origin.kind !== "delegation" || !(agent.harness && registry.harness(agent.harness)),
      });
      harnessId = pick.harness;
      model = pick.model;
      if (pick.costMicrousd > 0)
        await budget
          .record(space, {
            kind: "router",
            microusd: pick.costMicrousd,
            estimated: false,
            ref: `session:${session.id}`,
            agentId: agent.id,
          })
          .catch((err: unknown) =>
            log.error({ err }, "could not record router spend"),
          );
    } else if (!registry.harness(harnessId)) {
      throw new EngineError(
        "harness_unavailable",
        `This chat uses the harness "${harnessId}", which is not enabled in this space. Enable it under Plugins, or start a new chat.`,
      );
    }

    const untrusted = internal.untrusted ?? null;
    if (untrusted && registry.harness(harnessId)?.capabilities.untrusted !== true)
      throw new EngineError("unavailable", "This harness cannot run on unvetted content safely.");

    const plan = await c.ops.planOf(space, { session, agent, origin: p.origin });
    const grants: Grants = internal.grants ??
      plan?.grants ?? {
        tools: agentToolGrants(agent.allowedTools, registry),
        credentials: await listAgentCredentialIds(space, agent.id),
      };

    const parent = internal.parent;
    const limits = { ...config.limits };
    if (pick)
      await updateSession(space, session.id, {
        harness: pick.harness,
        model: pick.model,
        pickedBy: pick.source,
        pickReason: pick.reason,
      });
    // The message first: its transcript seq must come before its run's.
    let messageId = internal.messageId ?? internal.queuedMessageId ?? null;
    if (!messageId) {
      const { message } = await appendMessage(space, {
        sessionId: session.id,
        author: authorOf(p.origin),
        text: p.prompt,
        attachments: internal.attachments ?? [],
        idempotencyKey: p.idempotencyKey ? `run:${p.idempotencyKey}` : null,
      });
      messageId = message.id;
    }
    const result = await createRun(space, {
      sessionId: session.id,
      agentId: agent.id,
      harness: harnessId,
      model,
      parentRunId: parent?.runId ?? null,
      rootRunId: parent?.rootRunId ?? null,
      depth: parent ? parent.depth + 1 : 0,
      grants: {
        tools: grants.tools,
        credentials: grants.credentials === "plugin_slots" ? [] : grants.credentials,
      },
      limits,
      permission: untrusted ? untrusted.pinned.mode : "edit",
      idempotencyKey: p.idempotencyKey ?? null,
      origin: p.origin.kind,
    });
    if (result.ok) {
      if (internal.queuedMessageId)
        await settleQueuedMessage(space, internal.queuedMessageId, {
          status: "sent",
          runId: result.run.id,
        });
      else await setMessageRun(space, messageId, result.run.id);
    }
    const segments =
      result.ok && session.threadId && prior.length === 0 && (session.segmentIndex ?? 0) > 0
        ? await listThreadSegments(space, session.threadId)
        : [];
    const created = {
      result,
      messageId,
      segments,
      session: (await getSession(space, session.id)) ?? session,
    };
    if (!created.result.ok) {
      if (created.result.reason === "duplicate")
        return {
          ...(await c.ops.started(space, created.result.run)),
          messageId: created.messageId,
        };
      throw new EngineError("busy", "A run is already active in this chat.", {
        activeRunId: created.result.activeRun.id,
      });
    }
    const run = created.result.run;

    const a: Active = {
      space,
      rt,
      run,
      session: created.session,
      agent,
      threadId: created.session.threadId,
      prompt: p.prompt,
      origin: p.origin,
      internal,
      firstOfSession: prior.length === 0,
      log: null as unknown as RunLog,
      done: deferred<RunOutcome>(),
      abort: new AbortController(),
      ending: null,
      started: false,
      startedAt: Date.now(),
      finalizing: false,
      harness: null,
      handle: null,
      scope: null,
      revoke: null,
      workdir: null,
      lease: null,
      mainLease: null,
      queueClass: plan?.queueClass ?? "first",
      helper: !!(internal.parent && internal.shareParentWorkdir),
      slot: null,
      ahead: null,
      extraEnv: null,
      env: null,
      planGrants: internal.grants ? null : (plan?.grants ?? null),
      runDir: null,
      watchdog: null,
      meter: null,
      estimator: null,
      checkpoint: null,
      turns: 0,
      resultText: null,
      resultOk: null,
      fatal: null,
      lastText: "",
      openMessage: null,
      deltaSeen: new Set(),
      contextTokens: null,
      contextLimit: null,
      priorContextTokens: null,
      sawCompacted: false,
      awaitingPostContext: false,
      models: [],
      lastUsageAt: 0,
      lastUsageKey: "",
      rolled: 0,
      network: null,
      profile: untrusted ? "untrusted" : "standard",
      computer: null,
      resumed: false,
      heldFatal: null,
      refused: false,
      holdConversation: false,
      chat: { runs: 0 },
      billing: { mode: "metered" },
      limits: { ...config.limits },
    };
    a.log = new RunLog({
      runId: run.id,
      redactor,
      coalesceMs: config.coalesceMs,
      store: (rows) => appendRunEvents(space, run.id, rows),
      publish: (batch) => hub.publish(run.id, batch),
      onStoreFailure: (err) => {
        log.error(
          { runId: run.id, err },
          "run events could not be stored",
        );
        c.ops.end(a, {
          state: "failed",
          endReason: "error",
          error: "The run's events could not be stored.",
        });
      },
      ...(deps.now ? { now: deps.now } : {}),
    });
    hub.open(run.id);
    active.set(run.id, a);
    bySession.set(session.id, run.id);

    a.log.append({ type: "run.status", status: "queued" });
    if (a.firstOfSession && created.session.threadId && (created.session.segmentIndex ?? 0) > 0) {
      const index = created.session.segmentIndex!;
      const previous = created.segments.find((s) => s.segmentIndex === index - 1);
      const reason = created.session.startedReason;
      a.log.append({
        type: "segment.started",
        threadId: created.session.threadId,
        segmentIndex: index,
        reason:
          reason === "workspace_changed"
            ? "workspace-changed"
            : reason === "clear" || reason === "compact"
              ? reason
              : "new",
        previousSessionId: previous?.id ?? null,
        // A compaction's summary, or a switch's hand-over note (CHAT-6). /clear carries none.
        ...((reason === "compact" || reason === "new") && created.session.summary
          ? { summary: created.session.summary }
          : {}),
      });
    }
    if (pick) {
      if (pick.skipped)
        a.log.append({
          type: "notice",
          code: "router_skipped",
          message: `The router was skipped (${pick.skipped.detail}). Using ${pick.source === "agent_default" ? "the agent's default" : "the first available harness"}.`,
        });
      a.log.append({
        type: "router.picked",
        harness: pick.harness,
        model: pick.model ?? "default",
        source: pick.source,
        reason: pick.reason,
      });
    }

    events.emit("run.started", {
      spaceId: space.id,
      sessionId: session.id,
      threadId: a.threadId,
      runId: run.id,
      agentId: agent.id,
    });
    events.emit("session.changed", {
      spaceId: space.id,
      sessionId: session.id,
      threadId: a.threadId,
    });
    tasks.spawn(
      () => presence.refresh(space, a.threadId),
      () => undefined,
    );

    if (a.helper) {
      // Design 8.2 (review M5): a delegated helper works in its caller's folder while the caller
      // waits in `delegate`; it takes no slot and starts at once in its caller's slot.
      a.slot = active.get(internal.parent!.runId)?.slot ?? null;
      c.ops.launch(a, null);
    } else {
      queues[a.queueClass].push(a);
      c.ops.pump();
    }
    return {
      sessionId: session.id,
      runId: run.id,
      threadId: a.threadId,
      segmentIndex: created.session.segmentIndex,
      messageId: created.messageId,
    };
  }

  return { startInSession };
}
