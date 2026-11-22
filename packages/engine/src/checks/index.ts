// A folder's check command (`workspaces.check_command`, design section 9): run in one chat's copy
// as the harness user, with the calling run's environment, under a timeout, and reported as
// passed / failed / not_run with the commit it ran on and the redacted tail of its output.
//
// The command is the owner's own text, saved only by the owner's folder route. No tool and no
// agent config can change it. It runs with `privilegedCommand`, never `Sandbox.exec` (that is for
// strangers' code). `merge-review` registers the `run_checks` tool on top of `createChecks`.
import { spawn } from "node:child_process";
import type { Readable } from "node:stream";

import type { SpaceRef } from "@polvo/kernel";
import { getSession, getWorkspace } from "@polvo/db";
import { holdRunUser } from "@polvo/kernel/harness";
import { privilegedCommand } from "@polvo/workspaces";
import type { Release } from "@polvo/workspaces";

import type { EngineAudit } from "../audit/index.js";
import { inSpace } from "../core/context.js";
import type { EngineDeps, Spaces } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import { checkoutRefOf } from "../sessions/workdir.js";
import { adoptBeforeRead, neverComputerRun } from "../sessions/adopt.js";
import type { IsComputerRun } from "../sessions/adopt.js";

export interface CheckOutcome {
  result: "passed" | "failed" | "not_run";
  /** The tip of the copy's branch when the command ran. Null for not_run. */
  sha: string | null;
  /** The copy had unsaved changes when the command ran. */
  dirty: boolean;
  /** One sentence: "Exit code 1.", "Timed out after 20 min.", "This folder has no check command." */
  detail: string;
  /** The last 200 lines of stdout and stderr together, redacted. "" for not_run. */
  tail: string;
  durationMs: number;
}

export interface Checks {
  run(
    space: SpaceRef,
    sessionId: string,
    o: {
      /** The complete environment of the command. Pass `engine.runs.envOf(runId)` of the calling run. */
      env: Record<string, string>;
      signal?: AbortSignal;
      /** Given: the caller is a run that holds this copy. Without it a busy copy is not_run. */
      lease?: Release;
    },
  ): Promise<CheckOutcome>;
}

export interface ChecksDeps {
  spaces: Spaces;
  workspaces: EngineDeps["workspaces"];
  redactor: EngineDeps["redactor"];
  log: EngineDeps["log"];
  /** `engine.runs.isActive`. */
  isActive(sessionId: string): boolean;
  /**
   * Whether the session's active run is a computer run: a leased check adopts the agent's commits
   * first, so `sha` is what the agent committed (agent-computer design 8.2). Absent: never.
   */
  isComputerRun?: IsComputerRun;
  /** Default: `POLVO_CHECK_TIMEOUT_MS` from the environment, else 20 minutes. */
  timeoutMs?: number;
  /** Where a result that ran is recorded (`session.checks`). Absent: not recorded. */
  audit?: Pick<EngineAudit, "record">;
}

/** The audit action of a recorded check result; its target is the session id. */
export const CHECKS_AUDIT_ACTION = "session.checks";

/** Lines of output kept for `tail`. */
export const CHECK_TAIL_LINES = 200;
/** Default timeout: 20 minutes. */
export const DEFAULT_CHECK_TIMEOUT_MS = 20 * 60_000;
/** Between SIGTERM and SIGKILL of the command's process group. */
const KILL_GRACE_MS = 5_000;
/** One line longer than this is cut, so a stream without newlines cannot grow without end. */
const MAX_LINE = 4_000;
/** After the group is killed, how long to wait for the pipes to close before giving up on them. */
const DRAIN_MS = 2_000;

/** What the `run_checks` tool says about a child's checks (design 12.4, B3). */
export const CHILD_CHECKS_NOTE =
  "Checks of a child run without network; a check command that needs to download must not be used on children.";

/** The proxy variables that carry a run's egress grant (`buildHarnessEnv({ proxyUrl })`). */
const NETWORK_VARS = [
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "https_proxy",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
  "ALL_PROXY",
  "all_proxy",
];

/**
 * The environment for a child's checks: the lead run's `env` without its proxy variables, so the
 * child's own code (its scripts and tests) gets no network, and never the lead's grant (B3).
 */
