// The Sandcrab launcher (pilot): every `run` spec in a Sandcrab sandbox, every `host` spec on the
// wrapped local launcher, unchanged. Design: docs/plans/sandcrab-launcher.design.md; what the
// pilot covers of it: docs/plans/sandcrab-launcher.pilot.md.
//
// - One sandbox per `spawn` and one per `exec` (no pool yet): created for the call, destroyed
//   before the exit or the outcome is handed back, so nothing a call started outlives it.
// - Mounts are the spec's folders at the same path plus the program folders read-only, checked
//   against the server's mount roots before anything is made (`mounts.ts`). Forwards are the
//   spec's endpoints, network otherwise off; the user is the spec's run user (`map.ts`).
// - Labels `polvo.owner` (this install), `polvo.group` (`groupOf(as)`), `polvo.label`
//   (the spec's label for a spawn, `pool` for an exec) and `polvo.run` are how `sweep`, `reap`
//   and `recoverSandboxes` find sandboxes.
// - Every sandbox has a server-side TTL renewed while the call lives, so a crashed polvo's
//   sandboxes expire by themselves.
import type { Capabilities, Sandbox, SandboxSpec, SandcrabClient } from "@sandcrab/sdk";

import {
  LauncherError,
  checkLaunchSpec,
  groupOf,
  type ExecOutcome,
  type ExecSpec,
  type LaunchHandle,
  type LaunchIdentity,
  type LaunchSpec,
  type Launcher,
  type LauncherCapabilities,
  type ReapResult,
} from "@polvo/kernel/harness";

import { runSandboxExec } from "./exec.js";
import { spawnInSandbox } from "./spawn.js";
import {
  DEFAULT_STDERR_CHARS,
  DEFAULT_UMASK,
  LABELS,
  processOf,
  sandboxSpecOf,
  tailBytesFor,
  type SandboxShape,
} from "./map.js";
import { checkRealPaths, type MountRoot } from "./mounts.js";

export {
  SandcrabStartError,
  capabilitiesProblem,
  openSandcrab,
  sandcrabStatus,
  type OpenSandcrabOptions,
  type SandcrabServerStatus,
} from "./connect.js";
export { LABELS, MAX_FORWARDS } from "./map.js";
export { MAX_EXTRA_FOLDERS, type MountRoot } from "./mounts.js";
export { recoverSandboxes, type RecoveredSandboxes } from "./recover.js";
/** The SDK's client type, for a host that holds one (it never imports the SDK itself). */
export type { SandcrabClient } from "@sandcrab/sdk";

export interface SandcrabLauncherOptions {
  /** A connected client of @sandcrab/sdk. The launcher does not close it. */
  client: SandcrabClient;
  /** Every `host` spec goes here unchanged. */
  local: Launcher;
  /** The template every sandbox is made from. */
  template: string;
  /** This install's owner label. */
  owner: string;
  /** Read-only mounts every sandbox gets: the harness root. */
  programDirs?: readonly string[];
  /**
   * The server config's `[[mount_roots]]`, as real paths. A folder outside every root, or above
   * its root's mode, is refused before a sandbox is made.
   */
  mountRoots: readonly MountRoot[];
  /** `runAs`: the spec's uid:gid (Docker). `peer`: the server's default (libkrun). */
  sandboxUser: "runAs" | "peer";
  /** Set before every program, as the local launcher's processes have it. Default `0007`; null: 022. */
  umask?: string | null;
  /** Server-side TTL of a sandbox, renewed while the call lives. Default 2 minutes. */
  ttlMs?: number;
  /**
   * How long a `sweep` waits for the client to reconnect when the server is down or stopping (a
   * restart takes a few seconds). Past it the sweep rejects, and its uid counts as not clear.
   * Default 10 s.
   */
  reconnectWaitMs?: number;
}

export interface SandcrabLauncher extends Launcher {
  /** Reads the server's capabilities; with `selftest`, runs the template's self-test. Never rejects. */
  ready(o?: { selftest?: boolean }): Promise<void>;
  /** Destroys every sandbox of this owner. Never rejects. */
  close(): Promise<void>;
}

const DEFAULT_TTL_MS = 120_000;
const DEFAULT_RECONNECT_WAIT_MS = 10_000;
/** Answers to a sweep that mean the server is down or stopping: worth asking again once it is back. */
const RECONNECTING = new Set(["NOT_CONNECTED", "CONNECTION_LOST", "SHUTTING_DOWN"]);
/** Sandcrab's per-sandbox mount cap, until `ready()` read the server's. */
const DEFAULT_MAX_MOUNTS = 16;

