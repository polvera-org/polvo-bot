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
//
// At start, once the page toolchain is in the harness root (compose/site-kit-export.ts),
// `checkPolvoSite` runs `polvo-site --help` in a sandbox, so a run that could not build a page
// shows in the log and in `polvo verify` instead of in an agent's report (issue #84).
import { existsSync } from "node:fs";
import path from "node:path";

import { errorMessage } from "@polvo/base";
import { HARNESS_ROOT } from "@polvo/engine";
import type { RunAs } from "@polvo/kernel";
import { runIdentity, type ExecOutcome, type Launcher, type LaunchIdentity } from "@polvo/kernel/harness";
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
 * the data folder. Never the data folder itself: its database, keys and pages stay out.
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

/** Whether `polvo-site` runs in a sandbox (issue #84), as `polvo verify` says it. */
export interface PolvoSiteCheck {
  ok: boolean;
  /** Why not, naming the missing piece. Null when it ran. */
  reason: string | null;
}

/** The sandbox the check runs in, and what a sweep finds it by: never a space's group. */
const POLVO_SITE_CHECK = "check:polvo-site";
const firstLine = (text: string) => text.trim().split("\n").find((l) => l.trim())?.trim().slice(0, 300) ?? "";

/**
 * Runs `polvo-site --help` in a sandbox as `as`, with `buildPath` first on its PATH, as a run
 * starts it: a sandbox has only what its image and the harness root hold, so a toolchain that is
 * fine for this process can still be missing there. Null when it ran; otherwise why not.
 */
export async function checkPolvoSite(
  sandbox: Launcher,
  o: { buildPath: readonly string[]; as: RunAs; timeoutMs?: number },
): Promise<string | null> {
  const PATH = [...o.buildPath, "/usr/bin", "/bin"].join(":");
  const timeoutMs = o.timeoutMs ?? 60_000;
  let r: ExecOutcome;
  try {
    r = await sandbox.exec({
      label: POLVO_SITE_CHECK,
      argv: ["polvo-site", "--help"],
      env: { PATH },
      cwd: "/",
      as: runIdentity(o.as, POLVO_SITE_CHECK),
      timeoutMs,
      // `timeoutMs` counts from the sandbox's start; the signal also bounds its creation, which
      // the API's start awaits.
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return `polvo-site could not be started in a sandbox: ${errorMessage(err)}`;
  }
  if (r.code === 0) return null;
  const where = `in a sandbox as uid ${o.as.uid}`;
  // The check runs once, at start, and `polvo verify` shows what it found: running verify again
  // shows the same result, so the next step for a passing hiccup is a restart.
  if (r.unavailable)
    return `the Sandcrab server did not make a sandbox to run polvo-site in (as uid ${o.as.uid}); restart polvo once it answers: this check runs only at start`;
  if (r.spawnError) return `polvo-site could not be started ${where}: ${r.spawnError}`;
  if (r.timedOut || r.aborted)
    return `polvo-site --help did not finish ${where} within ${timeoutMs} ms; restart polvo once the Sandcrab server answers: this check runs only at start`;
  const said = firstLine(r.stderr);
  if (r.code === 127)
    return `polvo-site is not on a run's PATH ${where} (exit 127${said ? `: ${said}` : ""}). PATH: ${PATH}`;
  return `polvo-site --help failed ${where} (exit ${r.code ?? r.signal}${said ? `: ${said}` : ""})`;
}

export interface SandcrabRuns {
  /** What `bindRunLauncher` gets. */
  launcher: Launcher;
  /** What `bindLauncher` gets, and the engine: the local launcher with `withSandboxSweep`. */
  local: Launcher;
  /** The server as it answers now, with the last `checkPolvoSite` once there is one. Never rejects. */
  status: () => Promise<SandcrabServerStatus & { polvoSite?: PolvoSiteCheck }>;
  /**
   * Runs `checkPolvoSite` as the first uid of the agent pool, or, with `problem` (the toolchain
   * could not be exported), runs nothing and fails with it. Logs an error when it fails, and
   * keeps the result for `status`. Never rejects.
   */
  checkPolvoSite(o: { buildPath: readonly string[]; problem: string | null }): Promise<PolvoSiteCheck>;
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
  let polvoSite: PolvoSiteCheck | null = null;
  const pool = o.agentPool ?? null;
  return {
    launcher: harnessRunLauncher(sandbox, o.local),
    local: withSandboxSweep(o.local, sandbox, pool),
    status: async () => {
      const s = await sandcrabStatus(client, settings);
      return polvoSite ? { ...s, polvoSite } : s;
    },
    async checkPolvoSite(c) {
      const reason =
        c.problem ??
        (pool
          ? await checkPolvoSite(sandbox, { buildPath: c.buildPath, as: { uid: pool.first, gid: pool.first } })
          : "there is no agent pool to run it as");
      polvoSite = { ok: reason === null, reason };
      if (reason === null) log.info("sandcrab: polvo-site runs in a sandbox");
      else log.error({ reason }, "sandcrab: polvo-site cannot run in a sandbox, so agents cannot build pages");
      return polvoSite;
    },
    close() {
      closed ??= (async () => {
        await sandbox.close();
        await client.close().catch(() => undefined); // ignore: closing; the server ends what is left
      })();
      return closed;
    },
  };
}
