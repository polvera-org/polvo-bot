// Contract G8, design §6.9: `Sandbox.exec` runs repository code (a fix's checks) away from
// everything the space owns. Users mode only: a slot uid from POLVO_UNTRUSTED_POOL (never a space's
// uid), leased for one batch of steps. The steps run in a COPY of the session's committed tree in
// the slot's own folder, never in the checkout (R-01: no chown of anything the repository
// controls), with a HOME of its own, an env built from nothing, a network namespace of its own
// per step (a private loopback; the package registry only through a relay to the egress proxy:
// netns.ts), rlimits, and a timeout that kills the process group. Before and after each batch,
// every process of the slot uid is killed and its folders are emptied, as the slot (R-08); a slot
// that cannot be cleaned is never leased again. Output is redacted and only its last 64 KiB kept.
// The copy is a git repository of its own with the change's commits only (`copyHistory`), so a
// check can ask what changed; with a `base`, POLVO_CHECK_BASE names the merge base.
// With a `cache` key (github-loop design §2.1) the slot gets that key's cache for the batch:
// turbo's task cache and the pnpm store, kept between batches by the host (`lendCache`,
// `stowCache`). The key is per pull request, so what one pull request's code wrote reaches only
// that pull request's later checks.
// In development (`isolation=none`) there is no second uid, so `available()` says no and nothing
// runs. See `slot.ts` for the folder layout and the reasons.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { totalmem } from "node:os";
import path from "node:path";

import type { Logger, SandboxService, SandboxStep, SandboxStepResult, SpaceRef } from "@polvo/kernel";
import type { Launcher } from "@polvo/kernel/harness";
import { getSession, getWorkspace } from "@polvo/db";
import { isBranchName, type Workspaces } from "@polvo/workspaces";

import type { EngineConfig, SpaceRuntime } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import { egressPolicy } from "../egress/index.js";
import type { EgressProxy } from "../egress/index.js";
import type { SecretRedactor } from "../redact/index.js";
import {
  cacheDirOf,
  cleanSlot,
  copyCommitted,
  copyHistory,
  defaultSlotOps,
  ensureShim,
  lendCache,
  prepareSlot,
  resolveHead,
  runStep,
  sandboxEnv,
  slotPaths,
  SlotError,
  stowCache,
  sweepCaches,
  type SlotOps,
  type SlotPaths,
} from "./slot.js";
import type { StepNetwork } from "./runtime.js";

export { netnsArgv, NETNS_LAUNCHER, NETNS_SETUP_FAILED, type NetnsRelay } from "./netns.js";
export type { StepNetwork, StepRuntime } from "./runtime.js";
export {
  CACHE_MAX_AGE_MS,
  CACHE_MAX_BYTES,
  cacheDirOf,
  SANDBOX_OUTPUT_BYTES,
  SLOT_LIMITS,
  defaultSlotOps,
  killUidProcesses,
  slotExec,
  slotPaths,
  stopUidProcesses,
  uidHasProcesses,
  type RunResult,
  type SlotExec,
  type SlotOps,
} from "./slot.js";

export const MAX_SANDBOX_STEPS = 20;
/** `exec`'s `rev`: a full commit id only, never a ref name or anything git could read as an option. */
const REV_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** `exec`'s `baseRef`: a plain branch name, which becomes `refs/remotes/origin/<baseRef>` in the copy. */
const BASE_REF_RE = /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,199}$/;
/** `exec`'s `cache.key`: opaque to the engine, printable, at most 200 characters. */
const CACHE_KEY_RE = /^[\x21-\x7e]{1,200}$/;
/** The step env variable that names the merge base of the copy's head with `exec`'s `base`. */
export const CHECK_BASE_ENV = "POLVO_CHECK_BASE";

/** What `exec` needs to know about the session. */
export interface SandboxSession {
  checkoutPath: string | null;
  /** `workspaces.managed_by_plugin` of the session's workspace; null when none or unmanaged. */
  managedByPlugin: string | null;
}

export interface SandboxDeps {
  config: Pick<EngineConfig, "isolation" | "untrustedPool" | "sandboxRegistry" | "dataDir" | "sandboxConcurrency">;
  spaces: { resolve(space: SpaceRef): Promise<Pick<SpaceRuntime, "runAs">> };
  workspaces: Pick<Workspaces, "isRunning">;
  redactor: Pick<SecretRedactor, "redact">;
  egress?: EgressProxy | null;
  log: Logger;
  /** Default: the database. */
  session?: (space: SpaceRef, sessionId: string) => Promise<SandboxSession | null>;
  /** Starts the slot's commands. Default: the bound one (`currentLauncher`). Unused with `ops`. */
  launcher?: Launcher;
  /** Default: the real host (the launcher, node:fs). */
  ops?: SlotOps;
  /** Default `CACHE_MAX_BYTES`. */
  cacheMaxBytes?: number;
  /** Default: the clock. */
  now?: () => Date;
  /** Batches that run at once, across spaces; more wait. Default from `config.sandboxConcurrency`. */
  concurrency?: number;
}