/** The sandbox of a spec; `invalid_spec` for what Sandcrab would refuse, before anything is made. */
function checkedSandbox(
  spec: LaunchSpec | ExecSpec,
  group: string,
  label: string,
  s: SandboxShape,
): SandboxSpec {
  const sb = sandboxSpecOf(spec, group, label, s);
  checkRealPaths(sb.mounts ?? []);
  return sb;
}

/** The group a `run` spec's sandbox is swept by; `invalid_spec` for the host or no group. */
function groupFor(as: LaunchIdentity, what: string): string {
  const group = groupOf(as);
  if (as.kind !== "run")
    throw new LauncherError("invalid_spec", `${what} refuses the host identity`);
  if (group === null)
    throw new LauncherError(
      "invalid_spec",
      `${what} refuses a run identity with neither a run user nor a group`,
    );
  return group;
}

/**
 * The client's connects (the first one came before the launcher): `count` now, and `since`, true
 * once the client connected again after `count` was `seen`, false at `until`.
 */
function watchConnects(client: SandcrabClient) {
  let connects = 0;
  const waiting = new Set<() => void>();
  client.on("connect", () => {
    connects += 1;
    for (const wake of [...waiting]) wake();
  });
  return {
    count: () => connects,
    since(seen: number, until: number): Promise<boolean> {
      if (connects !== seen) return Promise.resolve(true);
      return new Promise((resolve) => {
        const done = (ok: boolean) => {
          clearTimeout(timer);
          waiting.delete(wake);
          resolve(ok);
        };
        const wake = () => done(true);
        const timer = setTimeout(() => done(false), Math.max(0, until - Date.now()));
        waiting.add(wake);
      });
    },
  };
}

/**
 * Destroys the sandboxes with `labels`; true when none is left. A server that is down or stopping
 * (a restart) is asked again once the client reconnects, for at most `waitMs`: a server that
 * started again has none of the old process's sandboxes. Past it, rejects with the last answer.
 */
async function destroyWhenBack(
  client: SandcrabClient,
  connects: ReturnType<typeof watchConnects>,
  labels: Record<string, string>,
  waitMs: number,
): Promise<boolean> {
  const until = Date.now() + waitMs;
  for (;;) {
    const seen = connects.count();
    try {
      return (await client.destroyByLabel(labels)).empty;
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (typeof code !== "string" || !RECONNECTING.has(code)) throw err;
      if (Date.now() >= until || !(await connects.since(seen, until))) throw err;
    }
  }
}

