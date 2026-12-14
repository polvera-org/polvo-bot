// A native manual compaction (#554): the session's own harness is asked to compact its live
// conversation (`compactRequest`, a bare `/compact` on `harness.resume`), and what it did is
// recorded as a silent `compaction` card in the session (`recordNativeCompaction`). The session
// and its segment stay. It is no turn: no run row, no owner message, nothing for automations. It
// holds the folder's run lock as a run does, so a message that arrives meanwhile starts its run
// once the compaction is recorded. Every way it can fail is reported apart, so the caller can fall
// back to the engine's own compaction and say why.
import { randomUUID } from "node:crypto";

import { clip } from "@polvo/base";
import { compactRequest, harnessEventSchema } from "@polvo/kernel";
import { createRunWatchdog } from "@polvo/kernel/harness";
import type { RunRequest, SpaceRef } from "@polvo/kernel";
import type { FolderGuard } from "@polvo/workspaces";
import {
  getAgent,
  getSession,
  lastContextTokens,
  listSessionRuns,
  recordNativeCompaction,
  updateSession,
} from "@polvo/db";

import { billingOf, createCostEstimator, isSubscription } from "../budget/index.js";
import { raceTimeout } from "../core/util.js";
import { priorCostOf } from "./ctx.js";
import type { RunCtx, RunOps } from "./ctx.js";
import { removeRunDir } from "./run-dir.js";
import { isCompactionDrop } from "./stream.js";
import type { NativeCompaction, NativeCompactionFailure } from "./types.js";

/** What a harness answers to a `/compact` with nothing in its conversation to compact. */
const NOTHING_TO_COMPACT = /nothing to compact/i;

const failed = (failure: NativeCompactionFailure, reason: string): NativeCompaction => ({
  ok: false,
  failure,
  reason,
});