/** The memory a sandbox batch is given room for (a monorepo's `check:changed` peaks near 2 GiB). */
export const SANDBOX_BATCH_MEMORY = 2.5 * 1024 ** 3;

/** The container's memory limit: cgroup v2 `memory.max`, else v1, else the host's memory. */
export function memoryLimit(read: (file: string) => string = (f) => readFileSync(f, "utf8"), total = totalmem()): number {
  for (const file of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
    try {
      const n = Number(read(file).trim());
      // "max", or v1's "unlimited" (a huge number): no limit of the container's own.
      if (Number.isFinite(n) && n > 0 && n < total) return n;
    } catch {
      // ignore: not there (no cgroup file of this version)
    }
  }
  return total;
}

/**
 * How many batches run at once: `configured` (the config's `sandboxConcurrency`, from
 * POLVO_SANDBOX_CONCURRENCY) when a positive integer, else one per `SANDBOX_BATCH_MEMORY` of the
 * memory limit, at least 1. Parallel checks past the memory limit get OOM-killed, and take the
 * database connections of the container with them.
 */
export function sandboxConcurrency(configured: number | undefined, memory: () => number = memoryLimit): number {
  if (configured !== undefined && Number.isInteger(configured) && configured > 0) return configured;
  return Math.max(1, Math.floor(memory() / SANDBOX_BATCH_MEMORY));
}

/** At most `size` holders at once; the rest wait in order. */
export class Gate {
  private held = 0;
  private waiting: (() => void)[] = [];
  constructor(private readonly size: number) {}
  /** In at once when there is room. */
  tryEnter(): boolean {
    if (this.held >= this.size) return false;
    this.held++;
    return true;
  }
  async enter(): Promise<void> {
    if (!this.tryEnter()) await new Promise<void>((resolve) => this.waiting.push(resolve));
  }
  leave(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.held--;
  }
  get queued(): number {
    return this.waiting.length;
  }
}

/** Slot uids of the untrusted pool, leased one batch at a time; waiters queue. */
export class SlotPool {
  private free: number[];
  private waiting: { resolve: (uid: number) => void; reject: (e: Error) => void }[] = [];
  private readonly quarantined = new Set<number>();
  private readonly size: number;
  constructor(first: number, last: number) {
    this.free = Array.from({ length: last - first + 1 }, (_, i) => first + i);
    this.size = this.free.length;
  }
  async lease(): Promise<number> {
    if (this.quarantined.size >= this.size) throw noSlots();
    const uid = this.free.shift();
    if (uid !== undefined) return uid;
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
  }
  release(uid: number): void {
    const next = this.waiting.shift();
    if (next) next.resolve(uid);
    else this.free.push(uid);
  }
  /** Never leased again (until a restart): it could not be cleaned. */
  quarantine(uid: number): void {
    this.quarantined.add(uid);
    if (this.quarantined.size >= this.size) for (const w of this.waiting.splice(0)) w.reject(noSlots());
  }
  get quarantinedUids(): number[] {
    return [...this.quarantined];
  }
}

const noSlots = () =>
  new EngineError(
    "unavailable",
    "Every sandbox slot is out of use because one could not be cleaned. Check `pgrep -u <slot uid>` on the host, then restart polvo-api.",
  );

async function dbSession(space: SpaceRef, sessionId: string): Promise<SandboxSession | null> {
  const session = await getSession(space, sessionId);
  if (!session) return null;
  const ws = session.workspaceId ? await getWorkspace(space, session.workspaceId) : null;
  return { checkoutPath: session.checkoutPath, managedByPlugin: ws?.managedByPlugin ?? null };
}

