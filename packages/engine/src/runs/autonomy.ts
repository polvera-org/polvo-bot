// "Work without asking" (design 9.3, step W11): the one gate that decides whether a run's harness
// may skip its own permission prompts. It fails closed: every condition has to be shown true in
// this process, and anything it cannot prove leaves the run built exactly as before.
//
// The conditions, in the design's numbering:
// 1. `users` isolation, and a run user that is neither root nor the engine's own uid.
// 2. The workspace entrypoint started this process (`POLVO_WORKSPACE=container`).
// 3. The boot self-test of the walls passed in this process (`isolationProven`).
// 4. The run is not `untrusted`. Never, whatever the setting (GitHub review and fix runs).
// 5. Every folder of the run is strictly inside `POLVO_DATA_DIR`.
// 6. The agent's setting is on and `POLVO_AUTONOMY` is not off.
// 7. The run reaches its model through polvo's model proxy, with a per-run grant (S-01). Without
//    it the harness's own sign-in is in the run's env, readable with nothing to ask first: the
//    proxy off (`POLVO_MODEL_PROXY=off`), not bound at boot, or a failed grant all say no.
//    The one exception (owner's decision, 2026-11-26): a harness with no model-proxy route that
//    runs on the space's own sign-in or a stored key (`Harness.ownLoginAutonomy`, Codex and
//    Antigravity) passes without the grant. Its agent can then read and copy that sign-in, and
//    (owner's decision, 2026-11-26) the other sign-ins of this kind in the space too: the run-env
//    guard below no longer keeps those apart, only every other credential. There is no separate
//    opt-in: the agent's switch is the consent, and the editor warns beside it (`ownLoginWarning`).
// Plus: the harness implements it (`capabilities.autonomy`: Claude Code, Codex and
// Antigravity), and the run may edit (a `read` run or a summary never skips
// anything). Condition 6 is also met by the plugin's approvals setting at "auto" (`approvalsAskGate`).
import { realpath } from "node:fs/promises";
import path from "node:path";

import type {
  Harness,
  HarnessCapabilities,
  PermissionMode,
  RunAs,
  RunProfile,
  RunRequest,
} from "@polvo/kernel";

import type { EngineConfig } from "../core/context.js";
import { isolationProven } from "../isolation/index.js";
import type { IsolationSelfTest } from "../isolation/index.js";
import { autonomyUnderLimits } from "./limits.js";

/** Why a harness without `capabilities.autonomy` asks as usual. Shown in the API, the editor and a run's notice. */
export const autonomyUnsupported = (harnessName: string): string =>
  `${harnessName} cannot work without asking from this switch: what its own skip-permissions mode does to the deny rules and to polvo's tools has not been checked. Its runs ask as usual. Where its plugin has an Approvals setting, "auto" there lets it answer its own requests.`;

/**
 * Why a harness that works without asking on its own sign-in does not now: the sign-in in use is
 * neither the space's own nor a stored key (`Harness.ownLoginAutonomy` is false).
 */
export const ownLoginOff = (harnessName: string): string =>
  `${harnessName} works without asking only on this space's own ${harnessName} sign-in or a key saved in its plugin settings, and neither is in use now. Its runs ask as usual.`;

type OwnHarness = Pick<Harness, "ownLoginAutonomy" | "name">;

/**
 * ", and this space's Antigravity sign-in too", naming the space's other harnesses on their own
 * sign-in now (`ownLoginAutonomy` true), or nothing. Any run that works without asking reaches them.
 */
function alsoReaches(self: string, space: readonly OwnHarness[]): string {
  const names = [...new Set(space.filter((h) => h.ownLoginAutonomy === true && h.name !== self).map((h) => h.name))];
  if (names.length === 0) return "";
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `, and this space's ${list} sign-in${names.length > 1 ? "s" : ""} too`;
}

/**
 * The run-log line of a run that works without asking on its own sign-in (`ownLoginAutonomy`).
 * `space`: the space's harnesses, for the other own sign-ins it reaches.
 */
export const ownLoginNotice = (harnessName: string, space: readonly OwnHarness[] = []): string =>
  `${harnessName} works without asking: it can read and copy this space's ${harnessName} sign-in${alsoReaches(harnessName, space)}.`;