export function createSandcrabLauncher(o: SandcrabLauncherOptions): SandcrabLauncher {
  const { client, local } = o;
  const umask = o.umask === undefined ? DEFAULT_UMASK : o.umask;
  if (umask !== null && !/^0?[0-7]{3}$/.test(umask))
    throw new LauncherError("invalid_spec", `umask ${umask} is not an octal mask`);
  let caps: Capabilities | null = null;
  /** Stops the server announced (`shutdown`): a spawn that saw one end its process exits as lost. */
  let serverStops = 0;
  client.on("shutdown", () => {
    serverStops += 1;
  });
  const connects = watchConnects(client);
  let notReady: string | null = "The Sandcrab launcher has not read the server's capabilities yet.";
  /** Sandbox creates in flight, by group: `sweep` waits for them and stops what they start. */
  const creating = new Map<string, Set<{ swept: boolean; settled: Promise<unknown> }>>();

  const shape = (): SandboxShape => ({
    template: o.template,
    owner: o.owner,
    programDirs: o.programDirs ?? [],
    mountRoots: o.mountRoots,
    sandboxUser: o.sandboxUser,
    umask,
    maxMounts: caps?.max_mounts ?? DEFAULT_MAX_MOUNTS,
    nprocScope: caps?.nproc_scope ?? "sandbox",
    ttlMs: o.ttlMs ?? DEFAULT_TTL_MS,
  });

  /** Creates the sandbox; null when a sweep of its group ran meanwhile (then it is gone again). */
  async function create(
    spec: Parameters<SandcrabClient["createSandbox"]>[0],
    group: string,
    signal?: AbortSignal,
  ): Promise<Sandbox | null> {
    const entry = { swept: false, settled: Promise.resolve() as Promise<unknown> };
    const made = client.createSandbox(spec, signal ? { signal } : {});
    entry.settled = made.catch(() => null); // ignore: the caller reads the same rejection
    const set = creating.get(group) ?? new Set();
    creating.set(group, set);
    set.add(entry);
    try {
      const sb = await made;
      if (!entry.swept) return sb;
      await destroy(sb);
      return null;
    } finally {
      set.delete(entry);
      if (set.size === 0) creating.delete(group);
    }
  }

  async function destroy(sb: Sandbox): Promise<void> {
    try {
      await sb.destroy();
    } catch {
      // ignore: gone already, or the server is; its TTL ends it then
    }
  }

  function spawn(spec: LaunchSpec): LaunchHandle {
    if (spec.as.kind === "host") return local.spawn(spec);
    checkLaunchSpec(spec, "spawn");
    const group = groupFor(spec.as, "spawn");
    const s = shape();
    const sbSpec = checkedSandbox(spec, group, spec.label, s);
    const proc = {
      ...processOf(spec, s),
      stderrTailBytes: tailBytesFor(DEFAULT_STDERR_CHARS),
      stdin: spec.stdin ?? "end",
      ...(spec.input !== undefined ? { input: spec.input } : {}),
    };
    const stops = serverStops;
    return spawnInSandbox(
      proc,
      s.ttlMs,
      () => create(sbSpec, group),
      destroy,
      () => serverStops !== stops,
    );
  }

  async function exec(spec: ExecSpec): Promise<ExecOutcome> {
    if (spec.as.kind === "host") return local.exec(spec);
    checkLaunchSpec(spec, "exec");
    const group = groupFor(spec.as, "exec");
    const s = shape();
    const sbSpec = checkedSandbox(spec, group, "pool", s);
    const proc = processOf(spec, s);
    return runSandboxExec(spec, proc, s.ttlMs, (signal) => create(sbSpec, group, signal), destroy);
  }

  async function sweep(as: LaunchIdentity): Promise<boolean> {
    const group = groupFor(as, "sweep");
    const inFlight = [...(creating.get(group) ?? [])];
    for (const e of inFlight) e.swept = true;
    await Promise.all(inFlight.map((e) => e.settled));
    const labels = { [LABELS.owner]: o.owner, [LABELS.group]: group };
    return destroyWhenBack(client, connects, labels, o.reconnectWaitMs ?? DEFAULT_RECONNECT_WAIT_MS);
  }

  async function reap(orphan: { label: string; since: Date }): Promise<ReapResult> {
    try {
      const found = await client.listSandboxes({
        labels: { [LABELS.owner]: o.owner, [LABELS.label]: orphan.label },
        createdAfter: orphan.since,
      });
      if (found.length === 0) return "gone";
      await Promise.all(found.map((i) => destroy(client.sandbox(i.sandbox_id))));
      return "stopped";
    } catch {
      // ignore: not connected; recovery tries again at the next start
      return "unknown";
    }
  }

  function capabilities(): LauncherCapabilities {
    const backend = caps ? `sandcrab:${caps.backend}` : "sandcrab";
    const snap = client.capabilitiesSnapshot(o.template).isolation;
    let isolation = snap.ok ? { ok: true, reason: null } : { ok: false, reason: snap.reason };
    if (notReady) isolation = { ok: false, reason: notReady };
    else if (caps && !(caps.supports_host_dir_mounts && caps.supports_forwards))
      isolation = {
        ok: false,
        reason: "The Sandcrab server cannot mount folders or forward ports.",
      };
    const computer = isolation.ok
      ? {
          ok: false,
          reason: "Polvo's own computer checks do not run on the Sandcrab launcher yet.",
        }
      : isolation;
    return { backend, isolation, computer };
  }

  return {
    spawn,
    exec: (spec) => Promise.resolve().then(() => exec(spec)),
    sweep: (as) => Promise.resolve().then(() => sweep(as)),
    reap,
    capabilities,
    async ready(r = {}) {
      try {
        caps = await client.capabilities(o.template);
        if (r.selftest) await client.selftest(o.template);
        notReady = null;
      } catch (err) {
        notReady = `The Sandcrab server did not answer: ${(err as Error).message}`;
      }
    },
    async close() {
      try {
        await client.destroyByLabel({ [LABELS.owner]: o.owner });
      } catch {
        // ignore: the server is gone, and its sandboxes with it, or their TTL ends them
      }
    },
  };
}
