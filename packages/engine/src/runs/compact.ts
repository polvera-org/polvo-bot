// Compacting a session's conversation (#498). `compactNative` asks the harness to compact its own
// conversation in place (`manualCompact`). `summarize` is the engine's way when that cannot be
// done: the hand-over note, sized to the conversation, in three tries (the session's own
// harness, a fresh run in an empty folder, the clipped turns), with the checkout's state
// appended by the host. Which try gave the note, and why not the first, travels with it.
import { randomUUID } from "node:crypto";
import { chown, mkdir } from "node:fs/promises";
import path from "node:path";

import { clip } from "@polvo/base";
import { buildSummaryPrompt, harnessEventSchema, summaryRequest } from "@polvo/kernel";
import { createRunWatchdog } from "@polvo/kernel/harness";
import type { Harness, RunRequest, SpaceRef } from "@polvo/kernel";
import {
  getAgent,
  getSession,
  lastContextTokens,
  listSessionMessages,
  listSessionRuns,
} from "@polvo/db";
import type { Agent, Session } from "@polvo/db";

import { billingOf, createCostEstimator, isSubscription } from "../budget/index.js";
import { EngineError } from "../core/errors.js";
import { selectedFolders } from "../sessions/folders-of.js";
import { checkoutRefOf } from "../sessions/workdir.js";
import type { Workdir } from "../sessions/workdir.js";
import type { RunCtx, RunOps } from "./ctx.js";
import { boundTailTurns, tailTurns } from "./record.js";
import { removeRunDir } from "./run-dir.js";
import type { NativeCompaction, SessionSummary } from "./types.js";

/** What a compaction or hand-over note may hold, in characters (a `FinalReport.summary` stays at 8000). */
export const MAX_COMPACTION_SUMMARY = 32_000;
/** What the host's own state block may take of it. */
export const WORKSPACE_STATE_MAX = 4_000;
/** The transcript an auxiliary summary run is given. */
export const AUXILIARY_INPUT_MAX = 64_000;
/** The clipped transcript, when no model summary could be had. */
export const CLIPPED_TRANSCRIPT_MAX = 16_000;
/** Files the state block names; the rest are counted. */
const STATE_FILES_MAX = 40;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * How much the note may say: 4% of the conversation's tokens, between 800 and 6000, in words at
 * 0.65 to 0.85 of a token each. `preTokens`: what the harness last reported, else the transcript
 * over four, at least 20k.
 */
export function summaryBudget(preTokens: number): {
  targetTokens: number;
  targetWordsLow: number;
  targetWordsHigh: number;
} {
  const targetTokens = clamp(Math.round(preTokens * 0.04), 800, 6_000);
  return {
    targetTokens,
    targetWordsLow: Math.round(targetTokens * 0.65),
    targetWordsHigh: Math.round(targetTokens * 0.85),
  };
}

/** The prompt that asks for the note, sized to a conversation of `preTokens`. */
export function summaryPromptFor(preTokens: number, hasEarlierSummary: boolean): string {
  const { targetWordsLow, targetWordsHigh } = summaryBudget(preTokens);
  return buildSummaryPrompt({ targetWordsLow, targetWordsHigh, hasEarlierSummary });
}

/** A conversation's tokens when the harness never said: its text over four, at least 20k. */
export const guessedTokens = (chars: number): number => Math.max(20_000, Math.ceil(chars / 4));

const NOTHING_TO_COMPACT = /nothing to compact/i;

