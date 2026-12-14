// A session's conversation in words: the engine's own summary of it, the record of its turns, the
// hand-over note (CHAT-6), and a short ask of the session's own agent.
import { randomUUID } from "node:crypto";

import { clip } from "@polvo/base";
import { harnessEventSchema, summaryRequest } from "@polvo/kernel";
import { createRunWatchdog } from "@polvo/kernel/harness";
import type { RunRequest, SpaceRef } from "@polvo/kernel";
import type { FolderGuard } from "@polvo/workspaces";
import {
  getAgent,
  getSession,
  lastContextTokens,
  listSessionMessages,
  listSessionRuns,
  updateSession,
} from "@polvo/db";
import type { Message, Run, Session } from "@polvo/db";

import { billingOf, createCostEstimator, isSubscription } from "../budget/index.js";
import { EngineError } from "../core/errors.js";
import { raceTimeout } from "../core/util.js";
import type { AskFolderLeft } from "../sessions/writeup.js";
import {
  AUXILIARY_INPUT_MAX,
  CLIPPED_TRANSCRIPT_MAX,
  auxiliarySummary,
  guessedTokens,
  summaryPromptFor,
  workspaceStateBlock,
} from "./compact.js";
import { MAX_COMPACTION_SUMMARY, priorCostOf } from "./ctx.js";
import type { RunCtx, RunOps } from "./ctx.js";
import { TAIL_OLDER_ITEM_MAX, recordBody, recordItems } from "./record.js";
import { removeRunDir } from "./run-dir.js";
import type { SessionSummary } from "./types.js";

/** The characters of what was said in a session: its sent messages and its runs' answers. */
export function transcriptChars(
  messages: readonly Pick<Message, "text" | "status">[],
  runs: readonly Pick<Run, "report">[],
): number {
  let n = 0;
  for (const m of messages) if (m.status === "sent") n += m.text.length;
  for (const r of runs) {
    const report: { answer?: unknown; summary?: unknown } | null =
      typeof r.report === "object" ? r.report : null;
    const text = typeof report?.answer === "string" ? report.answer : report?.summary;
    if (typeof text === "string") n += text.length;
  }
  return n;
}

/**
 * The newest whole turns of a record (`recordItems` lines, oldest first) that fit in `max`
 * characters, oldest first, and how many older lines were left out. A turn is what was asked and
 * the answers after it; one is never split, but for the newest when it alone is over `max`, which
 * is then clipped.
 */
export function wholeTurns(lines: readonly string[], max: number): { lines: string[]; dropped: number } {
  const turns: string[][] = [];
  for (const line of lines) {
    const answer = line.startsWith("You: ");
    const last = turns.at(-1);
    // A new turn starts at what was asked after an answer (or at the first line).
    if (!last || (!answer && last.at(-1)!.startsWith("You: "))) turns.push([line]);
    else last.push(line);
  }
  let first = turns.length;
  let room = max;
  while (first > 0) {
    const cost = turns[first - 1]!.reduce((n, l) => n + l.length + 1, 0);
    if (cost > room) break;
    room -= cost;
    first -= 1;
  }
  const dropped = (end: number) => turns.slice(0, end).reduce((n, t) => n + t.length, 0);
  // Not even the newest turn fits: it alone, clipped.
  if (first === turns.length && turns.length > 0)
    return { lines: [clip(turns.at(-1)!.join("\n"), max)], dropped: dropped(turns.length - 1) };
  return { lines: turns.slice(first).flat(), dropped: dropped(first) };
}