/**
 * The warning beside the agent's switch for a harness that works without asking on its own
 * sign-in (it declares `ownLoginAutonomy`); null for any other. Shown with the switch on or off.
 * `space`: the space's harnesses, for the other own sign-ins it reaches.
 */
export function ownLoginWarning(harness: OwnHarness, space: readonly OwnHarness[] = []): string | null {
  if (harness.ownLoginAutonomy === undefined) return null;
  return `${harness.name} works without asking: it can read and copy this space's ${harness.name} sign-in${alsoReaches(harness.name, space)}. polvo's sandbox and network rules are the only boundary.`;
}

type GateHarness = Pick<Harness, "ownLoginAutonomy"> & { capabilities: Pick<HarnessCapabilities, "autonomy"> };

/**
 * Why this harness can never work without asking now, or null when the gate may let it: its
 * capability is off, or it runs on its own sign-in and the one in use is not this space's.
 */
export function harnessAutonomyRefusal(harness: GateHarness & { name: string }): string | null {
  if (harness.capabilities.autonomy !== true) return autonomyUnsupported(harness.name);
  if (harness.ownLoginAutonomy === false) return ownLoginOff(harness.name);
  return null;
}

/**
 * The plugin's approvals setting (`Harness.approvals`, design 4.4), read when the run starts: for
 * a harness the gate can let work without asking, "auto" asks the gate exactly as the agent's
 * switch does, and the whole gate still applies. For any other harness (and one whose sign-in
 * in use is not this space's own) it says nothing here; the plugin's adapter decides for itself, within the run's
 * own walls.
 */
export function approvalsAskGate(harness: Pick<Harness, "approvals"> & GateHarness): boolean {
  return harness.approvals === "auto" && harness.capabilities.autonomy === true && harness.ownLoginAutonomy !== false;
}

/**
 * The host's half of the gate (conditions 1 to 3 without the run, and the instance switch): null
 * when this server may let a run work without asking, else why not, in a sentence.
 */
export function hostAutonomy(
  config: Pick<EngineConfig, "isolation" | "workspaceContainer" | "autonomyOff">,
  selfTest: Pick<IsolationSelfTest, "report"> | null | undefined,
): string | null {
  if (config.autonomyOff)
    return "Work without asking is switched off on this server (POLVO_AUTONOMY).";
  if (config.isolation !== "users")
    return "This server runs agents without isolation (POLVO_ISOLATION=none), so they always ask.";
  if (config.workspaceContainer !== true)
    return "This server does not run in polvo's workspace container, so agents always ask.";
  if (!isolationProven(config, selfTest))
    return "The isolation self-test has not passed on this server (polvo verify), so agents always ask.";
  return null;
}

export interface AutonomyInput {
  config: Pick<EngineConfig, "isolation" | "workspaceContainer" | "autonomyOff" | "dataDir">;
  selfTest: Pick<IsolationSelfTest, "report"> | null | undefined;
  /** The agent's own setting ("Work without asking"). */
  agentSetting: boolean;
  harness: { name: string; capabilities: Pick<HarnessCapabilities, "autonomy">; ownLoginAutonomy?: boolean };
  profile: RunProfile;
  permission: PermissionMode;
  runAs: RunAs | null;
  /** The engine's own uid (`process.getuid()`); null where there is none. */
  engineUid: number | null;
  /** Every folder the run is given: workdir, extras, memory, HOME, run folder. */
  folders: string[];
  /** Condition 7: the run has its per-run model proxy grant, so the harness's sign-in stays host-side. */
  modelProxy: boolean;
}

/**
 * `on`: the run works without asking. `reason`: why not, when the agent asked for it; null when it
 * did not. `ownLogin`: on through the own-sign-in exception (no model proxy grant).
 */
export interface AutonomyDecision {
  on: boolean;
  reason: string | null;
  ownLogin?: boolean;
}

const off = (reason: string | null): AutonomyDecision => ({ on: false, reason });

/** The real path of `p`, or null when it cannot be read: unreadable is outside, never inside. */
async function realOrNull(p: string): Promise<string | null> {
  try {
    return await realpath(p);
  } catch {
    // ignore: unreadable is outside, never inside: the gate's answer
    return null;
  }
}