export function createCompactOps(c: RunCtx): Pick<RunOps, "compactNative"> {
  const { r, deps, envGuard } = c;
  const { spaces, workdirs } = r;
  const { config, redactor, budget, workspaces } = deps;

  /** The folder after a guarded compaction: as it was, put back, or left as it is (unproven). */
  async function checkFolder(
    log: RunCtx["log"],
    guard: FolderGuard,
    sessionId: string,
  ): Promise<"same" | "restored" | "left"> {
    let changed: string[];
    try {
      changed = await guard.changed();
    } catch (err) {
      log.warn(
        { sessionId, err, kept: guard.dir },
        "could not check the folder after a compaction: it is left as it is",
      );
      return "left";
    }
    if (changed.length === 0) return "same";
    try {
      await guard.restore();
      log.warn(
        { sessionId, files: changed.slice(0, 20) },
        "a compaction changed files in its folder: the files were put back",
      );
      return "restored";
    } catch (err) {
      log.warn(
        { sessionId, err, files: changed.slice(0, 20), kept: guard.dir },
        "a compaction changed files in its folder and polvo could not put them back: the folder is left as it is",
      );
      return "left";
    }
  }

  async function compactNative(space: SpaceRef, sessionId: string): Promise<NativeCompaction> {
    const log = c.log.child({ spaceId: space.id });
    const before = await getSession(space, sessionId);
    if (!before || before.endedAt) return failed("session_gone", "the session is gone");
    if (!before.conversationId)
      return failed("session_gone", "there is no conversation to compact");
    const harness = before.harness ? deps.registry(space.id).harness(before.harness) : undefined;
    if (!harness) return failed("unsupported", "its harness is not enabled");
    if (!harness.capabilities.manualCompact || !harness.capabilities.resume)
      return failed("unsupported", `${harness.name} does not compact on request`);
    const agent = before.agentId ? await getAgent(space, before.agentId) : null;
    if (!agent) return failed("session_gone", "its agent is gone");
    const guarded = harness.capabilities.unaskedWrites === true;
    const dropDetect = harness.capabilities.compactionDropDetect === true;

    const rt = await spaces.resolve(space);
    const runId = randomUUID();
    const ref = `compact:${sessionId}`;
    let lease: (() => void) | null = null;
    let closeNetwork = () => {};
    let runDir: string | null = null;
    let exited: Promise<unknown> | null = null;
    let guard: FolderGuard | null = null;
    // Kept when the folder was not proven as it was: it holds the files from before.
    let keepGuard = false;
    try {
      const billing = billingOf(harness);
      const plan = await budget.planRun(space, { agentId: agent.id, billing: billing.mode });
      if (!plan.ok) return failed("budget", "there is no budget left for it");
      // Counted before its folder is touched as the run user; released in `finally`.
      await envGuard.enter(space.id, runId, rt.runAs);
      const workdir = await workdirs.ensure(space, rt, before, agent);
      if (guarded && !workdir.checkout)
        return failed("unsupported", "a scratch folder cannot be guarded");
      // The lock a run holds: a run that starts meanwhile waits for the compaction to be recorded.
      lease = await workspaces.acquireRun(workdir.path);
      // Read again under the lock: a run that held it may have ended the session or moved its chat.
      const session = await getSession(space, sessionId);
      if (!session || session.endedAt) return failed("session_gone", "the session is gone");
      if (!session.conversationId)
        return failed("session_gone", "there is no conversation to compact");
      if (guarded) {
        try {
          guard = await workspaces.guardFolder(workdir.checkout!);
        } catch (err) {
          log.warn({ sessionId, err }, "a compaction was not started: no state of its folder");
          return failed("folder", "the folder's state could not be taken before it");
        }
      }
      const priorTokens = await lastContextTokens(space, sessionId).catch((err: unknown) => {
        log.warn({ sessionId, err }, "could not read the conversation's size before compacting");
        return null;
      });
      // The CLI may report the conversation's cumulative cost: the session's runs are not this.
      const prior = await listSessionRuns(space, sessionId);
      const built = await c.ops.buildRequest(
        { space, rt, session, agent },
        {
          runId,
          harness,
          workdir,
          prompt: "",
          attachments: [],
          model: session.model,
          capMicrousd: plan.capMicrousd,
          billing,
          mcp: null,
          priorCostMicrousd: priorCostOf(prior),
          summary: true,
        },
      );
      closeNetwork = built.closeNetwork;
      runDir = built.req.runDir;
      if (built.refused) {
        log.warn({ sessionId, refused: built.refused }, "a compaction was not started");
        return failed("refused", "a run in this space works without asking");
      }
      const req: RunRequest = {
        ...compactRequest(built.req),
        // A harness that writes unasked cannot run read-only: every request is refused instead,
        // and the folder is compared before and after.
        ...(guarded ? { permission: "edit" as const } : {}),
      };
      const models = await harness.models().catch((err: unknown) => {
        log.warn({ err, sessionId, harness: harness.id }, "could not list the harness's models");
        return [];
      });
      const estimator = createCostEstimator({
        models,
        model: session.model,
        ...(billing.estimateFactor !== undefined ? { estimateFactor: billing.estimateFactor } : {}),
      });
      estimator.seed(req.prompt);
      const handle = await harness.resume(req);
      let timedOut = false;
      const watchdog = createRunWatchdog(
        { timeoutMs: req.limits.timeoutMs, idleTimeoutMs: req.limits.idleTimeoutMs },
        () => {
          timedOut = true;
          // The child is stopping or gone; the run ends on its own exit.
          void handle.cancel(config.limits.killGraceMs).catch(() => undefined); // ignore: as said
        },
      );
      const seen = {
        compacted: null as { preTokens?: number; postTokens?: number; estimated: boolean } | null,
        /** The first report after a `compacted` without `postTokens`: the size after it. */
        after: null as number | null,
        drop: null as { before: number; after: number } | null,
        reports: 0,
        last: priorTokens,
        result: null as { ok: boolean; text: string } | null,
        fatal: null as string | null,
        conversation: null as string | null,
      };
      const consume = (async () => {
        for await (const raw of handle.events) {
          const parsed = harnessEventSchema.safeParse(raw);
          if (!parsed.success) continue;
          watchdog.touch();
          const ev = parsed.data;
          estimator.observe(ev);
          switch (ev.kind) {
            case "compacted":
              seen.compacted ??= {
                ...(ev.preTokens !== undefined ? { preTokens: ev.preTokens } : {}),
                ...(ev.postTokens !== undefined ? { postTokens: ev.postTokens } : {}),
                estimated: ev.postTokensEstimated === true,
              };
              break;
            case "context":
              seen.reports += 1;
              if (seen.compacted && seen.after === null) seen.after = ev.usedTokens;
              if (dropDetect && !seen.drop && isCompactionDrop(seen.last, ev.usedTokens))
                seen.drop = { before: seen.last!, after: ev.usedTokens };
              seen.last = ev.usedTokens;
              break;
            case "result":
              seen.result = { ok: ev.ok, text: ev.text };
              break;
            case "error":
              if (ev.fatal) seen.fatal = ev.message;
              break;
            case "conversation":
              seen.conversation = ev.id;
              break;
            default:
              break;
          }
        }
        await handle.exit;
        return true;
      })();
      exited = consume;
      let ended: boolean;
      try {
        // A harness that ignores its cancel is not waited for past its limit and the grace.
        ended = await raceTimeout(
          consume,
          req.limits.timeoutMs + 2 * config.limits.killGraceMs,
          false,
        );
      } finally {
        watchdog.stop();
        // Stored as a turn stores it: the next turn resumes where the compaction left the chat.
        if (seen.conversation !== null && seen.conversation !== session.conversationId)
          await updateSession(space, sessionId, { conversationId: seen.conversation }).catch(
            (err: unknown) => log.error({ err, sessionId }, "could not store the conversation id"),
          );
      }
      if (!ended) {
        log.warn({ sessionId }, "a compaction did not stop when told; left behind");
        if (guard) keepGuard = true;
        return failed("harness_error", "it did not stop when told");
      }
      const snap = estimator.snapshot();
      // A subscription bills nothing per token: there is nothing to record.
      if (snap.costMicrousd > 0 && !isSubscription(billing))
        await budget.record(space, {
          kind: "assist",
          microusd: snap.costMicrousd,
          estimated: snap.estimated,
          ref,
          agentId: agent.id,
        });
      if (guard) {
        const folder = await checkFolder(log, guard, sessionId);
        if (folder === "left") {
          keepGuard = true;
          return failed("folder", "the folder could not be checked");
        }
        if (folder === "restored")
          return failed("folder", "the harness edited files during compaction");
      }

      const finished = seen.result?.ok === true && !timedOut;
      // A harness that compacts without saying shows it by a fall of its report; one that gave no
      // report at all is taken at its word, and its next turn's first report is the size after.
      const silent = dropDetect && finished && (seen.drop !== null || seen.reports === 0);
      if (!seen.compacted && !silent) {
        if (finished && NOTHING_TO_COMPACT.test(seen.result!.text)) return { ok: true, noop: true };
        if (timedOut) return failed("harness_error", "it timed out");
        if (seen.fatal !== null || !finished)
          return failed(
            "harness_error",
            clip(redactor.redact(seen.fatal ?? "it ended without finishing"), 200),
          );
        return failed("not_observed", "it finished without compacting");
      }

      const tokensBefore = seen.compacted?.preTokens ?? seen.drop?.before ?? priorTokens;
      const tokensAfter = seen.compacted
        ? (seen.compacted.postTokens ?? seen.after)
        : (seen.drop?.after ?? null);
      const tokensAfterEstimated =
        seen.compacted?.postTokens !== undefined && seen.compacted.estimated;
      const message = await recordNativeCompaction(space, sessionId, {
        kind: "compaction",
        path: "native",
        trigger: "manual",
        tokensBefore,
        tokensAfter,
        ...(tokensAfterEstimated ? { tokensAfterEstimated: true } : {}),
      });
      return {
        ok: true,
        noop: false,
        tokensBefore,
        tokensAfter,
        tokensAfterEstimated,
        messageId: message.id,
      };
    } catch (err) {
      log.warn({ sessionId, ref, err }, "a compaction run failed");
      // A process that started may have written: its folder is checked as after any compaction.
      if (guard && exited) {
        await exited.catch(() => undefined); // ignore: the failure is logged above
        keepGuard = (await checkFolder(log, guard, sessionId)) === "left";
      }
      return failed("harness_error", "the run failed");
    } finally {
      closeNetwork();
      if (guard && !keepGuard)
        await guard.close().catch((err: unknown) =>
          log.warn({ sessionId, err }, "could not remove the folder guard's copy"),
        );
      lease?.();
      try {
        if (runDir)
          await removeRunDir(runDir, rt.runAs, config.isolation === "users", {
            ...c.ops.runDirOps(runId),
            left: (name, code) =>
              log.warn({ runId, name, code }, "a run folder entry could not be removed"),
          });
      } finally {
        const release = () => envGuard.release(space.id, runId);
        if (exited) void exited.then(release, release);
        else release();
      }
    }
  }

  return { compactNative };
}
