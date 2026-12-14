// `POLVO_ISOLATION=sandcrab` (docs/plans/sandcrab-adoption.design.md, phase 3): each harness run
// starts in a Sandcrab sandbox of its own, as the space's own uid, through the launcher bound for
// runs (`bindRunLauncher`). Everything else (git, checks, memory commands, sign-ins, installs,
// probes, sweeps) stays on the local launcher, and so do the uid pools, the firewall and the
// holds: `sandcrab` is `users` plus this. Nothing here runs with `users` or `none`. One addition to
// the local launcher: a sweep of a space's run user also destroys that uid's sandboxes
// (`withSandboxSweep`), so a sandbox whose destroy failed never passes for a clear uid.
//
// Mount roots come from this file, never from a run: the data folders by name and the harness
// root read-only (decision Q4), the same list as the server's `[[mount_roots]]`
// (deploy/sandcrab/server.toml). The adapter refuses a folder outside them before a sandbox is
// made, and the server refuses it again.
import { existsSync } from "node:fs";
import path from "node:path";

import { HARNESS_ROOT } from "@polvo/engine";
import type { Launcher, LaunchIdentity } from "@polvo/kernel/harness";
import {
  createSandcrabLauncher,
  openSandcrab,
  recoverSandboxes,
  sandcrabStatus,
  type MountRoot,
  type SandcrabClient,
  type SandcrabServerStatus,
} from "@polvo/launcher-sandcrab";
import type { Logger } from "pino";

import type { SandcrabSettings, UidRange } from "./config.js";

/**
 * The data folders a run's folders live in, by name: what `enginePaths` (repos, checkouts,
 * scratch, memory, agent-home, harness-state, runs, authority) and the sandbox slots (untrusted) make under
 * the data folder. Never the data folder itself: its database and keys stay out.
 */
export const SANDCRAB_DATA_FOLDERS = [
  "repos",
  "checkouts",
  "scratch",
  "memory",
  "agent-home",
  "harness-state",
  "runs",
  "untrusted",
  "authority",
] as const;

/** The mount roots: each data folder read-write, the harness root read-only. `dataDir` is real. */
export function sandcrabMountRoots(dataDir: string, harnessRoot: string = HARNESS_ROOT): MountRoot[] {
  return [
    ...SANDCRAB_DATA_FOLDERS.map((name): MountRoot => ({ path: path.join(dataDir, name), mode: "rw" })),
    { path: harnessRoot, mode: "ro" },
  ];
}

/** A space's run: a run identity with a run user. Only those go to a sandbox. */
const isSpaceRun = (as: LaunchIdentity): boolean => as.kind === "run" && as.runAs !== null;

/**
 * The launcher harness runs start through: a run with a run user (every run of a space under
 * `users`) in its sandbox, anything else on the local launcher as before: the plugins' own checks
 * (Cursor's tools and resume checks, an ACP probe) run with no run user in a temporary folder.
 */
export function harnessRunLauncher(sandbox: Launcher, local: Launcher): Launcher {
  const pick = (as: LaunchIdentity) => (isSpaceRun(as) ? sandbox : local);
  return {
    spawn: (spec) => pick(spec.as).spawn(spec),
    exec: (spec) => pick(spec.as).exec(spec),
    sweep: (as, o) => pick(as).sweep(as, o),
    // A sandbox's run left no pid; a local one did.
    reap: (orphan) => (orphan.pid !== undefined ? local : sandbox).reap(orphan),
    capabilities: () => sandbox.capabilities(),
  };
}

/**
 * `local`, with the sandboxes of a space's run user in its sweep (review m1): a sweep of a uid of
 * `agentPool` (null: of any run user) destroys that uid's sandboxes too, by `polvo.group`, and is
 * clear only when both are. A server that is restarting is asked again once the client is back
 * (the adapter waits a few seconds for it); one that still does not answer counts as not clear:
 * the engine's guard (review N2) and purge then refuse, as for a process that would not stop, and
 * the space's next run sweeps again before it starts. Every other call, and
 * the sweep of any other uid (a sandbox slot, the sign-in user), is the local launcher's alone.
 */
