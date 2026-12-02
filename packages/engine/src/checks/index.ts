// A folder's check command (`workspaces.check_command`, design section 9): run in one chat's copy
// as the harness user, with the calling run's environment, under a timeout, and reported as
// passed / failed / not_run with the commit it ran on and the redacted tail of its output.
//
// The command is the owner's own text, saved only by the owner's folder route. No tool and no
// agent config can change it. It runs through the launcher's `exec` as the space's run user, never
// `Sandbox.exec` (that is for strangers' code). `merge-review` registers the `run_checks` tool on
// top of `createChecks`.
import { StringDecoder } from "node:string_decoder";

import type { SpaceRef } from "@polvo/kernel";
import { getSession, getWorkspace } from "@polvo/db";
import {
  LauncherError,
  currentLauncher,
  launchNetworkOf,
  runIdentity,
  type ExecOutcome,
  type LaunchNetwork,
  type Launcher,
} from "@polvo/kernel/harness";
import type { Release } from "@polvo/workspaces";

import type { EngineAudit } from "../audit/index.js";
import type { EngineDeps, Spaces } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import { checkoutRefOf } from "../sessions/workdir.js";
import { adoptBeforeRead, neverComputerRun } from "../sessions/adopt.js";
import type { IsComputerRun } from "../sessions/adopt.js";
import { CHECKS_AUDIT_ACTION } from "../sessions/writeup.js";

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
  /** Default: the engine config's `checkTimeoutMs` (`POLVO_CHECK_TIMEOUT_MS`), else 20 minutes. */
  timeoutMs?: number;
  /** Where a result that ran is recorded (`session.checks`). Absent: not recorded. */
  audit?: Pick<EngineAudit, "record">;
  /** Starts the command. Default: the bound one (`currentLauncher`). */
  launcher?: Launcher;
}

export { CHECKS_AUDIT_ACTION } from "../sessions/writeup.js";

/** Lines of output kept for `tail`. */
export const CHECK_TAIL_LINES = 200;
/** Default timeout: 20 minutes. */
export const DEFAULT_CHECK_TIMEOUT_MS = 20 * 60_000;
/** Between SIGTERM and SIGKILL of the command's process group. */
const KILL_GRACE_MS = 5_000;
/** One line longer than this is cut, after the tail is redacted. */
const MAX_LINE = 4_000;
/**
 * A memory bound on a line before redaction, so a stream without newlines cannot grow without end.
 * The tail is redacted whole and only then cut to `MAX_LINE`; this cut falls far past that, so a
 * piece of a secret it leaves is never shown.
 */
const MAX_RAW_LINE = 8 * MAX_LINE;
/** Output the launcher keeps besides the tail; unread, and over it nothing is stopped. */
const KEPT_BYTES = 64 * 1024;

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

/** "20 min", "1.5 min", "30 s", "0.3 s". */
function formatSpan(ms: number): string {
  if (ms >= 60_000) return `${Math.round((ms / 60_000) * 10) / 10} min`;
  return `${Math.round((ms / 1000) * 10) / 10} s`;
}

/**
 * What the command may reach: the proxies its env names. With no proxy (a child's checks, B3) a
 * run user reaches nothing, since the firewall gives a pool uid the proxies alone; only without a
 * run user (development) is that an open network.
 */
function networkOf(env: Record<string, string>, runUser: boolean): LaunchNetwork {
  const network = launchNetworkOf(env);
  return network.kind === "open" && runUser ? { kind: "none" } : network;
}

/** The outcome of a command the launcher refused to start. */
const notStarted = (why: string): ExecOutcome => ({
  code: null,
  signal: null,
  stdout: new Uint8Array(),
  stderr: "",
  timedOut: false,
  aborted: false,
  overflow: false,
  spawnError: why,
  outputError: null,
  unavailable: false,
});

const notRun = (detail: string, startedAt: number): CheckOutcome => ({
  result: "not_run",
  sha: null,
  dirty: false,
  detail,
  tail: "",
  durationMs: Date.now() - startedAt,
});

const cutLines = (text: string) =>
  text
    .split("\n")
    .map((line) => (line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line))
    .join("\n");

/** The last `max` lines of the command's output (stdout and stderr in the order they came). */
class TailBuffer {
  private readonly lines: string[] = [];
  private readonly decoder = new StringDecoder("utf8");
  private partial = "";

