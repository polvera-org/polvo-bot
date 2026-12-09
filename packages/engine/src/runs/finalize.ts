// The end of a run, always in the same order: stop the child, cancel what was waiting, fold the
// agent's commits under the checkout lease, write the report and the terminal status, store the
// cost, release everything. A computer run (agent's computer design, `computer.ts`) has its commits
// adopted into the mirror instead of folded.
import path from "node:path";

import { clip } from "@polvo/base";
import type { FinalReport, RunOutcome, RunState } from "@polvo/kernel";
import {
  finishRun,
  getRun,
  getSession,
  getSessionWorkspace,
  recordThreadActivity,
  touchSession,
  updateSession,
  updateSessionWorkspace,
  upsertSessionWork,
} from "@polvo/db";
import type { SessionChanges } from "@polvo/db";
import type { CheckoutRef } from "@polvo/workspaces";

import { firstLine, raceTimeout } from "../core/util.js";
import { WorkWatcherService } from "../work/watcher.js";
import { closeRunBrowser } from "./browser.js";
import { adoptAtRunEnd, commitsAtRunEnd } from "./computer.js";
import { MAX_ANSWER, MAX_ERROR, MAX_SUMMARY, outcomeOf } from "./ctx.js";
import type { Active, RunCtx, RunOps } from "./ctx.js";
import { recordRunMemory } from "./memory.js";
import { removeRunDir } from "./run-dir.js";
import type { FinishedRun, RunEnd } from "./types.js";