export function createSummaryOps(
  c: RunCtx,
): Pick<RunOps, "conversationRecord" | "summarize" | "handOver" | "askSession"> {
  const { r, deps, envGuard } = c;
  const { spaces, workdirs } = r;
  const { config, redactor, budget, workspaces } = deps;

  /** Agent names by id, for messages another agent posted (a helper's report in its lead's chat). */
  async function agentNamesOf(space: SpaceRef, messages: readonly Message[]) {
    const names = new Map<string, string>();
    for (const m of messages) {
      if (m.authorKind !== "agent" || !m.authorRef || names.has(m.authorRef)) continue;
      const agent = await getAgent(space, m.authorRef);
      if (agent) names.set(agent.id, agent.name);
    }
    return names;
  }

  /**
   * The ladder's last rung: the earlier note, then the newest whole turns, redacted, at most
   * `CLIPPED_TRANSCRIPT_MAX`, with a line that says no model summary could be made.
   */
  async function clippedTranscript(
    space: SpaceRef,
    session: Session,
    said: { messages: Message[]; runs: Run[] },
  ): Promise<string> {
    const earlier = session.summary?.trim()
      ? `It started from this earlier note:\n${clip(redactor.redact(session.summary.trim()), 4_000)}\n\n`
      : "";
    const lines = recordItems({
      ...said,
      currentRunId: null,
      itemMax: TAIL_OLDER_ITEM_MAX,
      agentNames: await agentNamesOf(space, said.messages),
      redact: (s) => redactor.redact(s),
    });
    const intro = "A model summary could not be made. What was said, oldest first";
    const kept = wholeTurns(lines, CLIPPED_TRANSCRIPT_MAX - earlier.length - intro.length - 60);
    const left = kept.dropped > 0 ? ` (${kept.dropped} earlier items left out)` : "";
    return [
      `${earlier}${intro}${left}:`,
      ...(kept.lines.length > 0 ? kept.lines : ["(nothing recorded)"]),
    ].join("\n");
  }

  /**
   * The session's earlier turns as a record body (`recordBody`), redacted, for a run that starts a
   * fresh harness conversation. `currentRunId` and what came after it are left out. Null when the
   * session has nothing before it.
   */
  async function conversationRecord(
    space: SpaceRef,
    sessionId: string,
    currentRunId: string | null,
  ): Promise<string | null> {
    const messages = await listSessionMessages(space, sessionId);
    const runs = await listSessionRuns(space, sessionId);
    if (!runs.some((x) => x.id !== currentRunId)) return null;
    return recordBody(
      recordItems({
        messages,
        runs,
        currentRunId,
        agentNames: await agentNamesOf(space, messages),
        redact: (s) => redactor.redact(s),
      }),
    );
  }

  /**
   * The engine's note of a session's conversation (#554), sized to it: `tokensBefore` when the
   * caller read it, else guessed from what was said. Three rungs, the first that gives a note:
   * 1. `harness`: the session's own conversation is asked (`askSession`), behind the folder guard
   *    for a harness that writes unasked.
   * 2. `auxiliary`: a fresh run of its harness in an empty folder, given the earlier note and the
   *    turns (`auxiliarySummary`). Never after a guarded ask left its folder unproven.
   * 3. `transcript_clip`: the earlier note and the newest whole turns (`clippedTranscript`).
   * The host's workspace state follows the note. Below the first rung, `fallbackReason` says why.
   */
  async function summarize(
    space: SpaceRef,
    sessionId: string,
    opts: { tokensBefore?: number | null } = {},
  ): Promise<SessionSummary> {
    const session = await getSession(space, sessionId);
    if (!session) throw new EngineError("not_found", "That session does not exist.");
    const agent = session.agentId ? await getAgent(space, session.agentId) : null;
    const harness = session.harness ? deps.registry(space.id).harness(session.harness) : undefined;
    const said = {
      messages: await listSessionMessages(space, sessionId),
      runs: await listSessionRuns(space, sessionId),
    };
    const earlier = session.summary?.trim() ?? "";
    const preTokens =
      opts.tokensBefore ?? guessedTokens(transcriptChars(said.messages, said.runs) + earlier.length);
    const prompt = summaryPromptFor(preTokens, earlier !== "");
    const state = agent ? await workspaceStateBlock(c, space, session, agent) : "";
    // The note, then the state, whole within the bound. Redacted whole, then clipped: a clip could
    // cut a secret into a piece the redactor misses.
    const withState = (note: string): string => {
      const body = clip(redactor.redact(note), MAX_COMPACTION_SUMMARY - (state ? state.length + 2 : 0));
      return state ? `${body}\n\n${state}` : body;
    };

    // Rung 1. Its reasons for not asking are askSession's own, read here to say which.
    let reason: string;
    let folderLeft = false;
    if (!harness || !agent) reason = "its harness or agent is gone";
    else if (!harness.capabilities.resume) reason = "the session could not be resumed";
    else if (!session.conversationId) reason = "there was no conversation to resume";
    else if (harness.capabilities.unaskedWrites === true && !session.workspaceId)
      reason = "a scratch folder cannot be guarded";
    else {
      const asked = await askSession(space, sessionId, {
        prompt,
        ref: `summary:${sessionId}`,
        guard: "folder-unchanged",
      });
      if (typeof asked === "string" && asked.trim())
        return { summary: withState(asked), source: "harness", fallbackReason: null };
      folderLeft = asked !== null && typeof asked === "object";
      reason = folderLeft ? "the folder could not be checked" : "the session gave no summary";
    }

    // Rung 2.
    if (harness && agent && !folderLeft) {
      const lead = earlier
        ? `The note this conversation started from:\n${redactor.redact(earlier)}\n\n`
        : "";
      const record = recordBody(
        recordItems({
          ...said,
          currentRunId: null,
          agentNames: await agentNamesOf(space, said.messages),
          redact: (x) => redactor.redact(x),
        }),
        Math.max(4_000, AUXILIARY_INPUT_MAX - lead.length - 40),
      );
      const input = clip(`${lead}What was said, oldest first:\n${record ?? "(nothing recorded)"}`, AUXILIARY_INPUT_MAX);
      const aux = await auxiliarySummary(c, { space, session, agent, harness, prompt, input });
      if ("text" in aux)
        return {
          summary: withState(aux.text),
          source: "auxiliary",
          fallbackReason: `used an auxiliary summary (${reason})`,
        };
      reason = aux.reason;
    }

    // Rung 3.
    return {
      summary: withState(await clippedTranscript(space, session, said)),
      source: "transcript_clip",
      fallbackReason: `model summary failed (${reason}); used clipped transcript`,
    };
  }

  async function handOver(
    space: SpaceRef,
    sessionId: string,
    o: { askMs?: number },
  ): Promise<string | null> {
    const session = await getSession(space, sessionId);
    // Redacted again: a credential added since the note was stored is masked too.
    const earlier = session?.summary?.trim()
      ? clip(redactor.redact(session.summary.trim()), MAX_COMPACTION_SUMMARY)
      : "";
    if (o.askMs !== undefined && session) {
      // Sized to the conversation, as a compaction's note is.
      const known = await lastContextTokens(space, sessionId).catch(() => null); // ignore: guessed below
      const tokens =
        known ??
        guessedTokens(
          transcriptChars(
            await listSessionMessages(space, sessionId),
            await listSessionRuns(space, sessionId),
          ) + earlier.length,
        );
      const harness = session.harness ? deps.registry(space.id).harness(session.harness) : undefined;
      // A fork, so the old conversation is left as it was. A harness that writes unasked is asked
      // behind the folder guard, on a fork where it can fork, else in the conversation the owner is
      // leaving. The ask caps its own run at `askMs`; the race also covers what comes before the
      // run (budget, folder) and a harness that does not stop when told. A late answer is dropped.
      const ask = askSession(space, sessionId, {
        prompt: summaryPromptFor(tokens, earlier !== ""),
        ref: `handover:${sessionId}`,
        fork: harness?.capabilities.unaskedWrites === true ? "prefer" : true,
        timeoutMs: o.askMs,
        guard: "folder-unchanged",
      }).catch(() => null); // ignore: askSession logs its own failure; the record is the fallback
      const asked = await raceTimeout(ask, o.askMs, null);
      // A guarded ask whose folder was left unproven (`AskFolderLeft`) gives no note.
      const text = typeof asked === "string" ? asked : null;
      const note = text ? clip(redactor.redact(text), MAX_COMPACTION_SUMMARY) : "";
      if (note) return note;
    }
    // No answer (no resume, no fork, no budget, too slow, failed): the record of the turns, the
    // same one a harness without resume is given, after the note this session itself started from.
    const record = await conversationRecord(space, sessionId, null);
    if (!record) return earlier || null;
    return earlier
      ? `It started from this earlier note:\n${earlier}\n\nWhat was said after it, oldest first:\n${record}`
      : `What was said, oldest first:\n${record}`;
  }

  /**
   * After a guarded ask, under its run lock: `same` when its folder is as it was before; else the
   * answer is not used and the folder is put back (`restored`), or, when that cannot be done or
   * proven, left as it is (`left`), with a warning that names the guard's copy of the files before.
   */
  async function checkFolder(
    log: RunCtx["log"],
    guard: FolderGuard,
    sessionId: string,
    ref: string,
  ): Promise<"same" | "restored" | "left"> {
    let changed: string[];
    try {
      changed = await guard.changed();
    } catch (err) {
      log.warn(
        { sessionId, ref, err, kept: guard.dir },
        "could not check the folder after a short ask: its answer is not used and the folder is left as it is",
      );
      return "left";
    }
    if (changed.length === 0) return "same";
    try {
      await guard.restore();
      log.warn(
        { sessionId, ref, files: changed.slice(0, 20) },
        "a short ask changed files in its folder: its answer is not used and the files were put back",
      );
      return "restored";
    } catch (err) {
      log.warn(
        { sessionId, ref, err, files: changed.slice(0, 20), kept: guard.dir },
        "a short ask changed files in its folder and polvo could not put them back: its answer is not used and the folder is left as it is",
      );
      return "left";
    }
  }

  /**
   * One short resumed run of the session's own conversation that answers `prompt` (no tools, no
   * edits, read permission). Null when it cannot be asked (no resumable harness or conversation,
   * no budget, a run holds the folder) or the run failed; the caller has its own fallback.
   *
   * `fork: true` (review M4): the run continues a copy of the conversation, so the ask and its
   * answer never show up in the agent's next real turn. A harness that cannot fork is not asked.
   * A fork with read permission changes nothing, so it does not take the folder's run lock: an
   * owner message sent meanwhile starts at once.
   *
   * `fork: "prefer"` (a writeup): a fork where the harness can fork, else a resume of the real
   * conversation, which then keeps the ask and its answer as a turn the agent sees later (never a
   * chat turn in the app: the ask writes no run or message). Without `fork` (or with "prefer" on a
   * harness that cannot fork) the run takes the folder's run lock and stores the conversation id
   * the harness reports, as a turn does. With "prefer" it is not asked at all while a run holds or
   * waits for the folder, so it never queues behind a run.
   *
   * `timeoutMs` caps the run and, with it, the wait for its end.
   *
   * A harness that changes files without asking (`capabilities.unaskedWrites`, Antigravity) cannot
   * be held read-only: it is asked only with `guard: "folder-unchanged"` (a writeup), and only in a
   * session checkout. The run then has edit permission and stays a summary run, so the adapter
   * refuses its every request without a card (commands, writes outside the folder, tools); what it
   * writes in its folder unasked is caught by comparing the folder before and after, under the run
   * lock, never while a run holds or waits for the folder. A changed folder discards the answer
   * and is put back (`FolderGuard.restore`, only the paths the ask changed); when that cannot be
   * done or proven, the folder is left as it is, the guard's copy of the files before is kept
   * and a warning names it, and the ask gives `AskFolderLeft` (not null): the writeup's caller
   * refuses to commit or send on it.
   */
  async function askSession(
    space: SpaceRef,
    sessionId: string,
    o: {
      prompt: string;
      ref: string;
      fork?: boolean | "prefer";
      timeoutMs?: number;
      guard?: "folder-unchanged";
    },
  ): Promise<string | null | AskFolderLeft> {
    const log = c.log.child({ spaceId: space.id });
    const rt = await spaces.resolve(space);
    const session = await getSession(space, sessionId);
    if (!session) throw new EngineError("not_found", "That session does not exist.");
    const harness = session.harness ? deps.registry(space.id).harness(session.harness) : undefined;
    const agent = session.agentId ? await getAgent(space, session.agentId) : null;
    if (!harness || !agent || !harness.capabilities.resume || !session.conversationId) return null;
    if (o.fork === true && !harness.capabilities.fork) return null;
    // It cannot be held read-only: only a guarded ask is made (no summary, no hand-over).
    const guarded = harness.capabilities.unaskedWrites === true;
    if (guarded && o.guard !== "folder-unchanged") return null;
    const fork = o.fork === true || (o.fork === "prefer" && harness.capabilities.fork === true);

    const runId = randomUUID();
    let lease: (() => void) | null = null;
    let closeNetwork = () => {};
    let runDir: string | null = null;
    // Review N1: the ask's claim on its space goes once its process has ended, not before.
    let exited: Promise<unknown> | null = null;
    let guard: FolderGuard | null = null;
    // Kept when the folder was not proven as it was: it holds the files from before the ask.
    let keepGuard = false;
    const left = (): AskFolderLeft => ({ folderLeft: true, harness: harness.name });
    try {
      const billing = billingOf(harness);
      const plan = await budget.planRun(space, { agentId: agent.id, billing: billing.mode });
      if (!plan.ok) return null;
      // Review N2: counted before its folder is touched as the run user; released in `finally`.
      await envGuard.enter(space.id, runId, rt.runAs);
      const workdir = await workdirs.ensure(space, rt, session, agent);
      if (guarded && !workdir.checkout) {
        log.debug({ sessionId, ref: o.ref }, "a short ask was not started: a scratch folder has no guard");
        return null;
      }
      if (!fork || guarded) {
        // A preferred fork that falls back never waits for a run: the caller has its own fallback.
        // No await between the check and `acquireRun`, which counts this ask as running at once.
        if ((o.fork === "prefer" || guarded) && workspaces.isRunning(workdir.path)) {
          log.debug(
            { sessionId, ref: o.ref },
            "a short ask was not started: a run holds the folder",
          );
          return null;
        }
        lease = await workspaces.acquireRun(workdir.path);
      }
      if (guarded) {
        try {
          guard = await workspaces.guardFolder(workdir.checkout!);
        } catch (err) {
          log.warn(
            { sessionId, ref: o.ref, err },
            "a short ask was not started: polvo could not take the folder's state before it",
          );
          return null;
        }
      }
      // The CLI reports the conversation's cumulative cost; what the session's runs cost is not
      // this ask's.
      const prior = await listSessionRuns(space, session.id);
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
        // The caller has its own fallback; there is no chat line to write for an ask.
        log.warn(
          { sessionId, ref: o.ref, refused: built.refused },
          "a short ask was not started: a run in this space works without asking, or did and was not swept",
        );
        return null;
      }
      const asked = summaryRequest(built.req);
      const cap = (ms: number) => (o.timeoutMs ? Math.min(ms, o.timeoutMs) : ms);
      const req: RunRequest = {
        ...asked,
        prompt: o.prompt,
        // Still a summary run: the adapter refuses every request it makes (no card, no command).
        ...(guarded ? { permission: "edit" as const } : {}),
        ...(fork ? { fork: true } : {}),
        limits: {
          ...asked.limits,
          timeoutMs: cap(asked.limits.timeoutMs),
          idleTimeoutMs: cap(asked.limits.idleTimeoutMs),
        },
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
      const watchdog = createRunWatchdog(
        { timeoutMs: req.limits.timeoutMs, idleTimeoutMs: req.limits.idleTimeoutMs },
        // The child is stopping or gone; the ask ends on its own exit.
        () => void handle.cancel(config.limits.killGraceMs).catch(() => undefined), // ignore: as said
      );
      let text: string | null = null;
      // The conversation a run of the real conversation continues in (a fork's copy is never kept).
      let conversation: string | null = null;
      const consume = (async () => {
        for await (const raw of handle.events) {
          const parsed = harnessEventSchema.safeParse(raw);
          if (!parsed.success) continue;
          watchdog.touch();
          const ev = parsed.data;
          estimator.observe(ev);
          if (ev.kind === "result" && ev.ok) text = ev.text;
          if (ev.kind === "conversation" && !fork) conversation = ev.id;
        }
        await handle.exit;
        return true;
      })();
      exited = consume;
      try {
        // A capped ask also stops waiting for a harness that ignores its cancel, so the network
        // grant and the run folder are given up below and not held for as long as it hangs.
        const ended = o.timeoutMs
          ? await raceTimeout(consume, o.timeoutMs + config.limits.killGraceMs, false)
          : await consume;
        if (!ended) {
          log.warn({ sessionId, ref: o.ref }, "a short ask did not stop when told; left behind");
          // Its folder cannot be checked while it may still write there.
          if (guard) {
            keepGuard = true;
            log.warn(
              { sessionId, ref: o.ref, kept: guard.dir },
              "a short ask's folder was not checked: it is left as it is",
            );
            return left();
          }
          return null;
        }
      } finally {
        watchdog.stop();
        // Stored as a turn stores it: the next turn resumes where this ask left the conversation.
        if (conversation !== null && conversation !== session.conversationId)
          await updateSession(space, sessionId, { conversationId: conversation }).catch(
            (err: unknown) => log.error({ err, sessionId }, "could not store the conversation id"),
          );
      }
      const snap = estimator.snapshot();
      // A subscription bills nothing per token: there is nothing to record.
      if (snap.costMicrousd > 0 && !isSubscription(billing))
        await budget.record(space, {
          kind: "assist",
          microusd: snap.costMicrousd,
          estimated: snap.estimated,
          ref: o.ref,
          agentId: agent.id,
        });
      const answer = (text ?? "").trim() || null;
      if (guard) {
        const folder = await checkFolder(log, guard, sessionId, o.ref);
        if (folder === "left") {
          keepGuard = true;
          return left();
        }
        if (folder !== "same") return null;
      }
      return answer;
    } catch (err) {
      log.warn({ sessionId, ref: o.ref, err }, "a short ask run failed");
      // A process that started may have written: its folder is checked as after any ask.
      if (guard && exited) {
        await exited.catch(() => undefined); // ignore: the ask's failure is logged above
        keepGuard = (await checkFolder(log, guard, sessionId, o.ref)) === "left";
        if (keepGuard) return left();
      }
      return null;
    } finally {
      closeNetwork();
      if (guard && !keepGuard)
        await guard.close().catch((err: unknown) =>
          log.warn({ sessionId, err }, "could not remove the folder guard's copy"),
        );
      lease?.();
      try {
        if (runDir)
          await removeRunDir(
            runDir,
            rt.runAs,
            config.isolation === "users",
            {
              ...c.ops.runDirOps(runId),
              left: (name, code) => log.warn({ runId, name, code }, "a run folder entry could not be removed"),
            },
          );
      } finally {
        // After the run folder is gone (removed as the run user): the space's last run releasing
        // sweeps that user (review N2).
        const release = () => envGuard.release(space.id, runId);
        if (exited) void exited.then(release, release);
        else release();
      }
    }
  }

  return { conversationRecord, summarize, handOver, askSession };
}
