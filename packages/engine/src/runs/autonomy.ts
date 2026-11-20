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
// Plus: the harness implements it (`capabilities.autonomy`: Claude Code only, owner's decision on
// D3, 2026-11-20), and the run may edit (a `read` run or a summary never skips anything).
import { realpath } from "node:fs/promises";
import path from "node:path";

import type {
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
  `${harnessName} cannot work without asking in polvo. Only Claude Code can: for the others, what their skip-permissions mode does to the deny rules and to polvo's tools has not been checked. Its runs ask as usual.`;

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
  harness: { name: string; capabilities: Pick<HarnessCapabilities, "autonomy"> };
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

/** `on`: the run works without asking. `reason`: why not, when the agent asked for it; null when it did not. */
export interface AutonomyDecision {
  on: boolean;
  reason: string | null;
}

const off = (reason: string | null): AutonomyDecision => ({ on: false, reason });

/** The real path of `p`, or null when it cannot be read: unreadable is outside, never inside. */
async function realOrNull(p: string): Promise<string | null> {
  try {
    return await realpath(p);
  } catch {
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
  // Conditions 1 to 3 and the instance switch.
  const host = hostAutonomy(i.config, i.selfTest);
  if (host) return off(host);
  if (i.permission !== "edit") return off("A read-only run never works without asking.");
  // Condition 7.
  if (!i.modelProxy)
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
    return off("A folder of this run could not be checked, so it asks as usual.");
  }
  return { on: true, reason: null };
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

/**
 * True when this built request puts a provider credential (a sign-in token or a key) in its
 * process's environment. Read from the request, not from the harness's name: only a per-run model
 * proxy grant shows the credential stays with polvo, so a harness that has none, whatever it is,
 * counts as carrying one.
 */
export function carriesRawCredential(req: Pick<RunRequest, "modelProxy">): boolean {
  return !req.modelProxy?.token;
}

/** Why an autonomous run asks as usual this time. Shown after "Asks as usual: ". */
export const AUTONOMY_YIELDS =
  "Another run in this space has its harness's sign-in or key in its environment, and a run that works without asking could read it. This run asks as usual; the next one can work without asking once that run ends.";

/** Why a run with a credential in its environment is not started. Ends the run, in the chat. */
export const credentialRefused = (harnessName: string): string =>
  `Not started: this ${harnessName} run would have its sign-in or key in its environment, and a run in this space is working without asking, which could read it. Nothing was started. Send it again once the run working without asking ends.`;

/** What a claim answers: the autonomy the run starts with, or a refusal. */
export type EnvClaim = { ok: true; autonomy: AutonomyDecision } | { ok: false };

export interface RunEnvGuard {
  /**
   * Checks a run about to start against the active runs of its space, and records it when it
   * starts. Synchronous, so no other claim can come between the check and the record. A later
   * claim for the same run (the fresh-chat retry) replaces its earlier one.
   */
  claim(
    spaceId: string,
    runId: string,
    req: Pick<RunRequest, "modelProxy">,
    gate: AutonomyDecision,
  ): EnvClaim;
  /** The run's process has ended. Safe to call more than once, or for a run never claimed. */
  release(spaceId: string, runId: string): void;
}

export function createRunEnvGuard(): RunEnvGuard {
  /** Per space: the runs that work without asking, and the runs with a credential in their env. */
  const spaces = new Map<string, Map<string, "autonomous" | "credential">>();
  const release = (spaceId: string, runId: string): void => {
    const runs = spaces.get(spaceId);
    if (!runs) return;
    runs.delete(runId);
    if (runs.size === 0) spaces.delete(spaceId);
  };
  return {
    claim(spaceId, runId, req, gate) {
      release(spaceId, runId);
      const others = [...(spaces.get(spaceId)?.values() ?? [])];
      const record = (kind: "autonomous" | "credential") => {
        const runs = spaces.get(spaceId) ?? new Map<string, "autonomous" | "credential">();
        runs.set(runId, kind);
        spaces.set(spaceId, runs);
      };
      if (carriesRawCredential(req)) {
        if (others.includes("autonomous")) return { ok: false };
        record("credential");
        // The gate never says yes without the grant; should it, the credential wins and it asks.
        return { ok: true, autonomy: gate.on ? off(AUTONOMY_YIELDS) : gate };
      }
      if (!gate.on) return { ok: true, autonomy: gate };
      if (others.includes("credential")) return { ok: true, autonomy: off(AUTONOMY_YIELDS) };
      record("autonomous");
      return { ok: true, autonomy: gate };
    },
    release,
  };
}
