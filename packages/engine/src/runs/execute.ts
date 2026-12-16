// Executing a run: its folder and lease, its meter and watchdog, its scope, its request, and the
// harness played to its end. A run that resumes the session's conversation and fails before it
// said or did anything starts over once, as a fresh conversation that carries the record of the
// turns (`freshRetryAllowed`).
import { harnessEventSchema } from "@polvo/kernel";
import { createRunWatchdog } from "@polvo/kernel/harness";
import type { Grants, Harness, RunHandle, RunRequest } from "@polvo/kernel";
import {
  getSession,
  getWorkspace,
  lastContextTokens,
  lastRunCompacted,
  listSessionRuns,
  markRunRunning,
  setRunProcess,
  updateSession,
} from "@polvo/db";

import {
  billingOf,
  createRunMeter,
  describeRefusal,
  formatMicrousd,
  runLimitsFor,
} from "../budget/index.js";
import { checkoutRefOf } from "../sessions/workdir.js";
import type { Workdir } from "../sessions/workdir.js";
import { PERMISSION_TOOL } from "../tools/permission.js";
import type { RunScope } from "../tools/scope.js";
import { agentVersionHash } from "./agent-version.js";
import { ownLoginNotice, type AutonomyDecision } from "./autonomy.js";
import { loadCarriedCalls, markCarried } from "./carried.js";
import { afterAttempt, callerAgentIdsOf, estimatorOf, priorCostOf } from "./ctx.js";
import type { Active, RunCtx, RunOps } from "./ctx.js";
import { CHAT_RUNS_BOUND, COMPUTER_NOTICE } from "./types.js";

/** Whether this run is offered the MCP `permission` tool: the harness's per-run answer, else its capability. */
export const permissionToolOf = (harness: Harness, req: RunRequest): boolean =>
  harness.permissionToolFor ? harness.permissionToolFor(req) : harness.capabilities.permissionPrompt === true;

