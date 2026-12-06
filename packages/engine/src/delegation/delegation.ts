// Delegation (architecture 8): one agent hands a task to another through the host tool
// `delegate`, and the host decides whether it may. It registers through the engine's extension
// point and touches nothing else in the core.
//
// A delegation in flight is one `Flight`, keyed by the calling run: a run has at most one child at
// a time. The flight owns the child's whole life as the parent sees it:
//
//   checks -> child run started -> delegation.started -> progress and the helper's approvals,
//   mirrored into the parent's log -> the child ends -> delegation.finished -> the report
//
// The call itself is held by the proxy like any long call (7.3): past the harness's hold limit
// the model gets a handle and calls `wait`. A model that calls `delegate` again with the same
// request instead joins the flight; it never starts a second child (risk 2).
import { randomUUID } from "node:crypto";

import { clip, sleep } from "@polvo/base";
import type { EndReason, RunEvent, RunOutcome, RunState, SpaceRef } from "@polvo/kernel";
import {
  getAgent,
  getAgentBySlug,
  getRun,
  getWorkspace,
  listAgentCredentialIds,
  listDelegates,
  updateSession,
} from "@polvo/db";
import type { Agent } from "@polvo/db";

import { billingQuery, describeRefusal, formatMicrousd } from "../budget/index.js";
import type { BudgetRefusal } from "../budget/index.js";
import type { Engine } from "../compose/index.js";
import type { EngineConfig, EngineDeps } from "../core/context.js";
import { isEngineError } from "../core/errors.js";
import { deferred, firstLine, raceTimeout } from "../core/util.js";
import type { Deferred } from "../core/util.js";
import type {
  EngineExtension,
  HostTool,
  HostToolContext,
  HostToolResult,
} from "../extension/index.js";
import type { RunScope } from "../tools/scope.js";
import { helperKeeps, intersectGrants, ownGrants } from "./grants.js";
import { recoverDelegations } from "./recovery.js";
import type { DelegationRecovery } from "./recovery.js";
import { refuse, sentences } from "./refusals.js";
import type { DelegationRefusal } from "./refusals.js";
import {
  DELEGATE_TOOL,
  MAX_SUMMARY_SHOWN,
  MAX_TASK_SHOWN,
  callKey,
  delegateInput,
  describeDelegate,
  helperPrompt,
  helperStopped,
  reportFor,
} from "./tool.js";
import type { DelegateInput } from "./tool.js";

export interface DelegationConfig {
  /** DEL-6. The owner's chat run is depth 0; a child deeper than this is refused. */
  maxDepth: number;
  /** DEL-5. What the calling run must have left of its cap before it may hand work on. */
  minRemainingMicrousd: number;
  /** The one progress line on the parent's `delegate` call is rewritten at most this often. */
  progressEveryMs: number;
}

export const DEFAULT_DELEGATION_CONFIG: DelegationConfig = {
  maxDepth: 3,
  minRemainingMicrousd: 100_000,
  progressEveryMs: 2000,
};

/** The label of the line that says which helper an approval in the parent's thread is for. */
export const ASKED_BY = "Asked by";

/**
 * What delegation needs besides the engine: the same objects `createEngine` was given, so the
 * composition root can pass its engine options as they are.
 */
export type DelegationDeps = Pick<EngineDeps, "registry" | "budget" | "redactor" | "log"> & {
  config: Pick<EngineConfig, "shutdownWaitMs">;
  delegation?: Partial<DelegationConfig>;
};

export interface Delegation extends EngineExtension {
  /**
   * Closes what a restart left half-linked. `engine.openSpace(space)` calls it (the extension's
   * `recoverSpace` hook) before the engine's own recovery. Idempotent: a host that still calls it
   * itself first changes nothing by doing so.
   */
  recoverSpace(space: SpaceRef): Promise<DelegationRecovery>;
  /** Children at work right now. */
  inFlight(): {
    delegationId: string;
    parentRunId: string;
    childRunId: string;
    toAgentId: string;
  }[];
}