export function childCheckEnv(env: Record<string, string>): Record<string, string> {
  const out = { ...env };
  for (const k of NETWORK_VARS) delete out[k];
  return out;
}

/** `POLVO_CHECK_TIMEOUT_MS`, when it is a positive integer. Read here, not in core/context.ts. */
export function checkTimeoutFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const n = Number(env.POLVO_CHECK_TIMEOUT_MS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_CHECK_TIMEOUT_MS;
}

/** "20 min", "1.5 min", "30 s", "0.3 s". */
function formatSpan(ms: number): string {
  if (ms >= 60_000) return `${Math.round((ms / 60_000) * 10) / 10} min`;
  return `${Math.round((ms / 1000) * 10) / 10} s`;
}

const notRun = (detail: string, startedAt: number): CheckOutcome => ({
  result: "not_run",
  sha: null,
  dirty: false,
  detail,
  tail: "",
  durationMs: Date.now() - startedAt,
});

/** The last `max` lines of two interleaved streams. */
class TailBuffer {
  private readonly lines: string[] = [];
  private readonly partial = new Map<Readable, string>();

  constructor(private readonly max: number) {}

  feed(stream: Readable): void {
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
      const text = (this.partial.get(stream) ?? "") + chunk;
      const parts = text.split(/\r?\n/);
      const rest = parts.pop() ?? "";
      for (const line of parts) this.push(line);
      this.partial.set(stream, rest.length > MAX_LINE ? rest.slice(-MAX_LINE) : rest);
    });
  }

  private push(line: string): void {
    this.lines.push(line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line);
    if (this.lines.length > this.max) this.lines.splice(0, this.lines.length - this.max);
  }

  text(): string {
    for (const rest of this.partial.values()) if (rest) this.push(rest);
    this.partial.clear();
    return this.lines.join("\n");
  }
}

/** Signals the whole process group; a group that is already gone is fine. */
function killGroup(pid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(-pid, sig);
  } catch {
    // ESRCH: nothing left. EPERM would mean a group of another user: nothing we can do here.
  }
}