export function createFinalizeOps(c: RunCtx): Pick<RunOps, "finalize"> {
  const { r, deps, log, now, envGuard, egressLog } = c;
  const { spaces, hub, proxy, approvals, workdirs, presence, tasks } = r;
  const { config, redactor, workspaces, events } = deps;
  const { active, bySession, finished } = c.state;
  /**
   * Ends a run once. Whatever goes wrong on the way (the database down, a folder that will not
   * go), the run stops counting for its space: a run left counted would hold off the sweep and
   * keep autonomy off until a restart, with nothing saying why (re-check 3 m1).
   */
  async function finalize(a: Active): Promise<void> {
    if (a.finalizing) return;
    a.finalizing = true;
    try {
      await finalizeRun(a);
    } finally {
      // Its process has ended: the space's other runs no longer wait on it (review N1).
      envGuard.release(a.space.id, a.run.id);
    }
  }

  /** A computer run's commits into the mirror (design 8.2). `name`: an extra folder's. */
  async function adoptAtEnd(
    a: Active,
    ref: CheckoutRef,
    name: string | null,
    workspaceId: string | null,
  ): Promise<void> {
    const adopted = await adoptAtRunEnd(
      workspaces,
      ref,
      (message) =>
        a.log.append({
          type: "notice",
          code: "workspace",
          message: name ? `${name}: ${message}` : message,
        }),
      (err) =>
        log.error(
          { runId: a.run.id, err },
          "could not adopt the agent's commits",
        ),
    );
    // A rewritten branch is shown on the Work strip until GitHub has the new tip (design 8.4).
    if (adopted?.rewritten && workspaceId)
      await upsertSessionWork(a.space, a.session.id, workspaceId, { rewrittenAt: now() }).catch(
        (err: unknown) =>
          log.error(
            { runId: a.run.id, err },
            "could not record the rewritten branch",
          ),
      );
  }

  async function finalizeRun(a: Active): Promise<void> {
    const { space, run } = a;
    const fail = (what: string) => (err: unknown) =>
      log.error({ runId: run.id, err }, what);
    const e: RunEnd = a.ending ?? {
      state: "failed",
      endReason: "error",
      error: "The run ended unexpectedly.",
    };
    a.ending = e;
    a.watchdog?.stop();
    if (a.checkpoint) clearInterval(a.checkpoint);
    a.abort.abort();
    // A tool call past its own `ending()` check cannot start a leased action (a merge) from here
    // on, so nothing moves the copy's files while the fold below runs (orchestration review m1).
    if (a.mainLease && a.workdir) workspaces.revokeLease(a.workdir.path, a.mainLease);

    if (a.scope) {
      const scope = a.scope;
      for (const ext of r.extensions.all()) {
        if (!ext.onRunEnding) continue;
        await raceTimeout(
          ext.onRunEnding(scope, { state: e.state, endReason: e.endReason }),
          config.shutdownWaitMs,
          null,
        ).catch(fail(`extension ${ext.name} failed while a run was ending`));
      }
    }
    if (a.handle) {
      // ignore: the child is stopping or gone; how it exited is already in the run's events
      await a.handle.cancel(config.limits.killGraceMs).catch(() => undefined);
      // ignore: as above
      await a.handle.exit.catch(() => undefined);
    }
    // No more tool calls: the token is gone before anything that was waiting is cancelled. The
    // run's network (egress, model proxy, broker) closes with it.
    a.revoke?.();
    r.broker?.revokeRun(run.id);
    proxy.holds.dropRun(run.id);
    // The browser it left open goes with it (#373), once the token is gone (the close needs none:
    // a local socket, `pkill`, `rm`), and before its slot is free and its folder goes (Chrome's
    // profile is in the run's TMPDIR). A helper's is its caller's, closed at the caller's end.
    if (a.env && !a.helper)
      await closeRunBrowser({
        launcher: r.launcher,
        runAs: a.rt.runAs,
        runId: run.id,
        env: a.env,
        log,
      });
    // Its granted keys' answers still read for their cost (#394) land on the meter before the
    // last checkpoint; the proxy cuts them after its grace, so this ends.
    if (a.credentialsSettled)
      await a.credentialsSettled().catch(fail("could not wait for the run's proxied answers"));
    await egressLog.flushRun(run.id);
    const cancelled = await approvals.cancelForRuns(space, [run.id]).catch((err: unknown) => {
      fail("could not cancel the run's approvals")(err);
      return [];
    });
    for (const approval of cancelled)
      a.log.append({ type: "approval.resolved", approvalId: approval.id, status: "cancelled" });

    // The checkout: fold what the agent committed, then read what changed (CHAT-25, CHAT-15). A
    // computer run's commits are adopted instead (design 8.2): they may be on GitHub already.
    const files: FinalReport["files"] = [];
    let additions = 0;
    let deletions = 0;
    let changes: SessionChanges | undefined;
    let tipSha: string | undefined;
    const checkout = a.workdir?.checkout ?? null;
    const shared = !!(a.internal.parent && a.internal.shareParentWorkdir);
    if (checkout) {
      if (!shared && commitsAtRunEnd(a.computer) === "adopt")
        await adoptAtEnd(a, checkout, null, a.workdir?.workspace?.id ?? null);
      else if (!shared) {
        try {
          const folded = await workspaces.foldAgentCommits(checkout);
          if (folded.folded)
            a.log.append({
              type: "notice",
              code: "commits_folded",
              message:
                folded.commits === 1
                  ? "The agent made a commit. It was turned back into uncommitted changes for you to review."
                  : `The agent made ${folded.commits} commits. They were turned back into uncommitted changes for you to review.`,
            });
        } catch (err) {
          fail("could not fold the agent's commits")(err);
        }
      }
      try {
        const status = await workspaces.status(checkout);
        for (const f of status.stat.files)
          files.push({
            path: f.path,
            status: f.status === "A" ? "added" : f.status === "D" ? "deleted" : "modified",
            additions: f.ins,
            deletions: f.del,
            hidden: f.hidden,
          });
        additions = status.stat.ins;
        deletions = status.stat.del;
        tipSha = status.tipSha;
        changes = !status.clean
          ? "uncommitted"
          : a.session.changes === "pr_open"
            ? "pr_open"
            : status.appCommits > 0
              ? "committed"
              : "none";
      } catch (err) {
        fail("could not read the checkout's status")(err);
      }
    }
    // The extra folders, under the same lease: fold the agent's commits, record what changed.
    for (const x of a.workdir?.extras ?? []) {
      try {
        if (commitsAtRunEnd(a.computer) === "adopt")
          await adoptAtEnd(a, x.checkout, x.workspace.name, x.workspace.id);
        else await workspaces.foldAgentCommits(x.checkout);
        const st = await workspaces.status(x.checkout);
        const row = await getSessionWorkspace(space, a.session.id, x.workspace.id);
        await updateSessionWorkspace(space, a.session.id, x.workspace.id, {
          tipSha: st.tipSha,
          changes: !st.clean
            ? "uncommitted"
            : row?.changes === "pr_open"
              ? "pr_open"
              : st.appCommits > 0
                ? "committed"
                : "none",
        });
      } catch (err) {
        fail(`could not read the extra folder ${x.workspace.name}`)(err);
      }
    }
    if (a.workdir && a.workdir.memoryDir !== null) {
      const memoryDir = a.workdir.memoryDir;
      // Only what this run could write (review S2): its agent's folder and the space's shared one.
      // Another agent's edits wait for its own run's commit. A shared edit two runs make at once
      // lands in the commit of whichever ends first.
      const knowledgeDir = a.workdir.knowledgeDir;
      await workspaces
        .commitMemory({
          root: spaces.paths(a.rt).memoryRoot,
          message: `Memory after run ${run.id}`,
          folders: [path.basename(memoryDir), ...(knowledgeDir ? [path.basename(knowledgeDir)] : [])],
        })
        .then((m) => recordRunMemory(space, run.id, memoryDir, m))
        .catch(fail("could not commit agent memory"));
    }

    c.ops.closeMessage(a);
    c.ops.emitUsage(a, true);
    const snap = a.estimator?.snapshot() ?? null;
    const meter = a.meter?.state() ?? null;
    // Redacted whole, then cut: a cut first can split a secret so its shape no longer matches.
    const answer = clip(redactor.redact((a.resultText ?? a.lastText ?? "").trim()), MAX_ANSWER);
    const summary = clip(answer, MAX_SUMMARY);
    // The row keeps the whole answer beside the summary only when the summary is clipped from it.
    const clipped = summary !== answer;
    const error = e.error ? clip(redactor.redact(e.error), MAX_ERROR) : undefined;
    const report: FinalReport = redactor.redactJson({
      state: e.state,
      endReason: e.endReason,
      summary: e.state === "succeeded" || summary ? summary : (error ?? ""),
      files,
      additions,
      deletions,
      costMicrousd: meter?.spentMicrousd ?? 0,
      estimated: snap?.estimated ?? false,
      turns: a.turns,
      durationMs: Date.now() - a.startedAt,
    });
    const chatBound = c.ops.chatBoundReached(a);
    // Without a thread to compact (or a harness the engine does not compact for), the session
    // forgets the chat: its next run starts fresh and carries the record of the turns.
    if (chatBound && (!a.threadId || a.harness?.capabilities.compaction !== "engine"))
      await c.ops.forgetConversation(a).catch(fail("could not forget a full chat"));
    c.state.hooks.beforeEnd?.({
      space,
      session: a.session,
      threadId: a.threadId,
      origin: a.origin,
      harness: a.harness,
      contextTokens: a.contextTokens,
      contextLimitTokens: a.contextLimit,
      chatBound,
      end: e,
    });
    a.log.finish(report, {
      type: "run.status",
      status: e.state,
      ...(e.endReason ? { endReason: e.endReason } : {}),
      ...(error ? { error } : {}),
    });
    await a.log.flush().catch(fail("could not flush the run's events"));

    await c.ops.checkpoint(a).catch(fail("cost checkpoint failed"));
    const finalRun = await (async () => {
      const row = await finishRun(space, run.id, {
        status: e.state as Exclude<RunState, "queued" | "running">,
        endReason: e.endReason,
        errorMessage: error ?? null,
        report: clipped ? { ...report, answer } : report,
      });
      if (changes !== undefined || tipSha !== undefined)
        await updateSession(space, a.session.id, {
          ...(changes !== undefined ? { changes } : {}),
          ...(tipSha !== undefined ? { tipSha } : {}),
        });
      await touchSession(space, a.session.id);
      if (a.threadId) {
        const preview = firstLine(report.summary || error || "");
        await recordThreadActivity(space, a.threadId, {
          ...(preview ? { preview } : {}),
          unread: true,
        });
      }
      return row ?? (await getRun(space, run.id)) ?? run;
    })().catch((err: unknown) => {
      fail("could not store the run's end")(err);
      return run;
    });
    // The work watcher reads the branch and its pull request now, not at the next round (design
    // 8.4), after the new tip is saved above so it reads the adopted commits (review m4). Not
    // awaited: GitHub's answer does not hold the run's end.
    if (checkout && !shared && commitsAtRunEnd(a.computer) === "adopt")
      deps.services
        .maybe(WorkWatcherService)
        ?.observe(space, a.session.id)
        .catch(fail("the work watcher could not read the chat's work"));
    // Untrusted: the session takes no second run, and a read checkout goes now. An edit checkout
    // stays for the caller's checks and `publishFix` (design §6.9); discarding it removes it.
    const pinned = a.internal.untrusted?.pinned ?? null;
    if (pinned)
      await updateSession(space, a.session.id, {
        endedAt: new Date(),
        ...(pinned.mode === "read" ? { checkoutPath: null, changes: "none" as const } : {}),
      }).catch(fail("could not close an untrusted run's session"));
    const session =
      (await getSession(space, a.session.id).catch((err: unknown) => {
        fail("could not reread the run's session")(err);
        return null;
      })) ?? a.session;

    a.mainLease = null;
    a.lease?.();
    if (pinned?.mode === "read")
      await workdirs
        .removePinned(a.rt, pinned, false)
        .catch(fail("could not remove an untrusted run's checkout"));
    if (pinned && config.isolation === "users") {
      // What the run user wrote there goes as that user; then the host's own folder.
      await c.ops.removeUntrustedHome(run.id, a.rt.runAs).catch(
        fail("could not remove an untrusted run's HOME"),
      );
    }
    if (a.workdir)
      await redactor
        .refreshDotenv(a.workdir.path)
        .catch(fail("could not read the folder's .env files for the redactor"));
    if (a.runDir)
      await removeRunDir(
        a.runDir,
        a.rt.runAs,
        config.isolation === "users",
        c.ops.runDirOps(run.id),
      );
    hub.close(run.id);
    active.delete(run.id);
    if (bySession.get(a.session.id) === run.id) bySession.delete(a.session.id);

    const outcome: RunOutcome = {
      ...outcomeOf(finalRun, session),
      state: e.state,
      endReason: e.endReason,
      summary: report.summary,
      answer: clipped ? answer : report.summary,
    };
    await presence.refresh(space, a.threadId);
    events.emit("run.finished", {
      spaceId: space.id,
      sessionId: a.session.id,
      threadId: a.threadId,
      runId: run.id,
      state: e.state,
      endReason: e.endReason,
    });
    events.emit("session.changed", {
      spaceId: space.id,
      sessionId: a.session.id,
      threadId: a.threadId,
    });
    a.done.resolve(outcome);
    const info: FinishedRun = {
      space,
      run: finalRun,
      session,
      threadId: a.threadId,
      origin: a.origin,
      outcome,
      harness: a.harness,
      contextTokens: a.contextTokens,
      contextLimitTokens: a.contextLimit,
      chatBound,
    };
    for (const fn of [...finished])
      tasks.spawn(async () => {
        await fn(info);
      }, fail("a run-finished listener failed"));
  }

  return { finalize };
}
