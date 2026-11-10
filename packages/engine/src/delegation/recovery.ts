// What a restart leaves of a delegation, and how it is closed (architecture 5.5).
//
// The engine's own recovery ends every interrupted run `failed` / `restart` and closes its log.
// It does not know delegation, so a parent's log would keep a `delegation.started` with no end
// (a card that says "working" for ever), and a helper's approval shown in the parent's thread
// would stay open there. This runs first, per space, and writes those ends at `last_seq + 1`;
// the engine's recovery then continues the same logs. It also closes the helpers' sessions, which
// still point at their callers' folders.
import { isTerminalRunState } from "@polvo/kernel";
import type { ApprovalStatus, Logger, RunState, SpaceRef } from "@polvo/kernel";
import {
  appendRunEvents,
  getAgent,
  getApproval,
  getRun,
  getSession,
  listActiveRuns,
  listRunEvents,
  updateSession,
} from "@polvo/db";
import type { Run } from "@polvo/db";

import { inSpace } from "../core/context.js";
import { RunLog } from "../events/index.js";
import type { SecretRedactor } from "../redact/index.js";

export interface DelegationRecovery {
  /** Delegations whose end was written here. */
  delegations: string[];
  /** Helper sessions closed here. */
  sessions: string[];
}

export interface DelegationRecoveryDeps {
  /** Runs this process is executing: never leftovers. */
  isLive(runId: string): boolean;
  redactor: SecretRedactor;
  log: Logger;
}

interface OpenDelegation {
  delegationId: string;
  toAgentId: string;
  childRunId: string;
  childSessionId: string;
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

export async function recoverDelegations(
  d: DelegationRecoveryDeps,
  space: SpaceRef,
): Promise<DelegationRecovery> {
  const out: DelegationRecovery = { delegations: [], sessions: [] };
  const orphans = (await inSpace(space, (db) => listActiveRuns(db))).filter((r) => !d.isLive(r.id));
  const close = new Set<string>();
  for (const run of orphans) {
    // An interrupted helper: its session must not keep its caller's folder.
    if (run.parentRunId) close.add(run.sessionId);
    try {
      for (const done of await endDelegations(run)) {
        out.delegations.push(done.delegationId);
        close.add(done.childSessionId);
      }
    } catch (err) {
      d.log.error(
        { runId: run.id, err: d.redactor.redactError(err) },
        "could not close a run's delegations",
      );
    }
  }
  for (const sessionId of close) {
    try {
      const closed = await inSpace(space, async (db) => {
        const s = await getSession(db, sessionId);
        // Already closed (a second call for the same restart): leave it as it is.
        if (!s || (s.endedAt && !s.checkoutPath)) return false;
        await updateSession(db, sessionId, {
          endedAt: new Date(),
          checkoutPath: null,
          changes: "none",
        });
        return true;
      });
      if (closed) out.sessions.push(sessionId);
    } catch (err) {
      d.log.error(
        { sessionId, err: d.redactor.redactError(err) },
        "could not close a helper's session",
      );
    }
  }
  return out;

  async function endDelegations(run: Run): Promise<OpenDelegation[]> {
    const stored = await inSpace(space, (db) => listRunEvents(db, run.id));
    const open = new Map<string, OpenDelegation>();
    const asked = new Set<string>();
    for (const e of stored) {
      const data = e.data as Record<string, unknown>;
      if (e.type === "delegation.started")
        open.set(text(data.delegationId), {
          delegationId: text(data.delegationId),
          toAgentId: text(data.toAgentId),
          childRunId: text(data.childRunId),
          childSessionId: text(data.childSessionId),
        });
      else if (e.type === "delegation.finished") open.delete(text(data.delegationId));
      else if (e.type === "approval.requested") asked.add(text(data.approvalId));
      else if (e.type === "approval.resolved") asked.delete(text(data.approvalId));
    }
    if (open.size === 0) return [];

    const log = new RunLog({
      runId: run.id,
      redactor: d.redactor,
      lastSeq: Math.max(run.lastSeq, stored.at(-1)?.seq ?? 0),
      coalesceMs: 0,
      store: (rows) => inSpace(space, (db) => appendRunEvents(db, run.id, rows)),
      // Nobody is subscribed to a dead run's live feed; readers get the rows.
      publish: () => undefined,
    });

    // A helper's approval that was shown in this run's log. The run's own approvals are the
    // engine's to resolve.
    for (const approvalId of asked) {
      const row = await inSpace(space, (db) => getApproval(db, approvalId));
      if (row?.runId === run.id) continue;
      // Still pending: the helper's run is an orphan too and the engine cancels it next.
      const status = !row || row.status === "pending" ? "cancelled" : row.status;
      log.append({
        type: "approval.resolved",
        approvalId,
        status: status as Exclude<ApprovalStatus, "pending">,
      });
    }

    for (const o of open.values()) {
      const { child, helper } = await inSpace(space, async (db) => ({
        child: await getRun(db, o.childRunId),
        helper: await getAgent(db, o.toAgentId),
      }));
      const name = helper?.name ?? "The helper";
      const ended = !!child && isTerminalRunState(child.status as RunState);
      const report: { summary?: unknown } | null = child?.report ?? null;
      if (!ended)
        log.append({
          type: "notice",
          code: "delegation_interrupted",
          message: `The app restarted while ${name} was working on this.`,
        });
      log.append({
        type: "delegation.finished",
        delegationId: o.delegationId,
        // An interrupted helper is about to be ended `failed` / `restart` by the engine.
        state: ended ? (child.status as RunState) : "failed",
        summary: ended
          ? text(report?.summary)
          : `The app restarted while ${name} was working on this.`,
        costMicrousd: child
          ? child.costMicrousd + child.toolCostMicrousd + child.delegatedCostMicrousd
          : 0,
      });
    }
    await log.flush();
    return [...open.values()];
  }
}