/**
 * True when every folder resolves (symlinks followed) to a folder strictly below the data folder.
 * The data folder itself is outside: it holds every space's files and polvo's own.
 */
export async function allUnder(root: string, folders: string[]): Promise<boolean> {
  const base = await realOrNull(root);
  if (!base) return false;
  for (const f of folders) {
    const real = await realOrNull(f);
    if (!real || !real.startsWith(base + path.sep)) return false;
  }
  return true;
}

/** The whole gate for one run. Never throws: an error is a no. */
export async function decideAutonomy(i: AutonomyInput): Promise<AutonomyDecision> {
  // Condition 6, the agent's half: off is the default, and says nothing.
  if (!i.agentSetting) return off(null);
  // Condition 4: before anything else, so no other answer can read as "almost".
  if (i.profile === "untrusted") return off("An untrusted run never works without asking.");
  if (i.harness.capabilities.autonomy !== true) return off(autonomyUnsupported(i.harness.name));
  // The sign-in in use is not this space's own: nothing below could make it yes.
  if (!i.modelProxy && i.harness.ownLoginAutonomy === false) return off(ownLoginOff(i.harness.name));
  // Conditions 1 to 3 and the instance switch.
  const host = hostAutonomy(i.config, i.selfTest);
  if (host) return off(host);
  if (i.permission !== "edit") return off("A read-only run never works without asking.");
  // Condition 7, or its one exception: this harness runs on the space's own sign-in.
  const ownLogin = !i.modelProxy && i.harness.ownLoginAutonomy === true;
  if (!i.modelProxy && !ownLogin)
    return off(
      "polvo's model proxy is not running for this run, so it asks as usual: without the proxy, the harness's sign-in would be in the run's environment.",
    );
  // Condition 1, the run's half. The CLI refuses its flag as root, and polvo never relies on that.
  if (!i.runAs || i.runAs.uid === 0 || i.runAs.gid === 0)
    return off("This run has no separate run user, so it asks as usual.");
  if (i.engineUid === null || i.runAs.uid === i.engineUid)
    return off("This run would run as polvo's own user, so it asks as usual.");
  // Condition 5.
  try {
    if (i.folders.length === 0 || !(await allUnder(i.config.dataDir, i.folders)))
      return off("A folder of this run is outside polvo's data, so it asks as usual.");
  } catch {
    // ignore: the refusal says why, and the run asks as usual
    return off("A folder of this run could not be checked, so it asks as usual.");
  }
  return ownLogin ? { on: true, reason: null, ownLogin: true } : { on: true, reason: null };
}

/**
 * The gate for one built request, as the runner calls it: the run user, the permission, the
 * folders and the model proxy grant are read from the request itself, and the answer is never yes
 * without the request's process limits (W12).
 */
export async function decideRunAutonomy(
  i: Omit<AutonomyInput, "permission" | "runAs" | "folders" | "modelProxy" | "profile"> & {
    req: RunRequest;
  },
): Promise<AutonomyDecision> {
  const { req, ...rest } = i;
  const gate = await decideAutonomy({
    ...rest,
    profile: req.profile ?? "standard",
    permission: req.permission,
    runAs: req.runAs,
    modelProxy: req.modelProxy != null,
    folders: [
      req.workdir,
      ...(req.extraDirs ?? []),
      ...(req.memoryDir ? [req.memoryDir] : []),
      ...(req.stateDir ? [req.stateDir] : []),
      req.home,
      req.runDir,
    ],
  });
  return autonomyUnderLimits(gate, req.processLimits);
}

