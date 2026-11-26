// A `Launcher` for tests. It records every call, answers from the handlers a test gives, and
// otherwise starts the command through a local launcher as the current user: a spec for a run
// user runs as the test's own user, so a test can assert "this ran as uid 61001" on a Mac
// without a setpriv stand-in. Its capabilities are whatever the test sets.
import type {
  Capability,
  ExecOutcome,
  ExecSpec,
  LaunchHandle,
  LaunchIdentity,
  LaunchSpec,
  Launcher,
  LauncherCapabilities,
  ReapResult,
} from "../harness/launcher.js";
import { createLocalLauncher } from "../harness/local/index.js";

export type FakeLaunchCall =
  | { kind: "spawn"; spec: LaunchSpec }
  | { kind: "exec"; spec: ExecSpec }
  | { kind: "sweep"; as: LaunchIdentity; graceMs: number }
  | { kind: "reap"; orphan: Parameters<Launcher["reap"]>[0] };

/** An `exec` answer: any field left out is a clean run (code 0, no output). */
export type FakeExecAnswer = Partial<Omit<ExecOutcome, "stdout">> & { stdout?: string | Uint8Array };

type Proof = Pick<LauncherCapabilities, "isolation" | "computer">;

export interface FakeLauncherOptions {
  /** Default: neither guarantee holds, with a reason that says so. */
  capabilities?: Partial<Proof>;
  /** Answers an `exec`; `undefined` starts it as the current user. */
  exec?(spec: ExecSpec): FakeExecAnswer | undefined | Promise<FakeExecAnswer | undefined>;
  /** Answers a `spawn`; `undefined` starts it as the current user. */
  spawn?(spec: LaunchSpec): LaunchHandle | undefined;
  /** Answers a `sweep`. Default: true, nothing signalled. */
  sweep?(as: LaunchIdentity, o: { graceMs: number }): boolean | Promise<boolean>;
  /** Answers a `reap`. Default: `gone`. */
  reap?(orphan: Parameters<Launcher["reap"]>[0]): ReapResult | Promise<ReapResult>;
}

export interface FakeLauncher extends Launcher {
  /** Every call, in order. */
  calls: FakeLaunchCall[];
  /** The specs of every `spawn`, in order. */
  spawns(): LaunchSpec[];
  /** The specs of every `exec`, in order. */
  execs(): ExecSpec[];
  /** Replaces one or both guarantees for later `capabilities()` calls. */
  setCapabilities(c: Partial<Proof>): void;
}

const UNPROVEN: Capability = { ok: false, reason: "The fake launcher proves nothing unless a test says so." };

/** The spec as the current user: a run identity loses its run user. */
const asCurrentUser = <T extends LaunchSpec | ExecSpec>(spec: T): T =>
  spec.as.kind === "run" ? { ...spec, as: { kind: "run", runAs: null } } : spec;

function outcomeOf(a: FakeExecAnswer): ExecOutcome {
  const stdout = typeof a.stdout === "string" ? new TextEncoder().encode(a.stdout) : (a.stdout ?? new Uint8Array());
  return {
    code: 0,
    signal: null,
    stderr: "",
    timedOut: false,
    aborted: false,
    overflow: false,
    spawnError: null,
    outputError: null,
    unavailable: false,
    ...a,
    stdout,
  };
}

export function createFakeLauncher(o: FakeLauncherOptions = {}): FakeLauncher {
  const local = createLocalLauncher();
  const calls: FakeLaunchCall[] = [];
  let proof: Proof = { isolation: UNPROVEN, computer: UNPROVEN, ...o.capabilities };
  return {
    calls,
    spawns: () => calls.flatMap((c) => (c.kind === "spawn" ? [c.spec] : [])),
    execs: () => calls.flatMap((c) => (c.kind === "exec" ? [c.spec] : [])),
    setCapabilities(c) {
      proof = { ...proof, ...c };
    },
    spawn(spec) {
      calls.push({ kind: "spawn", spec });
      return o.spawn?.(spec) ?? local.spawn(asCurrentUser(spec));
    },
    async exec(spec) {
      calls.push({ kind: "exec", spec });
      const answer = await o.exec?.(spec);
      return answer ? outcomeOf(answer) : local.exec(asCurrentUser(spec));
    },
    async sweep(as, so) {
      calls.push({ kind: "sweep", as, graceMs: so.graceMs });
      return (await o.sweep?.(as, so)) ?? true;
    },
    async reap(orphan) {
      calls.push({ kind: "reap", orphan });
      return (await o.reap?.(orphan)) ?? "gone";
    },
    capabilities: () => ({ backend: "fake", ...proof }),
  };
}