export function createCompactOps(c: RunCtx): Pick<RunOps, "compactNative" | "summarize"> {
  const { r, deps, log, envGuard } = c;
  const { spaces } = r;
  const { config, redactor, budget, workspaces } = deps;

  /** The checkout's state as the host knows it: not the model's word. Redacted, at most 4000 characters. */
  async function workspaceStateBlock(
    space: SpaceRef,
    session: Session,
    agent: Pick<Agent, "id" | "defaultWorkspaceId">,
  ): Promise<string> {
    const lines = ["Workspace state, read by Polvo when this note was made:"];
    try {
      const rt = await spaces.resolve(space);
      const folders = await selectedFolders(space, session, agent);
      const main = folders.find((f) => f.primary);
      if (!main) lines.push("- Working in a scratch folder, with no workspace.");
      else {
        const branch = main.checkout?.branch ? ` on branch ${main.checkout.branch}` : "";
        const base = main.baseBranch ? `, targeting ${main.baseBranch}` : "";
        lines.push(
          `- Workspace ${main.workspace.name}${branch}${base}; changes: ${main.checkout?.changes ?? "none yet"}.`,
        );
        const ref = checkoutRefOf(spaces, rt, session);
        const st = ref
          ? await workspaces.status(ref).catch((err: unknown) => {
              log.warn({ sessionId: session.id, err }, "no checkout state for a summary");
              return null;
            })
          : null;
        if (st && st.stat.files.length > 0) {
          const shown = st.stat.files.filter((f) => !f.hidden).map((f) => f.path);
          const hidden = st.stat.files.length - shown.length;
          const named = shown.slice(0, STATE_FILES_MAX);
          const more = shown.length - named.length;
          lines.push(
            `- Uncommitted files (${st.stat.files.length}): ${named.join(", ")}${more > 0 ? `, and ${more} more` : ""}${hidden > 0 ? `${named.length ? "; " : ""}${hidden} sensitive ${hidden === 1 ? "file" : "files"} not named` : ""}.`,
          );
        } else if (st) lines.push("- No uncommitted files.");
      }
      for (const f of folders.filter((x) => !x.primary))
        lines.push(
          `- Also in ${f.workspace.name}${f.checkout?.branch ? ` on branch ${f.checkout.branch}` : ""}; changes: ${f.checkout?.changes ?? "none yet"}.`,
        );
      const runs = await listSessionRuns(space, session.id);
      const bad = runs.filter((x) => x.status !== "succeeded" && x.status !== "queued" && x.status !== "running").at(-1);
      if (bad)
        lines.push(
          `- The last run that did not succeed: ${[bad.status.replace(/_/g, " "), bad.endReason].filter(Boolean).join(", ")}.`,
        );
    } catch (err) {
      log.warn({ sessionId: session.id, err }, "could not read the workspace state for a summary");
      return "";
    }
    return clip(redactor.redact(lines.join("\n")), WORKSPACE_STATE_MAX);
  }

  /** The note with the host's state after it, whole within `MAX_COMPACTION_SUMMARY`. */
  const withState = (note: string, state: string): string => {
    const room = MAX_COMPACTION_SUMMARY - (state ? state.length + 2 : 0);
    // Redacted whole, then clipped: a clip could cut a secret into a piece the redactor misses.
    const body = clip(redactor.redact(note), room);
    return state ? `${body}\n\n${state}` : body;
  };

  /** The tier 3 note: the newest complete turns, as many as fit. */
  async function clippedTranscript(space: SpaceRef, session: Session): Promise<string> {
    const messages = await listSessionMessages(space, session.id);
    const runs = await listSessionRuns(space, session.id);
    const earlier = session.summary?.trim()
      ? [`Note this conversation started from:\n${clip(session.summary.trim(), 4_000)}`]
      : [];
    const { lines, dropped } = boundTailTurns(tailTurns({ messages, runs }), {
      maxTurns: 40,
      maxChars: CLIPPED_TRANSCRIPT_MAX - 4_200,
      redact: (s) => redactor.redact(s),
    });
    return [
      ...earlier,
      "A model summary could not be made. What was said, oldest first" +
        (dropped > 0 ? ` (${dropped} older turns left out)` : "") +
        ":",
      ...(lines.length > 0 ? lines : ["(nothing recorded)"]),
    ].join("\n");
  }

  /**
   * Tier 2: a fresh run of the session's harness in an empty folder of the run's own: no tools,
   * no network, no memory, nothing of the checkout. It is given the prompt, the earlier note and
   * the redacted turns, and answers with the note.
   */
  async function auxiliarySummary(o: {
    space: SpaceRef;
    session: Session;
    agent: Agent;
    harness: Harness;
    prompt: string;
    input: string;
  }): Promise<{ text: string } | { reason: string }> {
    const { space, session, agent, harness, prompt, input } = o;
    const rt = await spaces.resolve(space);
    const runId = randomUUID();
    const ref = `summary:${session.id}`;
    let closeNetwork = () => {};
    let runDir: string | null = null;
    let exited: Promise<unknown> | null = null;
    try {
      const billing = billingOf(harness);
      const plan = await budget.planRun(space, { agentId: agent.id, billing: billing.mode });
      if (!plan.ok) return { reason: "there is no budget left for it" };
      await envGuard.enter(space.id, runId, rt.runAs);
      const cwd = path.join(spaces.paths(rt).runDir(runId), "summary-cwd");
      const workdir: Workdir = {
        path: cwd,
        checkout: null,
        workspace: null,
        session,
        memoryDir: null,
        knowledgeDir: null,
        created: false,
        extras: [],
        skipped: [],
      };
      const built = await c.ops.buildRequest(
        { space, rt, session: { ...session, conversationId: null }, agent },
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
          priorCostMicrousd: 0,
          summary: true,
        },
      );
      closeNetwork = built.closeNetwork;
      runDir = built.req.runDir;
      if (built.refused) return { reason: "a run in this space works without asking" };
      // Its own folder, empty: the run user owns it, as it owns its TMPDIR.
      await mkdir(cwd, { mode: 0o700 });
      if (config.isolation === "users" && rt.runAs) await chown(cwd, rt.runAs.uid, rt.runAs.gid);
      const asked = summaryRequest(built.req);
      const req: RunRequest = {
        ...asked,
        prompt: `${prompt}\n\n${input}`,
        conversationId: null,
        memoryDir: null,
        knowledgeDir: null,
        // A harness that writes without asking cannot be held read-only; the empty folder is all
        // it could change, and the adapter refuses every request of a summary run.
        permission: harness.capabilities.unaskedWrites ? "edit" : "read",
      };
      delete req.extraDirs;
      delete req.mirrorDirs;
      const models = await harness.models().catch((err: unknown) => {
        log.warn({ err, harness: harness.id }, "could not list the harness's models");
        return [];
      });
      const estimator = createCostEstimator({
        models,
        model: session.model,
        ...(billing.estimateFactor !== undefined ? { estimateFactor: billing.estimateFactor } : {}),
      });
      estimator.seed(req.prompt);
      const handle = await harness.start(req);
      let timedOut = false;
      const watchdog = createRunWatchdog(
        { timeoutMs: req.limits.timeoutMs, idleTimeoutMs: req.limits.idleTimeoutMs },
        () => {
          timedOut = true;
          void handle.cancel(config.limits.killGraceMs).catch(() => undefined); // ignore: the run ends on its own exit
        },
      );
      let text: string | null = null;
      let failure: string | null = null;
      const consume = (async () => {
        for await (const raw of handle.events) {
          const parsed = harnessEventSchema.safeParse(raw);
          if (!parsed.success) continue;
          watchdog.touch();
          const ev = parsed.data;
          estimator.observe(ev);
          if (ev.kind === "result" && ev.ok) text = ev.text;
          if (ev.kind === "error" && ev.fatal) failure = clip(redactor.redact(ev.message), 160);
        }
        await handle.exit;
        return true;
      })();
      exited = consume;
      try {
        await consume;
      } finally {
        watchdog.stop();
      }
      const snap = estimator.snapshot();
      if (snap.costMicrousd > 0 && !isSubscription(billing))
        await budget.record(space, {
          kind: "assist",
          microusd: snap.costMicrousd,
          estimated: snap.estimated,
          ref,
          agentId: agent.id,
        });
      const answer = ((text as string | null) ?? "").trim();
      if (answer) return { text: answer };
      return { reason: timedOut ? "it timed out" : (failure ?? "it gave no summary") };
    } catch (err) {
      log.warn({ sessionId: session.id, ref, err }, "an auxiliary summary run failed");
      return { reason: "the run failed" };
    } finally {
      closeNetwork();
      try {
        if (runDir)
          await removeRunDir(runDir, rt.runAs, config.isolation === "users", c.ops.runDirOps(runId));
      } finally {
        const release = () => envGuard.release(space.id, runId);
        if (exited) void exited.then(release, release);
        else release();
      }
    }
  }

  async function summarize(
    space: SpaceRef,
    sessionId: string,
    opts: { tokensBefore?: number | null } = {},
  ): Promise<SessionSummary> {
    const session = await getSession(space, sessionId);
    if (!session) throw new EngineError("not_found", "That session does not exist.");
    const agent = session.agentId ? await getAgent(space, session.agentId) : null;
    const harness = session.harness ? deps.registry(space.id).harness(session.harness) : undefined;
    const record = await c.ops.conversationRecord(space, sessionId, null);
    const earlier = session.summary?.trim() ?? "";
    const preTokens = opts.tokensBefore ?? guessedTokens((record?.length ?? 0) + earlier.length);
    const prompt = summaryPromptFor(preTokens, earlier !== "");
    const state = agent ? await workspaceStateBlock(space, session, agent) : "";

    // Tier 1: the session's own conversation. A harness that writes unasked is asked behind a
    // guard on a checkout (askRun refuses it elsewhere, and says so).
    const asked = await c.ops.askRun(space, sessionId, {
      prompt,
      ref: `summary:${sessionId}`,
      guard: "folder-unchanged",
    });
    if (asked.kind === "ran" && asked.text)
      return { summary: withState(asked.text, state), source: "harness", fallbackReason: null };

    let reason: string;
    if (asked.kind === "left") reason = "the folder could not be checked";
    else if (asked.kind === "skipped") reason = asked.reason;
    else reason = asked.failure ?? "it gave no summary";

    // Tier 2: never after a guarded ask left the folder changed: nothing more is asked of it.
    if (asked.kind !== "left" && harness && agent) {
      const input = [
        ...(earlier ? [`The note this conversation started from:\n${redactor.redact(earlier)}`] : []),
        `What was said, oldest first:\n${record ?? "(nothing recorded)"}`,
      ].join("\n\n");
      const aux = await auxiliarySummary({
        space,
        session,
        agent,
        harness,
        prompt,
        input: clip(input, AUXILIARY_INPUT_MAX),
      });
      if ("text" in aux)
        return {
          summary: withState(aux.text, state),
          source: "auxiliary",
          fallbackReason: `used an auxiliary summary (${reason})`,
        };
      reason = aux.reason;
    }

    // Tier 3: the stored turns, clipped, whole turns only.
    return {
      summary: withState(await clippedTranscript(space, session), state),
      source: "transcript_clip",
      fallbackReason: `model summary failed (${reason}); used clipped transcript`,
    };
  }

  async function compactNative(space: SpaceRef, sessionId: string): Promise<NativeCompaction> {
    const session = await getSession(space, sessionId);
    if (!session) throw new EngineError("not_found", "That session does not exist.");
    const harness = session.harness ? deps.registry(space.id).harness(session.harness) : undefined;
    if (!harness?.capabilities.manualCompact || !harness.capabilities.resume)
      return { ok: false, reason: "it cannot compact on request" };
    if (!session.conversationId) return { ok: false, reason: "there is no conversation to compact" };
    const priorTokens = await lastContextTokens(space, sessionId).catch((err: unknown) => {
      log.warn({ sessionId, err }, "could not read the conversation's size before compacting");
      return null;
    });
    const asked = await c.ops.askRun(space, sessionId, {
      prompt: "/compact",
      ref: `compact:${sessionId}`,
      compact: true,
      // A harness that writes unasked is compared before and after, as for a summary.
      guard: "folder-unchanged",
    });
    if (asked.kind === "left") return { ok: false, reason: "folder could not be checked" };
    if (asked.kind === "skipped") return { ok: false, reason: asked.reason };
    if (!asked.ok) return { ok: false, reason: asked.failure ?? "it did not finish" };
    if (!asked.compacted && NOTHING_TO_COMPACT.test(asked.text ?? "")) return { ok: true, noop: true };
    // Antigravity compacts without saying so; its next report shows the drop.
    if (!asked.compacted && harness.capabilities.compactionDropDetect !== true)
      return { ok: false, reason: "it did not say it compacted" };
    return {
      ok: true,
      noop: false,
      tokensBefore: asked.compacted?.preTokens ?? priorTokens,
      tokensAfter: asked.compacted?.postTokens ?? asked.lastContext,
      tokensAfterEstimated: asked.compacted?.postTokensEstimated === true,
    };
  }

  return { compactNative, summarize };
}