// --- one space at a time (review N1) ---------------------------------------------------------
//
// Every run of a space runs as the same user, so a run that works without asking can read another
// run's environment (`/proc/<pid>/environ`) with nothing to ask first. A run whose environment holds
// a harness's sign-in or key therefore never works at the same time as an autonomous run of its
// space: the later one gives way. An autonomous run asks as usual; a run with a credential is not
// started. Whoever claims first wins, and a claim is checked and recorded in one synchronous call.
//
// Review N2: a process can outlive its run (`setsid` escapes the harness's process group), and
// then it is in the space next to the next run. So the guard counts every run of a space from the
// moment it starts touching the space's files (`enter`) until its process has ended (`release`).
// When the count drops to zero, every process of the space's run user is stopped and the guard
// checks that none is left (the sweep). A claim that would mix the two kinds in time needs that
// proof: an autonomous run only works without asking when the user was confirmed empty at the last
// zero and no run with a credential has run since; a run with a credential is refused when an
// autonomous run has run since the last confirmed sweep. Anything unknown (a sweep that failed, a
// restart, a uid outside the pool) counts as the worst case. Without a run user (development,
// `POLVO_ISOLATION=none`) nothing is ever swept, and autonomy is off there anyway.
//
// The own sign-ins (owner's decision, 2026-11-26): a run whose only credential is the sign-in of a
// harness that works without asking on it (`Harness.ownLoginAutonomy` true: this space's own Codex
// or Antigravity sign-in, or the key saved in that plugin) does not count as a credential here. Any
// run of the space working without asking, whatever its harness, may read those; the owner accepts
// that until the Sandcrab sandbox. So such a run starts beside any run, an autonomous run stays
// autonomous beside it, and neither looks at the other in the history. An own-sign-in run that
// works without asking is an autonomous run like any other. Every other credential (no
// `ownLoginAutonomy`, or it is false: a developer's login) keeps the rule above.

/**
 * True when this built request puts a provider credential (a sign-in token or a key) in its
 * process's environment. Read from the request, not from the harness's name: only a per-run model
 * proxy grant shows the credential stays with polvo, so a harness that has none, whatever it is,
 * counts as carrying one.
 */
export function carriesRawCredential(req: Pick<RunRequest, "modelProxy">): boolean {
  return !req.modelProxy?.token;
}

/**
 * What a claim is told about the run: its request's grant, its run user, and `ownSignIn`, true
 * when its harness is on an own sign-in (`Harness.ownLoginAutonomy === true`) so that sign-in is
 * the only credential it carries.
 */
export type ClaimRequest = Pick<RunRequest, "modelProxy"> & { runAs?: RunAs | null; ownSignIn?: boolean };

/** True when the run carries a credential the guard keeps apart from runs working without asking. */
function guardedCredential(req: ClaimRequest): boolean {
  return carriesRawCredential(req) && req.ownSignIn !== true;
}

/** Why an autonomous run asks as usual this time. Shown after "Asks as usual: ". */
export const AUTONOMY_YIELDS =
  "Another run in this space has its harness's sign-in or key in its environment, and a run that works without asking could read it. This run asks as usual; the next one can work without asking once that run ends.";

/** Why an autonomous run asks as usual when the space's run user may hold another run's leftovers. */
export const AUTONOMY_UNSWEPT =
  "polvo has not confirmed that no process is left from an earlier run in this space, and such a process could hold a harness's sign-in or key. This run asks as usual; once every run in this space has ended, polvo stops what is left and the next one can work without asking.";

/** Why a run with a credential in its environment is not started. Ends the run, in the chat. */
export const credentialRefused = (harnessName: string): string =>
  `Not started: this ${harnessName} run would have its sign-in or key in its environment, and a run in this space is working without asking, which could read it. Nothing was started. Send it again once the run working without asking ends.`;

/** Why a run with a credential is not started after an autonomous run whose leftovers are not cleared. */
export const credentialRefusedUnswept = (harnessName: string): string =>
  `Not started: this ${harnessName} run would have its sign-in or key in its environment, and a run in this space worked without asking earlier. polvo has not confirmed that it left no process behind that could read it. Nothing was started. Send it again once every run in this space has ended.`;

/** Why a run is not started when the space was being cleared and stayed busy. */
export const SPACE_BUSY_REFUSED =
  "Not started: polvo was still stopping what earlier runs in this space left behind. Nothing was started. Send it again.";

/**
 * What a claim answers: the autonomy the run starts with, or a refusal and why. `autonomous`: a
 * run in the space works without asking now. `unswept`: one did earlier, and what it may have left
 * is not cleared. `busy`: the space's run user is being swept and this run never entered.
 */
export type EnvClaim =
  { ok: true; autonomy: AutonomyDecision } | { ok: false; why: "autonomous" | "unswept" | "busy" };