  constructor(private readonly max: number) {}

  push(chunk: Uint8Array): void {
    const parts = (this.partial + this.decoder.write(chunk)).split(/\r?\n/);
    const rest = parts.pop() ?? "";
    for (const line of parts) this.add(line);
    this.partial = rest.length > MAX_RAW_LINE ? rest.slice(0, MAX_RAW_LINE) : rest;
  }

  private add(line: string): void {
    this.lines.push(line.length > MAX_RAW_LINE ? line.slice(0, MAX_RAW_LINE) : line);
    if (this.lines.length > this.max) this.lines.splice(0, this.lines.length - this.max);
  }

  text(): string {
    const rest = this.partial + this.decoder.end();
    this.partial = "";
    if (rest) this.add(rest);
    return this.lines.join("\n");
  }
}

export function createChecks(d: ChecksDeps): Checks {
  const timeoutMs = d.timeoutMs ?? d.spaces.config.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  const launcher = d.launcher ?? currentLauncher();

  async function run(
    space: SpaceRef,
    sessionId: string,
    o: { env: Record<string, string>; signal?: AbortSignal; lease?: Release },
  ): Promise<CheckOutcome> {
    const startedAt = Date.now();
    const rt = await d.spaces.resolve(space);
    const s = await getSession(space, sessionId);
    const { session, workspace } = {
      session: s,
      workspace: s?.workspaceId ? await getWorkspace(space, s.workspaceId) : null,
    };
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
      d.log.warn({ sessionId, err }, "check: adopt failed");
      return notRun("polvo could not take this chat's commits before the check.", startedAt);
    }

    let sha: string;
    let dirty: boolean;
    try {
      const st = await d.workspaces.status(ref);
      sha = st.tipSha;
      dirty = !st.clean;
    } catch (err) {
      d.log.warn({ sessionId, err }, "check: copy unreadable");
      return notRun("polvo could not read this chat's copy of the folder.", startedAt);
    }
    // A stop that came while the copy was read: the listener below would never hear it.
    if (o.signal?.aborted) return notRun("Stopped before it started.", startedAt);

    // 3. The command, as the harness user, leading its own process group, with exactly `o.env`.
    // Review N2: the launcher holds the run user from before the start until the group is gone, so
    // the sweep of the space's run user never stops it. 6: whatever the command left behind in its
    // group goes with it.
    const tail = new TailBuffer(CHECK_TAIL_LINES);
    const r = await launcher
      .exec({
        label: `check:${sessionId}`,
        argv: ["/bin/sh", "-c", command],
        env: o.env,
        cwd: ref.checkoutPath,
        as: runIdentity(rt.runAs),
        folders: [{ path: ref.checkoutPath, mode: "rw" }],
        network: networkOf(o.env, rt.runAs !== null),
        stderr: "merge",
        onOutput: (chunk) => tail.push(chunk),
        maxOutputBytes: KEPT_BYTES,
        overflow: "tail",
        timeoutMs,
        killGraceMs: KILL_GRACE_MS,
        ...(o.signal ? { signal: o.signal } : {}),
      })
      .catch((err: unknown) => {
        // Refused before anything started: said as a command that could not start.
        if (err instanceof LauncherError) return notStarted(err.message);
        throw err;
      });

    // 4, 5, 7.
    const durationMs = Date.now() - startedAt;
    // Redacted whole, then each line cut: a cut first can split a secret past matching.
    const text = cutLines(d.redactor.redact(tail.text()));
    const base = { sha, dirty, tail: text, durationMs };
    const why = r.spawnError ?? (r.unavailable ? "the launcher could not start anything" : null);
    if (why)
      return {
        ...base,
        result: "failed",
        detail: `The command could not start: ${d.redactor.redact(why)}.`,
      };
    if (r.timedOut)
      return { ...base, result: "failed", detail: `Timed out after ${formatSpan(timeoutMs)}.` };
    if (r.aborted) return { ...base, result: "failed", detail: "Stopped." };
    if (r.code === 0) return { ...base, result: "passed", detail: "Exit code 0." };
    return {
      ...base,
      result: "failed",
      detail: r.code !== null ? `Exit code ${r.code}.` : `Ended by signal ${r.signal ?? "unknown"}.`,
    };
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