export function withSandboxSweep(local: Launcher, sandbox: Launcher, agentPool: UidRange | null): Launcher {
  const isRunUser = (as: LaunchIdentity): boolean => {
    if (as.kind !== "run" || as.runAs === null) return false;
    return !agentPool || (as.runAs.uid >= agentPool.first && as.runAs.uid <= agentPool.last);
  };
  return {
    spawn: (spec) => local.spawn(spec),
    exec: (spec) => local.exec(spec),
    async sweep(as, o) {
      if (!isRunUser(as)) return local.sweep(as, o);
      const sandboxes = await sandbox.sweep(as, o).catch(() => false); // ignore: no answer counts as not clear
      const processes = await local.sweep(as, o);
      return sandboxes && processes;
    },
    reap: (orphan) => local.reap(orphan),
    capabilities: () => local.capabilities(),
  };
}

export interface SandcrabRuns {
  /** What `bindRunLauncher` gets. */
  launcher: Launcher;
  /** What `bindLauncher` gets, and the engine: the local launcher with `withSandboxSweep`. */
  local: Launcher;
  /** The server as it answers now. Never rejects. */
  status: () => Promise<SandcrabServerStatus>;
  /** Destroys this owner's sandboxes and closes the client. Never rejects. */
  close(): Promise<void>;
}

export interface StartSandcrabOptions {
  settings: SandcrabSettings;
  /** The data folder, by its real path (compose resolves it). */
  dataDir: string;
  local: Launcher;
  /** The space run users' uids, whose sweep also destroys their sandboxes. Default null: every run user. */
  agentPool?: UidRange | null;
  log: Pick<Logger, "info" | "warn" | "error">;
  /** This process's start: recovery leaves alone what it made itself. */
  startedAt: Date;
  /** The harness CLIs' root. Default `/opt/polvo-harness`. */
  harnessRoot?: string;
  /** Replaces `openSandcrab` (tests: a fake client). */
  open?: (o: { socketPath: string; template: string }) => Promise<{ client: SandcrabClient }>;
}

/**
 * Connects, checks the server can run polvo's runs (it throws a `SandcrabStartError` saying what
 * to check: never a fallback to `users`), builds the Sandcrab launcher around `local`, and
 * destroys what an earlier process of this install left (`recoverSandboxes`, by the owner label).
 */
export async function startSandcrab(o: StartSandcrabOptions): Promise<SandcrabRuns> {
  const { settings, log } = o;
  const open = o.open ?? openSandcrab;
  const { client } = await open({ socketPath: settings.socketPath, template: settings.template });
  const harnessRoot = o.harnessRoot ?? HARNESS_ROOT;
  const sandbox = createSandcrabLauncher({
    client,
    local: o.local,
    template: settings.template,
    owner: settings.owner,
    mountRoots: sandcrabMountRoots(o.dataDir, harnessRoot),
    // The CLIs every run starts from; absent outside the workspace container.
    programDirs: existsSync(harnessRoot) ? [harnessRoot] : [],
    sandboxUser: "runAs",
  });
  await sandbox.ready();
  try {
    const r = await recoverSandboxes(client, { owner: settings.owner, before: o.startedAt });
    log.info(
      { owner: settings.owner, found: r.found, destroyed: r.destroyed, remaining: r.remaining.length, runs: r.runs },
      "sandcrab: sandboxes of an earlier process destroyed",
    );
  } catch (err) {
    // Their TTL ends them; the runs they held are recovered as interrupted like any other.
    log.warn({ err, owner: settings.owner }, "sandcrab: could not list the sandboxes of an earlier process");
  }
  log.info(
    { socket: settings.socketPath, template: settings.template, owner: settings.owner },
    "sandcrab: harness runs start in Sandcrab sandboxes",
  );
  let closed: Promise<void> | null = null;
  const pool = o.agentPool ?? null;
  return {
    launcher: harnessRunLauncher(sandbox, o.local),
    local: withSandboxSweep(o.local, sandbox, pool),
    status: () => sandcrabStatus(client, settings),
    close() {
      closed ??= (async () => {
        await sandbox.close();
        await client.close().catch(() => undefined); // ignore: closing; the server ends what is left
      })();
      return closed;
    },
  };
}