/** The chat's sentence for a refused claim. */
export function refusedMessage(
  why: "autonomous" | "unswept" | "busy",
  harnessName: string,
): string {
  if (why === "autonomous") return credentialRefused(harnessName);
  if (why === "unswept") return credentialRefusedUnswept(harnessName);
  return SPACE_BUSY_REFUSED;
}

/** How a space's run user is swept (review N2). Absent from the guard: never swept, fails closed. */
export interface SpaceUserSweep {
  /**
   * Stops every process of `uid` (SIGTERM, then SIGKILL) and checks that none is left. True only
   * when none is. `stopUidProcesses` on a host; a fake process table in tests.
   */
  stop(uid: number): Promise<boolean>;
  /** The engine's own uid: never swept. Null: nothing is ever swept. */
  engineUid: number | null;
  /** `POLVO_AGENT_POOL`: only a uid inside it is ever swept. Null: nothing is ever swept. */
  pool: { first: number; last: number } | null;
}

export interface RunEnvGuard {
  /**
   * A run is about to touch its space's files as the space's run user: it is counted from now on,
   * so no sweep can start under it. Waits for a sweep in progress, and for one that is due (the
   * last run ended while polvo's own tasks still held the user). When the space has no run and its
   * user has not been confirmed empty since its last run (a failed sweep, a restart), sweeps
   * first. Never rejects. Pair with `release`.
   */
  enter(spaceId: string, runId: string, runAs: RunAs | null): Promise<void>;
  /**
   * Checks a run about to start against the active runs of its space, and records it when it
   * starts. Synchronous, so no other claim can come between the check and the record. A later
   * claim for the same run (the fresh-chat retry) replaces its earlier one.
   */
  claim(spaceId: string, runId: string, req: ClaimRequest, gate: AutonomyDecision): EnvClaim;
  /**
   * The run's process has ended. When it was the space's last run, the space's run user is swept,
   * once nothing of polvo's own holds it. Safe to call more than once, or for a run never claimed.
   */
  release(spaceId: string, runId: string): void;
  /**
   * One of polvo's own tasks is about to run as `runAs` (a git call, a folder removed as the run
   * user, a check command, a probe). Waits for a sweep of that uid in progress; from then until
   * the returned function is called, no sweep of that uid starts. It changes no claim. Never
   * rejects. Registered for every spawn site through `addRunUserHold` (`@polvo/kernel/harness`).
   */
  hold(runAs: RunAs): Promise<() => void>;
  /**
   * At boot, before any run of the space (engine `openSpace`): sweeps the space's run user when no
   * run of the space is counted and nothing holds it. True when the user was confirmed empty; false
   * when it was not, or when there is nothing to sweep (no run user, runs active, or held: then
   * the sweep runs once the holds end).
   */
  sweepIdle(spaceId: string, runAs: RunAs | null): Promise<boolean>;
  /** Resolves when no sweep of the space is in progress. */
  settled(spaceId: string): Promise<void>;
}

/** `credential`: a guarded one (`guardedCredential`). An own-sign-in run is `other` or `autonomous`. */
type RunKind = "autonomous" | "credential" | "other";

interface SpaceState {
  /** Every counted run of the space, and what it claimed ("other" until it claims). */
  runs: Map<string, RunKind>;
  /** The space's run user, from its runs; null in development. */
  uid: number | null;
  sweeping: Promise<void> | null;
  /** The space's last run ended and its sweep waits for polvo's own tasks to let go of the user. */
  due: boolean;
  /** Not confirmed that the run user had no process at the space's last zero. */
  unconfirmed: boolean;
  /** A run that worked without asking was recorded since the last confirmed sweep. */
  autonomousSince: boolean;
  /** A run with a guarded credential in its environment was recorded since the last confirmed sweep. */
  credentialSince: boolean;
}

/**
 * True only for a uid the guard may sweep for this space: a positive integer inside the agent
 * pool, never root or the engine's own uid, and no other space's run user.
 */
export function sweepableUid(
  uid: number,
  sweep: Pick<SpaceUserSweep, "engineUid" | "pool"> | null | undefined,
  otherSpaceUids: ReadonlySet<number> = new Set(),
): boolean {
  if (!sweep || sweep.engineUid === null || sweep.pool === null) return false;
  if (!Number.isInteger(uid) || uid <= 0 || uid === sweep.engineUid) return false;
  if (uid < sweep.pool.first || uid > sweep.pool.last) return false;
  return !otherSpaceUids.has(uid);
}