interface Flight {
  delegationId: string;
  /** Who was asked for what: an identical call joins this flight instead of starting another. */
  key: string;
  parent: RunScope;
  target: Agent;
  /** The parent's `delegate` call that started it. Progress lines go on its row. */
  toolCallId: string;
  child: { runId: string; sessionId: string } | null;
  /** Settled once the child run exists, or the call was refused before it did. */
  launched: Deferred<void>;
  /** What the first call answers, and every identical call made meanwhile. */
  result: Promise<HostToolResult>;
  /** `delegation.finished` is in the parent's log. */
  finished: boolean;
  /** The parent's run has ended: nobody is left to wait for the child. */
  parentGone: boolean;
  /** The helper's approvals shown in the parent's log and not yet resolved there. */
  approvals: Set<string>;
  /** The child's cost as its last `usage` event gave it. */
  costMicrousd: number;
}

type Checked = { ok: true; target: Agent } | DelegationRefusal;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** How long the child's last events may take to reach the parent's log once the child has ended. */
const LAST_EVENTS_MS = 2000;

export function createDelegation(
  engine: Pick<Engine, "runs" | "hub">,
  deps: DelegationDeps,
): Delegation {
  const cfg: DelegationConfig = { ...DEFAULT_DELEGATION_CONFIG, ...deps.delegation };
  const log = deps.log.child({ area: "delegation" });
  const flights = new Map<string, Flight>();

  const delegatesOf = (scope: RunScope): Promise<Agent[]> =>
    listDelegates(scope.space, scope.agentId);

  // --- the checks, in the architecture's order ------------------------------------------------

  /** By id, then by slug, then by name. A name that fits several agents is not guessed at. */
  function pick(targets: Agent[], asked: string): { agent: Agent } | { ambiguous: Agent[] } | null {
    const wanted = asked.trim().toLowerCase();
    const exact = targets.find((a) => a.id === wanted) ?? targets.find((a) => a.slug === wanted);
    if (exact) return { agent: exact };
    const named = targets.filter((a) => a.name.trim().toLowerCase() === wanted);
    if (named.length === 1) return { agent: named[0]! };
    return named.length > 1 ? { ambiguous: named } : null;
  }

  /** What to call the agent that was asked for, when the caller has no line to it. */
  async function nameAsked(space: SpaceRef, asked: string): Promise<string> {
    const wanted = asked.trim().toLowerCase();
    const unread = (err: unknown) => {
      log.warn({ err, spaceId: space.id }, "could not read the agent asked for: named as asked");
      return null;
    };
    const known = UUID.test(wanted)
      ? await getAgent(space, wanted).catch(unread)
      : SLUG.test(wanted)
        ? await getAgentBySlug(space, wanted).catch(unread)
        : null;
    if (known && !known.deletedAt) return known.name;
    return UUID.test(wanted) ? "that agent" : clip(asked.trim(), 80);
  }

  /** The agents of the current chain of handoffs, the caller first. */
  async function chainOf(scope: RunScope): Promise<string[]> {
    const chain = [scope.agentId];
    let up = scope.parentRunId;
    for (let i = 0; up && i < 64; i++) {
      const run = await getRun(scope.space, up);
      if (!run) break;
      chain.push(run.agentId);
      up = run.parentRunId;
    }
    return chain;
  }

  async function check(scope: RunScope, input: DelegateInput): Promise<Checked> {
    const { space } = scope;
    const targets = await delegatesOf(scope);
    const names = targets.map((a) => a.name);

    // 1. The line (DEL-3).
    const found = pick(targets, input.agent);
    if (!found)
      return refuse("no_line", sentences.noLine(await nameAsked(space, input.agent), names));
    if ("ambiguous" in found)
      return refuse(
        "ambiguous",
        sentences.ambiguous(
          found.ambiguous[0]!.name,
          found.ambiguous.map((a) => a.slug),
        ),
      );
    const target = found.agent;

    // 2. The chain (DEL-6): nobody is asked twice on the way down, whatever the lines allow.
    const chain = await chainOf(scope);
    if (chain.includes(target.id))
      return refuse(
        "loop",
        sentences.loop(
          target.name,
          targets.filter((a) => !chain.includes(a.id)).map((a) => a.name),
        ),
      );

    // 3. Depth (DEL-6).
    if (scope.depth + 1 > cfg.maxDepth) return refuse("depth", sentences.depth(cfg.maxDepth));

    // The helper works in the caller's folder. An agent set up for another workspace would be
    // working across workspaces, which v1 leaves out; an agent with no workspace of its own
    // works wherever it is asked to.
    if (target.defaultWorkspaceId && target.defaultWorkspaceId !== scope.workspaceId) {
      const [theirs, yours] = [
        await getWorkspace(space, target.defaultWorkspaceId),
        scope.workspaceId ? await getWorkspace(space, scope.workspaceId) : null,
      ];
      const place = (name: string | undefined, id: string | null) =>
        name ? `the workspace "${name}"` : id ? "another workspace" : "a scratch folder";
      return refuse(
        "cross_workspace",
        sentences.crossWorkspace(
          target.name,
          place(theirs?.name, target.defaultWorkspaceId),
          place(yours?.name, scope.workspaceId),
        ),
      );
    }
    return { ok: true, target };
  }

  function whyNoBudget(refusal: BudgetRefusal, target: Agent, timezone: string): string {
    if (refusal.cap === "run") return `${target.name} has no budget for a run.`;
    const sentence = describeRefusal(refusal, timezone);
    return refusal.cap === "agent_week"
      ? sentence.replace(/^This agent's/, `${target.name}'s`)
      : sentence;
  }

  // --- one delegation, from the budget check to the report ------------------------------------

  /** A refusal also shows as a notice in the caller's transcript, not only on the tool's row. */
  async function call(raw: unknown, ctx: HostToolContext): Promise<HostToolResult> {
    const result = await delegateCall(raw, ctx);
    if (!result.ok && result.status === "refused")
      ctx.scope.log.append({ type: "notice", code: "delegation_refused", message: result.message });
    return result;
  }

  async function delegateCall(raw: unknown, ctx: HostToolContext): Promise<HostToolResult> {
    const input = raw as DelegateInput;
    const { scope } = ctx;
    const checked = await check(scope, input);
    if (!checked.ok) return checked;
    const { target } = checked;

    // 4. One child at a time. Nothing awaits between this lookup and `flights.set`, so two calls
    // made at the same moment cannot both start a child.
    const key = callKey(target.id, input);
    const flying = flights.get(scope.runId);
    if (flying)
      return flying.key === key
        ? flying.result
        : refuse("busy", sentences.busy(flying.target.name));

    const flight: Flight = {
      delegationId: randomUUID(),
      key,
      parent: scope,
      target,
      toolCallId: ctx.toolCallId,
      child: null,
      launched: deferred<void>(),
      result: null as unknown as Promise<HostToolResult>,
      finished: false,
      parentGone: false,
      approvals: new Set(),
      costMicrousd: 0,
    };
    flights.set(scope.runId, flight);
    flight.result = fly(flight, input).finally(() => {
      flight.launched.resolve();
      if (flights.get(scope.runId) === flight) flights.delete(scope.runId);
    });
    return flight.result;
  }

  async function fly(flight: Flight, input: DelegateInput): Promise<HostToolResult> {
    const { parent, target } = flight;
    const { space } = parent;

    // 5. Budget (DEL-5): the caller's run must have room, and so must the helper's and the space's week.
    const left = parent.meter.state().remainingMicrousd;
    if (left < cfg.minRemainingMicrousd)
      return refuse(
        "budget",
        sentences.parentBudget(formatMicrousd(left), formatMicrousd(cfg.minRemainingMicrousd)),
      );
    const plan = await deps.budget.planRun(space, {
      agentId: target.id,
      parentRemainingMicrousd: left,
      // The helper's own billing (a subscription helper is not refused by a used-up week).
      ...billingQuery(deps.registry(space.id).harness(target.harness ?? "")),
    });
    if (!plan.ok)
      return refuse(
        "budget",
        sentences.helperBudget(target.name, whyNoBudget(plan, target, space.timezone)),
      );

    // DEL-4: what the helper may use is what both it and its caller may use, except the tools
    // that belong to the helper's own job (`helperKeeps`: the page tools).
    const registry = deps.registry(space.id);
    const grants = intersectGrants(
      parent.grants,
      ownGrants(target, await listAgentCredentialIds(space, target.id), registry),
      helperKeeps(registry),
    );

    // 6. The child: its own session, instructions, skills, harness and model; the caller's folder
    // under the caller's lease; a cap bounded by what the caller has left (the runner reads the
    // caller's meter when the child starts).
    let started: { runId: string; sessionId: string };
    try {
      started = await engine.runs.start(
        space,
        {
          agentId: target.id,
          prompt: helperPrompt({
            task: input.task,
            ...(input.context ? { context: input.context } : {}),
            from: parent.agentName,
          }),
          origin: { kind: "delegation", parentRunId: parent.runId },
          // Redacted whole, then cut: a cut first can split a secret past matching.
          title: firstLine(deps.redactor.redact(input.task), 80),
        },
        { parent, grants, shareParentWorkdir: true },
      );
    } catch (err) {
      if (isEngineError(err))
        return refuse("unavailable", sentences.unavailable(target.name, err.message));
      throw err;
    }
    flight.child = { runId: started.runId, sessionId: started.sessionId };
    parent.log.append({
      type: "delegation.started",
      delegationId: flight.delegationId,
      toAgentId: target.id,
      childSessionId: started.sessionId,
      childRunId: started.runId,
      task: clip(deps.redactor.redact(input.task), MAX_TASK_SHOWN),
    });
    flight.launched.resolve();
    // The caller's run ended while the child was being started: `onRunEnding` gave up on it.
    if (flight.parentGone) void engine.runs.cancel(space, started.runId, "parent");

    const followed = follow(flight);
    const outcome = await outcomeOf(space, started.runId);
    await raceTimeout(followed, LAST_EVENTS_MS, null);
    finish(flight, outcome);
    await closeHelperSession(space, started.sessionId);
    return {
      ok: true,
      output: reportFor(target.name, outcome),
      summary: `${target.name}: ${outcome.state}`,
    };
  }

  /** The child's end, however long it takes. */
  async function outcomeOf(space: SpaceRef, runId: string): Promise<RunOutcome> {
    for (;;) {
      const asked = Date.now();
      const outcome = await engine.runs.wait(space, runId, { timeoutMs: 10 * 60_000 });
      if (outcome) return outcome;
      // A run this process is not executing answers at once: do not spin on it.
      if (Date.now() - asked < 1000) await sleep(250);
    }
  }

  /**
   * Follows the child's log while it runs: one progress line on the parent's `delegate` call, and
   * the helper's approvals shown where the owner is looking, in the parent's thread.
   */
  function follow(flight: Flight): Promise<void> {
    const { parent, target } = flight;
    const ended = deferred<void>();
    let lastProgress = 0;
    const progress = (message: string, always = false) => {
      const at = Date.now();
      if (!always && at - lastProgress < cfg.progressEveryMs) return;
      lastProgress = at;
      parent.log.append({
        type: "tool.progress",
        toolCallId: flight.toolCallId,
        message: clip(firstLine(message, 200), 200),
      });
    };
    const onEvent = (e: RunEvent) => {
      if (e.type === "usage") flight.costMicrousd = e.costMicrousd;
      if (flight.finished) return;
      switch (e.type) {
        case "run.status":
          if (e.status === "running") progress(`${target.name} started.`, true);
          break;
        case "tool.started":
          progress(`${target.name}: ${e.summary}`);
          break;
        case "approval.requested": {
          // An approval a helper further down asked for already says who asked.
          const details = e.details ?? [];
          flight.approvals.add(e.approvalId);
          parent.log.append({
            type: "approval.requested",
            approvalId: e.approvalId,
            action: e.action,
            summary: e.summary,
            details:
              details[0]?.label === ASKED_BY
                ? details
                : [
                    { label: ASKED_BY, value: `${target.name}, helping ${parent.agentName}` },
                    ...details,
                  ],
            expiresAt: e.expiresAt,
          });
          progress(`${target.name} needs your OK.`, true);
          break;
        }
        case "card":
          // A page the helper deployed is the owner's to open: show its preview card in the
          // caller's thread too, where the owner is looking (the helper's work is a side screen).
          if (e.card.kind === "page")
            parent.log.append({ type: "card", toolCallId: flight.toolCallId, card: e.card });
          break;
        case "approval.resolved":
          if (flight.approvals.delete(e.approvalId))
            parent.log.append({
              type: "approval.resolved",
              approvalId: e.approvalId,
              status: e.status,
              ...(e.via ? { via: e.via } : {}),
            });
          break;
        default:
          break;
      }
    };
    engine.hub
      .subscribe(parent.space, flight.child!.runId, 0, {
        send: onEvent,
        end: () => ended.resolve(),
      })
      .then(
        (sub) => {
          if (!sub) ended.resolve();
        },
        (err: unknown) => {
          log.warn({ err }, "could not follow a helper's run");
          ended.resolve();
        },
      );
    return ended.promise;
  }

  /** Writes the end of the delegation into the parent's log, once. */
  function finish(
    flight: Flight,
    end: { state: RunState; summary: string; costMicrousd: number },
  ): void {
    if (flight.finished) return;
    flight.finished = true;
    for (const approvalId of flight.approvals)
      flight.parent.log.append({ type: "approval.resolved", approvalId, status: "cancelled" });
    flight.approvals.clear();
    flight.parent.log.append({
      type: "delegation.finished",
      delegationId: flight.delegationId,
      state: end.state,
      summary: clip(end.summary, MAX_SUMMARY_SHOWN),
      costMicrousd: Math.max(0, Math.round(end.costMicrousd)),
    });
  }

  /**
   * The helper's session is read-only once its run is over (DEL-7): it takes no further run, and
   * it lets go of the caller's folder, so no session action on it can reach that folder.
   */
  async function closeHelperSession(space: SpaceRef, sessionId: string): Promise<void> {
    await updateSession(space, sessionId, {
      endedAt: new Date(),
      checkoutPath: null,
      changes: "none",
    }).catch((err: unknown) => log.error({ sessionId, err }, "could not close a helper's session"));
  }

  // --- the parent run ends ----------------------------------------------------------------------

  /** Stops the child (which stops its own child first, DEL-8) and waits for its end to be recorded. */
  async function stop(flight: Flight): Promise<void> {
    await flight.launched.promise;
    if (!flight.child) return;
    await engine.runs.cancel(flight.parent.space, flight.child.runId, "parent");
    // ignore: the helper's outcome is reported by the call that waits on it; this only waits for the end
    await flight.result.catch(() => undefined);
  }

  async function onRunEnding(
    scope: RunScope,
    end: { state: RunState; endReason: EndReason | null },
  ): Promise<void> {
    const flight = flights.get(scope.runId);
    if (!flight) return;
    const stopped = helperStopped(flight.target.name, scope.agentName, end);
    // The engine waits `shutdownWaitMs` for this hook and then writes the run's report whatever
    // happened here. The delegation's end has to be in the log before that.
    await raceTimeout(stop(flight), Math.max(250, deps.config.shutdownWaitMs - 500), null);
    flight.parentGone = true;
    if (flight.child && !flight.finished) {
      log.warn(
        { runId: scope.runId, childRunId: flight.child.runId },
        "a helper did not stop in time; its end is recorded as it stands",
      );
      finish(flight, {
        state: "cancelled",
        summary: stopped,
        costMicrousd: flight.costMicrousd,
      });
    }
    if (flight.child)
      scope.log.append({
        type: "notice",
        code: "delegation_stopped",
        message: stopped,
      });
  }

  // --- the tool ---------------------------------------------------------------------------------

  /** One tool; its description for a run names the agents that caller may ask (`describe`). */
  const delegateTool: HostTool = {
    name: DELEGATE_TOOL,
    description: describeDelegate(null),
    input: delegateInput,
    // Uncut: the run log redacts a summary whole, then cuts it.
    summarize: (input) => `Handing off: ${firstLine((input as DelegateInput).task, Infinity)}`,
    async available(scope) {
      return (await delegatesOf(scope)).length > 0;
    },
    async describe(scope) {
      return describeDelegate(await delegatesOf(scope), {
        canHandOn: scope.depth + 1 <= cfg.maxDepth,
      });
    },
    call,
  };

  return {
    name: "delegation",
    hostTools: [delegateTool],
    onRunEnding,
    recoverSpace: (space) =>
      recoverDelegations(
        { isLive: (runId) => engine.hub.isLive(runId), redactor: deps.redactor, log },
        space,
      ),
    inFlight: () =>
      [...flights.values()]
        .filter((f) => f.child)
        .map((f) => ({
          delegationId: f.delegationId,
          parentRunId: f.parent.runId,
          childRunId: f.child!.runId,
          toAgentId: f.target.id,
        })),
  };
}