export function createSandbox(d: SandboxDeps): SandboxService {
  const { config } = d;
  const ops = d.ops ?? defaultSlotOps(d.launcher);
  const lookup = d.session ?? dbSession;
  const now = d.now ?? (() => new Date());
  const cacheOf = (space: SpaceRef, pluginId: string, key: string) =>
    cacheDirOf(config.dataDir, { spaceId: space.id, pluginId, key });
  const pool = config.untrustedPool
    ? new SlotPool(config.untrustedPool.first, config.untrustedPool.last)
    : null;
  const gate = new Gate(d.concurrency ?? sandboxConcurrency(config.sandboxConcurrency));

  const available: SandboxService["available"] = () => {
    if (config.isolation === "none")
      return {
        ok: false,
        kind: "development",
        reason:
          "This install runs in development mode, where repository code would run as your own user.",
      };
    if (!pool)
      return {
        ok: false,
        kind: "not_configured",
        reason:
          "This install has no sandbox users: POLVO_UNTRUSTED_POOL is not set. Add a uid range for sandboxed checks (for example 62001-62004), set it up as deploy/workspace/README.md#sandboxed-checks-github-auto-fix says and restart polvo-api.",
      };
    return { ok: true };
  };

  function checkSteps(steps: readonly SandboxStep[]) {
    if (!steps?.length || steps.length > MAX_SANDBOX_STEPS)
      throw new EngineError("invalid", `Give 1 to ${MAX_SANDBOX_STEPS} steps.`);
    for (const s of steps)
      if (typeof s.command !== "string" || !s.command.trim() || !["off", "registry"].includes(s.network))
        throw new EngineError("invalid", "Each step needs a command and a network of off or registry.");
  }

  /** R-11: only the plugin that manages the session's workspace may run code against it. */
  async function checkSession(space: SpaceRef, q: { pluginId: string; sessionId: string }): Promise<string> {
    const session = await lookup(space, q.sessionId);
    if (!session) throw new EngineError("not_found", "That session does not exist.");
    if (!q.pluginId || session.managedByPlugin !== q.pluginId)
      throw new EngineError("refused", "That session is not in a workspace this plugin manages.", {
        reason: "not_managed",
      });
    if (!session.checkoutPath) throw new EngineError("no_checkout", "That session has no checkout to run in.");
    if (d.workspaces.isRunning(session.checkoutPath)) throw new EngineError("busy", "A run holds the checkout.");
    const gitDir = path.join(session.checkoutPath, ".git");
    const st = await ops.lstat(gitDir);
    if (!st || st.isSymbolicLink() || !st.isDirectory())
      throw new EngineError("refused", "That checkout has no repository of its own to copy.", { reason: "no_git_dir" });
    return gitDir;
  }

  async function step(
    p: SlotPaths,
    uid: number,
    s: SandboxStep,
    env: Record<string, string>,
    signal: AbortSignal | undefined,
  ): Promise<SandboxStepResult> {
    // A random token per step: the proxy URL carries it, and pool users can reach the proxy too.
    const token = `sandbox-${randomBytes(16).toString("hex")}`;
    const stepEnv = { ...env };
    // The step has a network of its own (netns.ts); the proxy is reached through a relay to its
    // unix socket, at the address the proxy URL names. Without the socket the step does not run.
    let network: StepNetwork = { kind: "none" };
    if (s.network === "registry" && d.egress) {
      const socket = d.egress.socketPath();
      if (!socket) throw new SlotError("the egress proxy has no unix socket for sandbox steps");
      d.egress.grant(
        token,
        egressPolicy({
          runId: token,
          network: "off",
          modelHosts: [],
          extraAllow: config.sandboxRegistry ?? ["registry.npmjs.org"],
        }),
      );
      const proxy = d.egress.proxyUrl(token);
      network = { kind: "proxy", socket, port: Number(new URL(proxy).port) };
      Object.assign(stepEnv, { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy });
    }
    const started = Date.now();
    try {
      const r = await runStep(ops, { p, uid, command: s.command, env: stepEnv, timeoutMs: s.timeoutMs, network, ...(signal ? { signal } : {}) });
      return {
        command: s.command,
        exitCode: r.code,
        timedOut: r.timedOut,
        output: d.redactor.redact(r.output),
        durationMs: Date.now() - started,
      };
    } finally {
      d.egress?.revoke(token);
      // Nothing of a step survives into the next one (R-08).
      // ignore: the batch's end cleans the slot again, and quarantines one it cannot clean
      await ops.killUid(uid).catch(() => false);
    }
  }

  return {
    available,

    async exec(space, q) {
      const ok = available();
      if (!ok.ok) throw new EngineError("unavailable", ok.reason);
      checkSteps(q.steps);
      if (q.rev !== undefined && !REV_RE.test(q.rev))
        throw new EngineError("invalid", "A revision to copy is a full commit id.");
      if (q.base !== undefined && !REV_RE.test(q.base))
        throw new EngineError("invalid", "A base is a full commit id.");
      if (q.baseRef !== undefined && (!BASE_REF_RE.test(q.baseRef) || !isBranchName(q.baseRef)))
        throw new EngineError("invalid", "A base branch is a plain branch name.");
      if (q.cache !== undefined && !CACHE_KEY_RE.test(q.cache.key))
        throw new EngineError("invalid", "A cache key is 1 to 200 printable characters.");
      const gitDir = await checkSession(space, q);
      const rt = await d.spaces.resolve(space);

      if (!gate.tryEnter()) {
        d.log.info({ queued: gate.queued + 1 }, "sandbox: waiting for a running batch to end");
        const queued = q.onQueued?.();
        try {
          await gate.enter();
        } finally {
          queued?.();
        }
      }
      try {
        // Stopped while it waited: nothing runs, and nothing is prepared only to fail as aborted.
        if (q.signal?.aborted) return { steps: [] };
        // The bound starts now that the batch has its slot (soak1 re-run defect 2).
        const bound = q.boundMs !== undefined ? AbortSignal.timeout(q.boundMs) : null;
        const both = bound ? (q.signal ? AbortSignal.any([q.signal, bound]) : bound) : q.signal;
        const out = await batch(space, { ...q, ...(both ? { signal: both } : {}) }, gitDir, rt, both ? { signal: both } : {});
        return bound?.aborted ? { ...out, boundHit: true } : out;
      } finally {
        gate.leave();
      }
    },

    async dropCache(space, q) {
      if (!CACHE_KEY_RE.test(q.key)) throw new EngineError("invalid", "A cache key is 1 to 200 printable characters.");
      // A cache lent to a running batch is not here; it comes back after it and ages out.
      await ops.rmTree(cacheOf(space, q.pluginId, q.key));
    },
  };

  async function batch(
    space: SpaceRef,
    q: Parameters<SandboxService["exec"]>[1],
    gitDir: string,
    rt: Pick<SpaceRuntime, "runAs">,
    signal: { signal?: AbortSignal },
  ): Promise<Awaited<ReturnType<SandboxService["exec"]>>> {
    const uid = await pool!.lease();
    let p: SlotPaths = slotPaths(config.dataDir, uid);
    const results: SandboxStepResult[] = [];
    const cacheDir = q.cache ? cacheOf(space, q.pluginId, q.cache.key) : null;
    let keepCache = false;
    try {
      await ensureShim(ops, config.dataDir);
      p = await prepareSlot(ops, config.dataDir, uid);
      if (cacheDir) {
        // A cache that cannot be lent is only slower: the batch runs without it.
        await sweepCaches(ops, config.dataDir, now()).catch((err: unknown) =>
          d.log.warn({ err }, "sandbox: could not sweep old caches"),
        );
        await lendCache(ops, p, uid, cacheDir).catch((err: unknown) =>
          d.log.warn({ uid, err }, "sandbox: could not lend a cache to the slot"),
        );
        keepCache = true;
      }
      const rev = q.rev ?? (await resolveHead(ops, { gitDir, sourceAs: rt.runAs }));
      await copyCommitted(ops, { gitDir, rev, sourceAs: rt.runAs, p, uid, ...signal });
      const history = await copyHistory(ops, {
        gitDir,
        rev,
        ...(q.base ? { base: q.base } : {}),
        ...(q.baseRef ? { baseRef: q.baseRef } : {}),
        sourceAs: rt.runAs,
        p,
        uid,
        ...signal,
      });
      const env = { ...sandboxEnv(config.dataDir, p), ...(history.base ? { [CHECK_BASE_ENV]: history.base } : {}) };
      for (const s of q.steps) {
        if (q.signal?.aborted) break;
        const r = await step(p, uid, s, env, q.signal);
        results.push(r);
        if ((r.timedOut || r.exitCode !== 0) && !s.continueOnFailure) break;
      }
      return { steps: results };
    } catch (err) {
      // Stopped while the slot was prepared (the caller, or the bound): not a broken sandbox. What
      // ran is the answer, and `exec` says whether the bound stopped it; the caller retries later.
      if (err instanceof SlotError && signal.signal?.aborted) {
        d.log.info({ uid, err }, "sandbox: stopped while the slot was prepared");
        return { steps: results };
      }
      if (err instanceof SlotError) {
        d.log.warn({ uid, err }, "sandbox: could not prepare the slot");
        throw new EngineError(
          "unavailable",
          `The sandbox could not be prepared: ${d.redactor.redact(err.message)}`,
          undefined,
          { cause: err },
        );
      }
      throw err;
    } finally {
      // The cache goes back before the wipe; a slot that cannot be cleaned loses it.
      if (cacheDir && keepCache) {
        const kept = await stowCache(ops, p, uid, cacheDir, {
          now: now(),
          ...(d.cacheMaxBytes !== undefined ? { maxBytes: d.cacheMaxBytes } : {}),
        }).catch((err: unknown) => {
          d.log.warn({ uid, err }, "sandbox: could not keep the slot's cache");
          return "refused" as const;
        });
        if (kept !== "kept") d.log.info({ uid, why: kept }, "sandbox: the slot's cache was dropped");
      }
      const clean = await cleanSlot(ops, p, uid).catch((err: unknown) => {
        d.log.warn({ uid, err }, "sandbox: cleaning the slot failed");
        return false;
      });
      if (clean) pool!.release(uid);
      else {
        pool!.quarantine(uid);
        d.log.error({ uid }, "sandbox: a slot could not be cleaned; it is out of use until polvo-api restarts");
      }
    }
  }
}