export function createChecks(d: ChecksDeps): Checks {
  const timeoutMs = d.timeoutMs ?? checkTimeoutFromEnv();

  async function run(
    space: SpaceRef,
    sessionId: string,
    o: { env: Record<string, string>; signal?: AbortSignal; lease?: Release },
  ): Promise<CheckOutcome> {
    const startedAt = Date.now();
    const rt = await d.spaces.resolve(space);
    const { session, workspace } = await inSpace(space, async (db) => {
      const s = await getSession(db, sessionId);
      return {
        session: s,
        workspace: s?.workspaceId ? await getWorkspace(db, s.workspaceId) : null,
      };
    });
    if (!session) throw new EngineError("not_found", "That chat does not exist.");

    // 1. Is there anything to run, and may it run now?
    if (!session.workspaceId || !workspace)
      return notRun("This chat works in Scratch, which has no check command.", startedAt);
    const command = workspace.checkCommand?.trim() || null;
    if (!command) return notRun("This folder has no check command.", startedAt);
    const ref = checkoutRefOf(d.spaces, rt, session);
    if (!ref) return notRun("This chat has no copy of its folder yet.", startedAt);
    if (!o.lease && d.isActive(sessionId))
      return notRun(
        "The copy is busy: a run is working in it. Try again when it is done.",
        startedAt,
      );
    if (o.signal?.aborted) return notRun("Stopped before it started.", startedAt);

    // 2. The commit it runs on, and whether there is unsaved work beside it. A computer run's
    // commits come into the mirror first (8.2); a refusal is said, never folded.
    try {
      const isComputerRun = d.isComputerRun ?? neverComputerRun;
      await adoptBeforeRead(d.workspaces, isComputerRun, sessionId, ref, o.lease);
    } catch (err) {
      if (err instanceof EngineError) return notRun(err.message, startedAt);
      d.log.warn({ sessionId, err: d.redactor.redactError(err) }, "check: adopt failed");
      return notRun("polvo could not take this chat's commits before the check.", startedAt);
    }

    let sha: string;
    let dirty: boolean;
    try {
      const st = await d.workspaces.status(ref);
      sha = st.tipSha;
      dirty = !st.clean;
    } catch (err) {
      d.log.warn({ sessionId, err: d.redactor.redactError(err) }, "check: copy unreadable");
      return notRun("polvo could not read this chat's copy of the folder.", startedAt);
    }
    // A stop that came while the copy was read: the listener below would never hear it.
    if (o.signal?.aborted) return notRun("Stopped before it started.", startedAt);

    // 3. The command, as the harness user, leading its own process group, with exactly `o.env`.
    const cmd = privilegedCommand("/bin/sh", ["-c", command], rt.runAs);
    const tail = new TailBuffer(CHECK_TAIL_LINES);
    // Review N2: the run user is held from before the spawn until the command's group is gone, so
    // the sweep of the space's run user never stops it.
    const releaseUser = await holdRunUser(rt.runAs);
    const ended = await new Promise<{
      code: number | null;
      sig: NodeJS.Signals | null;
      why: "exit" | "timeout" | "stopped" | "error";
      error?: string;
    }>((resolve) => {
      let why: "timeout" | "stopped" | null = null;
      let settled = false;
      let killTimer: NodeJS.Timeout | null = null;
      const child = spawn(cmd.bin, cmd.args, {
        cwd: ref.checkoutPath,
        env: o.env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      tail.feed(child.stdout);
      tail.feed(child.stderr);

      const stop = (reason: "timeout" | "stopped") => {
        if (why || settled || child.pid === undefined) return;
        why = reason;
        killGroup(child.pid, "SIGTERM");
        killTimer = setTimeout(() => killGroup(child.pid!, "SIGKILL"), KILL_GRACE_MS);
        killTimer.unref();
      };
      const timer = setTimeout(() => stop("timeout"), timeoutMs);
      const onAbort = () => stop("stopped");
      o.signal?.addEventListener("abort", onAbort, { once: true });
      if (o.signal?.aborted) onAbort();

      const finish = (r: { code: number | null; sig: NodeJS.Signals | null; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        o.signal?.removeEventListener("abort", onAbort);
        // 6. Whatever the command left behind in its group goes with it.
        if (child.pid !== undefined) killGroup(child.pid, "SIGKILL");
        // Wait for the pipes (a killed background process held them), but not forever.
        const drained = new Promise<void>((res) => {
          if (child.stdout.readableEnded && child.stderr.readableEnded) return res();
          child.once("close", () => res());
        });
        const cap = new Promise<void>((res) => setTimeout(res, DRAIN_MS).unref());
        void Promise.race([drained, cap]).then(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          resolve({ ...r, why: r.error ? "error" : (why ?? "exit") });
        });
      };
      child.once("exit", (code, sig) => finish({ code, sig }));
      child.once("error", (err) =>
        finish({ code: null, sig: null, error: d.redactor.redactError(err) }),
      );
    }).finally(releaseUser);

    // 4, 5, 7.
    const durationMs = Date.now() - startedAt;
    const text = d.redactor.redact(tail.text());
    const base = { sha, dirty, tail: text, durationMs };
    switch (ended.why) {
      case "timeout":
        return { ...base, result: "failed", detail: `Timed out after ${formatSpan(timeoutMs)}.` };
      case "stopped":
        return { ...base, result: "failed", detail: "Stopped." };
      case "error":
        return {
          ...base,
          result: "failed",
          detail: `The command could not start: ${ended.error ?? "unknown error"}.`,
        };
      case "exit":
        if (ended.code === 0) return { ...base, result: "passed", detail: "Exit code 0." };
        return {
          ...base,
          result: "failed",
          detail:
            ended.code !== null
              ? `Exit code ${ended.code}.`
              : `Ended by signal ${ended.sig ?? "unknown"}.`,
        };
    }
  }

  /**
   * A result that ran is recorded in the audit log (`session.checks`, target: the session), so a
   * pull request's writeup can say which checks its commit passed.
   */
  async function runAndRecord(
    space: SpaceRef,
    sessionId: string,
    o: { env: Record<string, string>; signal?: AbortSignal; lease?: Release },
  ): Promise<CheckOutcome> {
    const out = await run(space, sessionId, o);
    if (out.result !== "not_run" && d.audit)
      await d.audit.record(space, {
        actor: { kind: "system" },
        action: CHECKS_AUDIT_ACTION,
        target: sessionId,
        detail: { result: out.result, sha: out.sha, dirty: out.dirty, detail: out.detail },
      });
    return out;
  }

  return { run: runAndRecord };
}