/** How long a starting run waits for polvo's own tasks to let go of a due sweep. */
const HOLD_WAIT_MS = 120_000;

export function createRunEnvGuard(
  o: {
    sweep?: SpaceUserSweep | null;
    /** Told why a sweep could not confirm an empty run user. */
    onUnswept?: (spaceId: string, uid: number, err: unknown) => void;
    /** Default HOLD_WAIT_MS. Past it, the run starts without the sweep and the space is unconfirmed. */
    holdWaitMs?: number;
  } = {},
): RunEnvGuard {
  const holdWaitMs = o.holdWaitMs ?? HOLD_WAIT_MS;
  const spaces = new Map<string, SpaceState>();
  /** Per uid: polvo's own tasks running as it now. */
  const holds = new Map<number, number>();
  const heldCount = (uid: number) => holds.get(uid) ?? 0;
  /** Woken on every change a waiter may care about: a hold let go, a sweep ended. */
  const waiters = new Set<() => void>();
  const notify = () => {
    for (const w of [...waiters]) w();
  };
  const changed = (until: number): Promise<void> =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, until - Date.now()));
      waiters.add(done);
    });

  const stateOf = (spaceId: string): SpaceState => {
    let s = spaces.get(spaceId);
    if (!s) {
      // Never seen in this process: whatever ran before a restart is unknown.
      s = {
        runs: new Map(),
        uid: null,
        sweeping: null,
        due: false,
        unconfirmed: true,
        autonomousSince: true,
        credentialSince: true,
      };
      spaces.set(spaceId, s);
    }
    return s;
  };
  /** The run users of every other space this guard has seen. */
  const otherUids = (spaceId: string): Set<number> => {
    const out = new Set<number>();
    for (const [id, s] of spaces) if (id !== spaceId && s.uid !== null) out.add(s.uid);
    return out;
  };
  const taint = (s: SpaceState): void => {
    s.unconfirmed = true;
    s.autonomousSince = true;
    s.credentialSince = true;
  };
  /**
   * Learns the space's run user. A different one later (the space was given another) is unknown
   * territory: everything counts as unswept. It replaces the old one only while nothing runs.
   */
  const learnUid = (s: SpaceState, runAs: RunAs | null | undefined): void => {
    if (!runAs || s.uid === runAs.uid) return;
    if (s.uid !== null) taint(s);
    if (s.uid === null || (s.runs.size === 0 && !s.sweeping)) s.uid = runAs.uid;
  };
  /** A sweep in progress of any space whose run user is `uid`. */
  const sweepOf = (uid: number): Promise<void> | null => {
    for (const s of spaces.values()) if (s.uid === uid && s.sweeping) return s.sweeping;
    return null;
  };

  /** Starts the sweep. Callers check first that no run is counted and nothing holds the uid. */
  const sweep = (spaceId: string, s: SpaceState): Promise<void> => {
    if (s.sweeping) return s.sweeping;
    const uid = s.uid;
    if (uid === null) return Promise.resolve();
    s.due = false;
    const run = async () => {
      let ok = false;
      let why: unknown = null;
      try {
        if (!o.sweep || !sweepableUid(uid, o.sweep, otherUids(spaceId)))
          why = new Error(`uid ${uid} is not this space's pool uid, or there is no sweeper`);
        else ok = await o.sweep.stop(uid);
      } catch (err) {
        why = err;
      }
      // No run or hold can have started while the sweep ran; checked anyway, so a bug fails closed.
      if (ok && s.runs.size === 0) {
        s.unconfirmed = false;
        s.autonomousSince = false;
        s.credentialSince = false;
      } else {
        s.unconfirmed = true;
        o.onUnswept?.(spaceId, uid, why ?? new Error(`processes of uid ${uid} are left`));
      }
    };
    s.sweeping = run().finally(() => {
      s.sweeping = null;
      notify();
    });
    return s.sweeping;
  };
  /** Sweeps now when the space is idle and unheld; else leaves it due. */
  const sweepWhenFree = (spaceId: string, s: SpaceState): void => {
    if (s.uid === null || s.runs.size > 0) return;
    s.due = true;
    if (s.sweeping || heldCount(s.uid) > 0) return;
    void sweep(spaceId, s);
  };

  return {
    async enter(spaceId, runId, runAs) {
      const s = stateOf(spaceId);
      const until = Date.now() + holdWaitMs;
      let tried = false;
      for (;;) {
        if (s.sweeping) {
          await s.sweeping;
          continue;
        }
        learnUid(s, runAs);
        // Once per run for an unconfirmed user: a sweep that fails stays recorded, and the claim
        // fails closed on it. A due sweep (the last run ended under a hold) always runs first.
        const wanted = s.runs.size === 0 && s.uid !== null && (s.due || (!tried && s.unconfirmed));
        if (wanted && s.uid !== null) {
          if (heldCount(s.uid) === 0) {
            tried = true;
            await sweep(spaceId, s);
            continue;
          }
          if (Date.now() < until) {
            await changed(until);
            continue;
          }
          // polvo's own tasks still hold the user: no sweep under them, so nothing is confirmed.
          s.due = false;
          s.unconfirmed = true;
        }
        // Checked and recorded with nothing awaited in between: no sweep can start under it.
        if (!s.runs.has(runId)) s.runs.set(runId, "other");
        return;
      }
    },
    claim(spaceId, runId, req, gate) {
      const s = stateOf(spaceId);
      const entered = s.runs.has(runId);
      if (!entered && s.sweeping) return { ok: false, why: "busy" };
      learnUid(s, req.runAs);
      // A run user is known: what ran before counts. None (development): only what runs now does.
      const tracked = s.uid !== null;
      s.runs.delete(runId);
      const others = [...s.runs.values()];
      const record = (kind: RunKind) => s.runs.set(runId, kind);
      if (guardedCredential(req)) {
        if (others.includes("autonomous")) {
          if (entered) record("other");
          return { ok: false, why: "autonomous" };
        }
        if (tracked && s.autonomousSince) {
          if (entered) record("other");
          return { ok: false, why: "unswept" };
        }
        record("credential");
        if (tracked) s.credentialSince = true;
        // The gate never says yes without the grant or an own sign-in; should it, the credential
        // wins and it asks.
        return { ok: true, autonomy: gate.on ? off(AUTONOMY_YIELDS) : gate };
      }
      record("other");
      if (!gate.on) return { ok: true, autonomy: gate };
      // A credential with the gate's plain yes (no own sign-in): never, as above.
      if (carriesRawCredential(req) && gate.ownLogin !== true) return { ok: true, autonomy: off(AUTONOMY_YIELDS) };
      if (others.includes("credential")) return { ok: true, autonomy: off(AUTONOMY_YIELDS) };
      if (tracked && (s.unconfirmed || s.credentialSince))
        return { ok: true, autonomy: off(AUTONOMY_UNSWEPT) };
      record("autonomous");
      if (tracked) s.autonomousSince = true;
      return { ok: true, autonomy: gate };
    },
    release(spaceId, runId) {
      const s = spaces.get(spaceId);
      if (!s || !s.runs.delete(runId)) return;
      sweepWhenFree(spaceId, s);
    },
    async hold(runAs) {
      const uid = runAs.uid;
      for (let sw = sweepOf(uid); sw; sw = sweepOf(uid)) await sw;
      // Counted with nothing awaited since the check: no sweep of this uid can start under it.
      holds.set(uid, heldCount(uid) + 1);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const n = heldCount(uid) - 1;
        if (n > 0) holds.set(uid, n);
        else {
          holds.delete(uid);
          for (const [id, s] of spaces) if (s.uid === uid && s.due) sweepWhenFree(id, s);
        }
        notify();
      };
    },
    async sweepIdle(spaceId, runAs) {
      const s = stateOf(spaceId);
      if (s.sweeping) await s.sweeping;
      learnUid(s, runAs);
      if (s.runs.size > 0 || s.uid === null) return false;
      if (heldCount(s.uid) > 0) {
        // Never under polvo's own tasks: it runs once they let go.
        sweepWhenFree(spaceId, s);
        return false;
      }
      await sweep(spaceId, s);
      return !s.unconfirmed;
    },
    async settled(spaceId) {
      const s = spaces.get(spaceId);
      while (s?.sweeping) await s.sweeping;
    },
  };
}