export function createExecuteOps(
  c: RunCtx,
): Pick<RunOps, "execute" | "forgetConversation" | "chatBoundReached"> {
  const { r, deps, disk, envGuard } = c;
  const { spaces, scopes, proxy, workdirs } = r;
  const { config, redactor, budget, workspaces } = deps;
  /** The chat's line for the gate's answer: on, or why not; null when the agent did not ask. */
  const autonomyNotice = (d: AutonomyDecision): string | null =>
    d.on
      ? "Working without asking. It stays inside this space's files and its folders' network setting, and polvo's approvals and spending limits still apply. Its deny list now stops only its file tools, not shell commands."
      : d.reason
        ? `Asks as usual: ${d.reason}`
        : null;

  /** " Also reaches api and web.", or nothing without extra folders. */
  const alsoIn = (w: Workdir): string =>
    w.extras.length > 0 ? ` Also reaches ${w.extras.map((x) => x.workspace.name).join(", ")}.` : "";

  async function execute(a: Active): Promise<void> {
    const { space, rt, run } = a;
    const log = c.log.child({ spaceId: space.id });
    if (a.ending) return;
    const harness = deps.registry(space.id).harness(run.harness);
    if (!harness)
      return c.ops.end(a, {
        state: "failed",
        endReason: "error",
        error: `The harness "${run.harness}" is not enabled in this space.`,
      });
    a.harness = harness;
    a.billing = billingOf(harness);
    a.limits = runLimitsFor(config.limits, a.billing);

    // Design 9.2 (W12): no run starts on a nearly full disk. Before the checkout is made.
    const diskLow = await disk.check();
    if (diskLow) return c.ops.end(a, { state: "failed", endReason: "error", error: diskLow });

    const parent = a.internal.parent;
    const plan = await budget.planRun(space, {
      agentId: a.agent.id,
      billing: a.billing.mode,
      ...(a.internal.parentRemainingMicrousd !== undefined
        ? { parentRemainingMicrousd: a.internal.parentRemainingMicrousd }
        : parent
          ? { parentRemainingMicrousd: parent.meter.state().remainingMicrousd }
          : {}),
    });
    if (!plan.ok)
      return c.ops.end(a, {
        state: "capped",
        endReason: "budget",
        error: describeRefusal(plan, space.timezone),
      });

    const untrusted = a.internal.untrusted?.pinned ?? null;
    if (untrusted && harness.capabilities.untrusted !== true)
      return c.ops.end(a, {
        state: "failed",
        endReason: "error",
        error: "This harness cannot run on unvetted content safely.",
      });
    // Review N2: counted in its space from before its folders are made, as the space's run user,
    // so a sweep for an earlier run never stops them. Released in `finalize`.
    await envGuard.enter(space.id, run.id, rt.runAs);
    if (a.ending) return;
    try {
      if (untrusted) {
        // The pinned folder `start` made: no memory link, no workdir reuse (§6.1.3).
        const workspace = await getWorkspace(space, a.session.workspaceId!);
        a.workdir = {
          path: untrusted.checkoutPath,
          checkout: checkoutRefOf(spaces, rt, a.session),
          workspace,
          session: a.session,
          memoryDir: null,
          knowledgeDir: null,
          created: true,
          extras: [],
          skipped: [],
        };
      } else {
        // Extra folders only for a harness that can be given them (Claude `--add-dir`).
        a.workdir = await workdirs.ensure(space, rt, a.session, a.agent, {
          extras: harness.capabilities.extraDirs === true,
        });
      }
      a.session = a.workdir.session;
    } catch (err) {
      return c.ops.end(a, {
        state: "failed",
        endReason: "error",
        error: redactor.redactError(err),
      });
    }
    if (a.ending) return;
    const workdir = a.workdir;
    const shared = !!(parent && a.internal.shareParentWorkdir);
    if (!shared) {
      a.mainLease = await workspaces.acquireRun(workdir.path);
      a.lease = a.mainLease;
    }
    // Every extra checkout is held like the default: commit and discard on it wait for the run.
    for (const x of workdir.extras) {
      const release = await workspaces.acquireRun(x.path);
      const previous = a.lease;
      a.lease = () => {
        release();
        previous?.();
      };
    }
    if (a.ending) return;
    // Read again under the lock: a native `/compact` that held it may have moved the conversation
    // to a new id (#554), and this run resumes where it left it, not the id read before.
    const held = await getSession(space, a.session.id).catch((err: unknown) => {
      log.warn({ err, runId: run.id }, "could not read the session again under the lock");
      return null;
    });
    if (held && held.conversationId !== a.session.conversationId)
      a.session = { ...a.session, conversationId: held.conversationId };
    const dotenvFailed =(err: unknown) =>
      log.warn({ err, runId: run.id }, "could not read a folder's .env files for the redactor");
    await redactor.refreshDotenv(workdir.path).catch(dotenvFailed);
    for (const x of workdir.extras) await redactor.refreshDotenv(x.path).catch(dotenvFailed);
    for (const message of workdir.skipped) a.log.append({ type: "notice", code: "workspace", message });

    a.models = await harness.models().catch((err: unknown) => {
      log.warn({ err, runId: run.id, harness: harness.id }, "could not list the harness's models");
      return [];
    });
    a.contextLimit = a.models.find((m) => m.id === run.model)?.contextWindowTokens ?? null;
    a.estimator = estimatorOf(a, run.model);
    a.meter = createRunMeter({
      capMicrousd: plan.capMicrousd,
      onCap: (_s, e) =>
        c.ops.end(a, {
          state: e.state,
          endReason: e.endReason,
          error: `This run reached its budget of ${formatMicrousd(plan.capMicrousd)}.`,
        }),
      onWarn: (s) =>
        a.log.append({
          type: "notice",
          code: "budget_warning",
          message: `This run has used ${formatMicrousd(s.spentMicrousd)} of its ${formatMicrousd(s.capMicrousd)} budget.`,
        }),
    });
    a.watchdog = createRunWatchdog(
      { timeoutMs: a.limits.timeoutMs, idleTimeoutMs: a.limits.idleTimeoutMs },
      (reason) =>
        c.ops.end(a, {
          state: "timed_out",
          endReason: reason,
          error:
            reason === "idle"
              ? "The run was stopped because nothing happened for too long."
              : "The run was stopped because it took too long.",
        }),
    );
    const watchdog = a.watchdog;

    const grants = run.grants as Grants;
    const scope: RunScope = {
      space,
      rt,
      runId: run.id,
      sessionId: a.session.id,
      threadId: a.threadId,
      agentId: a.agent.id,
      agentName: a.agent.name,
      rootRunId: run.rootRunId ?? run.id,
      parentRunId: run.parentRunId,
      ...callerAgentIdsOf(run.parentRunId, a.internal.parent),
      depth: run.depth,
      origin: a.origin,
      grants: a.internal.grants ?? a.planGrants ?? grants,
      workdir: workdir.path,
      checkoutPath: workdir.checkout ? workdir.path : null,
      workspaceId: a.session.workspaceId,
      harnessId: harness.id,
      holdMs: config.holdMs ?? harness.capabilities.toolCallHoldMs,
      // Only a harness that says it sends its prompts to the `permission` tool is offered it. A
      // harness whose adapter asks through `RunPermissions` (`hostPrompts`, ACP) is not: its agent
      // never calls it, so only the model could (review M2). Decided per run once the request is
      // built (`permissionToolOf`); until then the capability's answer.
      permissionTool: harness.capabilities.permissionPrompt === true,
      ...(harness.capabilities.hostPrompts === true ? { hostPrompts: true } : {}),
      ...(untrusted ? { untrusted: true } : {}),
      log: a.log,
      meter: a.meter,
      watchdog: { pause: () => watchdog.pause(), resume: () => watchdog.resume() },
      signal: a.abort.signal,
    };
    const issued = scopes.issue(scope);
    a.scope = scope;
    a.revoke = () => issued.revoke();

    const toolNames =
      harness.capabilities.tools && !untrusted
        ? (await proxy.toolNames(scope)).filter((n) => n !== PERMISSION_TOOL)
        : [];
    const prior = await listSessionRuns(space, a.session.id);
    const extraEnv = await c.ops.extraEnvOf(a);
    // A helper whose caller ended meanwhile has no environment to take (design 8.2).
    if (extraEnv === null) return c.ops.end(a, { state: "cancelled", endReason: "parent" });
    a.extraEnv = extraEnv;
    if (a.ending) return;
    const guides = untrusted ? [] : await c.ops.guidesOf(scope);
    // The agent's computer (design 2): who started the run, asked only with the switch on.
    const computerOrigin =
      config.computerOn === true && !untrusted ? await c.ops.computerOriginOf(a) : null;
    // Voice calls of the chat not carried to the agent yet (voice calls plan §7): only a run a
    // person started (the owner, or a channel message) carries them, never an automation, a
    // helper or news about children. Read once: a fresh-conversation retry carries the same.
    const carried =
      a.threadId && !a.helper && !untrusted && (a.origin.kind === "owner" || a.origin.kind === "channel")
        ? await loadCarriedCalls(space, a.threadId).catch((err: unknown) => {
            log.warn({ err, runId: run.id }, "could not read the chat's voice calls; the run starts without them");
            return null;
          })
        : null;
    // Both instruction builders dispatch the trimmed agent text before the host's additions.
    const instructions = a.agent.instructions.trim();
    const requestOf = (skills?: RunRequest["skills"]) => {
      // Each attempt is decided again; until then the scope is a standard run's.
      scope.computer = null;
      return c.ops.buildRequest(a, {
        ...(skills ? { pinnedSkills: skills } : {}),
        carried,
        extraEnv,
        guides,
        computerOrigin,
        sharedWorkdir: shared,
        onComputer: (computer) => {
          scope.computer = computer;
          return c.ops.guidesOf(scope);
        },
        runId: run.id,
        harness,
        workdir,
        prompt: a.prompt,
        attachments: (a.internal.attachments ?? []).map(({ path, mime }) => ({ path, mime })),
        model: run.model,
        capMicrousd: plan.capMicrousd,
        limits: a.limits,
        billing: a.billing,
        mcp:
          harness.capabilities.tools && !untrusted
            ? { name: "polvo", url: proxy.url(), token: issued.token, tools: toolNames }
            : null,
        untrusted,
        priorCostMicrousd: priorCostOf(prior.filter((p) => p.id !== run.id)),
        // Granted keys through the credential proxy (#394): the run's own grant, narrowed for a
        // helper or a child (DEL-4). Never for an untrusted run.
        credentials: untrusted
          ? null
          : {
              granted: scope.grants.credentials,
              meter: a.meter!,
              notice: (message) => a.log.append({ type: "notice", code: "budget_warning", message }),
            },
      });
    };
    /** Each attempt's grants are waited for at the run's end, the first's too after a retry. */
    const settledWith = (next: () => Promise<void>) => {
      const before = a.credentialsSettled;
      a.credentialsSettled = before ? () => Promise.all([before(), next()]).then(() => undefined) : next;
    };
    a.chat = { runs: prior.filter((p) => p.id !== run.id).length };
    // Resume is off (a restart or a CLI update in between): this run starts fresh and carries
    // the record, and its own chat is not reported. The stored chat ends before these turns, so
    // it is forgotten; resuming it later would skip them, instructions and record both.
    if (!untrusted && !harness.capabilities.resume && a.session.conversationId !== null)
      await forgetConversation(a);
    const built = await requestOf();
    settledWith(built.credentialsSettled);
    let { req, closeNetwork, autonomy, computerReason } = built;
    const { settingNote } = built;
    // At once: the request issued the run's tokens, and whatever throws from here on still ends
    // in finalize, which must close them. Reads `closeNetwork` when called, so a retry's counts.
    const revokeScope = a.revoke;
    a.revoke = () => {
      revokeScope();
      closeNetwork();
    };
    a.runDir = req.runDir;
    // Review N1: never started next to a run working without asking; its harness never ran.
    if (built.refused)
      return c.ops.end(a, { state: "failed", endReason: "error", error: built.refused });
    // Carried once: the cards say so once the harness accepted the request (`play`), whatever
    // becomes of the run after; a run refused or that fails to start leaves them for the next one.
    let toMark = carried;
    const onStarted = async () => {
      if (!toMark) return;
      const marking = toMark;
      toMark = null;
      await markCarried(space, marking).catch((err: unknown) =>
        log.warn({ err, runId: run.id }, "could not mark the chat's voice calls carried"),
      );
    };
    // Before the harness starts: an autonomous run is never served the `permission` tool, and a
    // run whose agent asks another way is not offered it (review M2).
    scope.autonomous = autonomy.on;
    scope.permissionTool = permissionToolOf(harness, req);
    c.ops.noteComputer(a, req);
    a.env = req.env;
    a.network = req.network ? "on" : "off";
    a.estimator.seed(req.prompt);
    a.estimator.seed(req.instructions);
    a.estimator.seed(req.context ?? "");
    for (const s of req.skills) a.estimator.seed(s.body);
    if (a.ending) return;

    // Keep a copy away from the harness so the retry can rebuild its context with the same skills.
    const skills = structuredClone(req.skills);
    await markRunRunning(space, run.id, { agentVersionHash: agentVersionHash(instructions, skills) });
    a.log.append({ type: "run.status", status: "running" });
    // Said on every run the agent asked it for: on, or why not. A computer run says what it has.
    const said = a.computer ? COMPUTER_NOTICE : autonomyNotice(autonomy);
    if (said) a.log.append({ type: "notice", code: "autonomy", message: said });
    if (computerReason) a.log.append({ type: "notice", code: "autonomy", message: computerReason });
    if (settingNote) a.log.append({ type: "notice", code: "autonomy", message: settingNote });
    // The own-sign-in exception (autonomy.ts, condition 7): said once, when the run starts.
    if (autonomy.on && autonomy.ownLogin)
      a.log.append({
        type: "notice",
        code: "autonomy",
        message: ownLoginNotice(harness.name, deps.registry(space.id).harnesses().map((r) => r.value)),
      });
    if (a.firstOfSession)
      a.log.append({
        type: "notice",
        code: "workspace",
        message:
          workdir.workspace && a.session.branch
            ? `Working in ${workdir.workspace.name} on branch ${a.session.branch}.${alsoIn(workdir)}`
            : `Working in a scratch folder, with no workspace.${alsoIn(workdir)}`,
      });
    a.checkpoint = setInterval(() => {
      c.ops.checkpoint(a).catch((err: unknown) =>
        log.error({ runId: run.id, err }, "cost checkpoint failed"),
      );
    }, config.checkpointEveryMs);
    a.checkpoint.unref();

    a.resumed = req.conversationId !== null;
    // A conversation that compacts by itself may do so before its first report of this run: what
    // the session's last run left is the size it fell from.
    // Unknown after a compaction since that run (a native `/compact` records no run): the size it
    // left is no longer the conversation's, and the compaction is already recorded.
    a.priorContextTokens = null;
    if (a.resumed && harness.capabilities.compaction === "self") {
      try {
        if (!(await lastRunCompacted(space, a.session.id, run.id)))
          a.priorContextTokens = await lastContextTokens(space, a.session.id);
      } catch (err) {
        // Unknown: no drop is detected against it.
        log.warn({ err, runId: run.id }, "could not read the conversation's last size");
      }
    }
    let played = await play(a, harness, req, onStarted);
    if (freshRetryAllowed(a)) {
      // The chat could not be continued and nothing was said or done yet: once, a fresh
      // conversation that carries the record of the turns (A1's path) instead.
      log.warn(
        {
          runId: run.id,
          harness: harness.id,
          ...("thrown" in played
            ? { err: played.thrown }
            : { fatal: redactor.redact(a.heldFatal ?? a.resultText ?? "") }),
        },
        "a resumed run failed before any output; starting a fresh conversation",
      );
      a.heldFatal = null;
      a.log.append({
        type: "notice",
        code: "harness_note",
        message: `${harness.name} could not continue the earlier chat; started a fresh one with the conversation so far.`,
      });
      // The stored chat is kept until the fresh attempt said or did something: if that fails too,
      // the cause was likely not the chat (network, sign-in, a crash at start), and it may still
      // work. Only this attempt starts without it.
      const earlier = a.session.conversationId;
      a.session = { ...a.session, conversationId: null };
      a.holdConversation = true;
      closeNetwork();
      const first = autonomy;
      const again = await requestOf(skills);
      settledWith(again.credentialsSettled);
      // Review N1: the retry is claimed again; refused, it does not start, and the stored chat stays.
      if (again.refused) {
        a.holdConversation = false;
        a.session = { ...a.session, conversationId: earlier };
        return c.ops.end(a, { state: "failed", endReason: "error", error: again.refused });
      }
      const wasComputer = a.computer !== null;
      ({ req, closeNetwork, autonomy, computerReason } = again);
      scope.autonomous = autonomy.on;
      scope.permissionTool = permissionToolOf(harness, req);
      c.ops.noteComputer(a, req);
      if (wasComputer !== (a.computer !== null))
        a.log.append({
          type: "notice",
          code: "autonomy",
          message: a.computer ? COMPUTER_NOTICE : (computerReason ?? "This attempt asks as usual."),
        });
      // The retry is gated again, with the setting as it is now: when the answer changed, the chat
      // says what this attempt does.
      if (autonomy.on !== first.on || autonomy.reason !== first.reason)
        a.log.append({
          type: "notice",
          code: "autonomy",
          message:
            autonomyNotice(autonomy) ??
            "Asks as usual: work without asking was turned off for this agent.",
        });
      a.env = req.env;
      // The run costs both attempts: a harness that reports totals restarts them.
      a.estimator = afterAttempt(a.estimator.snapshot(), estimatorOf(a, run.model));
      a.estimator.seed(req.prompt);
      a.estimator.seed(req.instructions);
      a.estimator.seed(req.context ?? "");
      for (const s of req.skills) a.estimator.seed(s.body);
      a.resultOk = null;
      a.resultText = null;
      a.fatal = null;
      a.handle = null;
      a.resumed = false;
      // A fresh conversation holds nothing from before: its small first report is no drop.
      a.priorContextTokens = null;
      a.contextTokens = null;
      a.sawCompacted = false;
      a.dropReported = false;
      a.awaitingPostContext = false;
      const ended = a.ending;
      if (!ended) played = await play(a, harness, req, onStarted);
      a.holdConversation = false;
      if (!a.log.hasOutput && a.resultOk !== true)
        a.session = { ...a.session, conversationId: earlier };
      // The fresh chat went on; without an id of its own, the stored one ends before it.
      else if (a.session.conversationId === null) await forgetConversation(a);
      else await storeConversation(a, a.session.conversationId);
      if (ended) return;
    }
    if ("thrown" in played) throw played.thrown;
    if (a.heldFatal !== null) a.log.append({ type: "error", message: a.heldFatal });
    const exit = played.exit;
    if (a.ending) return;
    if (a.resultOk === true) return c.ops.end(a, { state: "succeeded", endReason: null });
    if (a.resultOk === false)
      return c.ops.end(a, {
        state: "failed",
        endReason: "error",
        error: a.resultText || "The harness reported a failure.",
      });
    const tail = exit.stderrTail.trim().split("\n").slice(-3).join(" ");
    // Whole here: `finalize` redacts the error, then cuts it to `MAX_ERROR`.
    c.ops.end(a, {
      state: "failed",
      endReason: "error",
      error:
        a.fatal ??
        `The harness ended without a result (exit ${exit.code ?? exit.signal ?? "unknown"}).${tail ? ` ${tail}` : ""}`,
    });
  }

  /** Starts or resumes the harness on `req` and feeds its events to `onEvent` until it exits. */
  async function play(
    a: Active,
    harness: Harness,
    req: RunRequest,
    /** Called once the harness accepted the request. */
    onStarted: () => Promise<void>,
  ): Promise<{ exit: Awaited<RunHandle["exit"]> } | { thrown: unknown }> {
    const log = c.log.child({ spaceId: a.space.id });
    let handle: RunHandle;
    try {
      handle = req.conversationId ? await harness.resume(req) : await harness.start(req);
    } catch (err) {
      return { thrown: err };
    }
    a.handle = handle;
    await onStarted();
    // Recorded so that recovery can stop this process group if the host dies before it does.
    if (handle.pid !== undefined) {
      const proc = { pid: handle.pid, command: handle.command ?? null };
      await setRunProcess(a.space, a.run.id, proc).catch((err: unknown) =>
        log.warn(
          { runId: a.run.id, err },
          "could not record the harness pid",
        ),
      );
    }
    // ignore: the child is stopping or gone, and `finalize` waits for its exit
    if (a.ending) void handle.cancel(config.limits.killGraceMs).catch(() => undefined);

    for await (const raw of handle.events) {
      const parsed = harnessEventSchema.safeParse(raw);
      if (!parsed.success) {
        log.warn({ runId: a.run.id, harness: harness.id }, "dropped a malformed harness event");
        continue;
      }
      a.watchdog?.touch(parsed.data);
      c.ops.onEvent(a, parsed.data);
    }
    return { exit: await handle.exit };
  }

  /**
   * A resumed run that failed before it said or did anything may start over once as a fresh
   * conversation. Never after a reply or a tool call (it could repeat them), never once the run's
   * end is decided (the owner's stop, the budget, a cap, a timeout), never for an untrusted run,
   * never after the harness refused the run (`retry: false`: a fresh attempt is refused too).
   */
  function freshRetryAllowed(a: Active): boolean {
    return (
      a.resumed &&
      !a.ending &&
      !a.refused &&
      a.resultOk !== true &&
      !a.log.hasOutput &&
      a.profile !== "untrusted" &&
      !a.internal.untrusted
    );
  }

  /** The session forgets its harness conversation: its next run starts fresh, with the record. */
  async function forgetConversation(a: Active): Promise<void> {
    await storeConversation(a, null);
  }

  async function storeConversation(a: Active, conversationId: string | null): Promise<void> {
    const sessionId = a.session.id;
    a.session = { ...a.session, conversationId };
    await updateSession(a.space, sessionId, { conversationId });
  }

  /**
   * A harness that cannot report how full a resumed chat is (`contextUsage: false`): the chat is
   * treated as nearly full once the session's runs reach `CHAT_RUNS_BOUND`. The current run counts.
   */
  function chatBoundReached(a: Active): boolean {
    const h = a.harness;
    if (!h || h.capabilities.contextUsage || !h.capabilities.resume) return false;
    if (a.profile === "untrusted" || a.session.conversationId === null) return false;
    return a.chat.runs + 1 >= CHAT_RUNS_BOUND;
  }

  return { execute, forgetConversation, chatBoundReached };
}
