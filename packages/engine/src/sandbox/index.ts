// Contract G8, design §6.9: `Sandbox.exec` runs repository code (a fix's checks) away from
// everything the space owns. Users mode only: a slot uid from POLVO_UNTRUSTED_POOL (never a space's
// uid), a HOME of its own wiped before and after, an env built from nothing, no network or only
// the package registry, prlimit caps, and a timeout that kills the whole process group. Output is
// redacted and only its last 64 KiB kept. In development (`isolation=none`) there is no second
// uid, so `available()` says no and nothing runs.
import { spawn } from "node:child_process";
import { chown, lstat, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";

import type { Logger, SandboxService, SpaceRef } from "@polvo/kernel";
import { getSession } from "@polvo/db";
import { privilegedCommand } from "@polvo/workspaces";
import type { RunAs, Workspaces } from "@polvo/workspaces";

import { inSpace } from "../core/context.js";
import type { EngineConfig, SpaceRuntime, Spaces } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import { egressPolicy } from "../egress/index.js";
import type { EgressProxy } from "../egress/index.js";
import type { SecretRedactor } from "../redact/index.js";

export const SANDBOX_OUTPUT_BYTES = 64 * 1024;
const PATH = "/usr/local/bin:/usr/bin:/bin";
const PRLIMIT = "/usr/bin/prlimit";

export interface SandboxDeps {
  config: EngineConfig;
  spaces: Spaces;
  workspaces: Workspaces;
  redactor: SecretRedactor;
  egress?: EgressProxy | null;
  log: Logger;
}

/** Slot uids of the untrusted pool, leased one command at a time; waiters queue. */
export class SlotPool {
  private free: number[];
  private waiting: ((uid: number) => void)[] = [];
  constructor(first: number, last: number) {
    this.free = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  }
  async lease(): Promise<number> {
    const uid = this.free.shift();
    if (uid !== undefined) return uid;
    return new Promise((resolve) => this.waiting.push(resolve));
  }
  release(uid: number): void {
    const next = this.waiting.shift();
    if (next) next(uid);
    else this.free.push(uid);
  }
}

/** Keeps the last `max` bytes. */
function tail(max: number) {
  let chunks: Buffer[] = [];
  let size = 0;
  return {
    push(b: Buffer) {
      chunks.push(b);
      size += b.length;
      while (size - chunks[0]!.length >= max) size -= chunks.shift()!.length;
    },
    text(): string {
      const all = Buffer.concat(chunks);
      chunks = [];
      return all.subarray(Math.max(0, all.length - max)).toString("utf8");
    },
  };
}

async function chownTree(root: string, uid: number, gid: number): Promise<void> {
  const walk = async (p: string): Promise<void> => {
    const st = await lstat(p);
    await chown(p, uid, gid).catch(() => undefined);
    if (st.isDirectory() && !st.isSymbolicLink())
      for (const e of await readdir(p)) await walk(path.join(p, e));
  };
  await walk(root);
}

export function createSandbox(d: SandboxDeps): SandboxService {
  const { config } = d;
  const pool = config.untrustedPool
    ? new SlotPool(config.untrustedPool.first, config.untrustedPool.last)
    : null;

  function available(): { ok: true } | { ok: false; reason: string } {
    if (config.isolation === "none")
      return {
        ok: false,
        reason:
          "This install runs in development mode, where repository code would run as your own user.",
      };
    if (!pool)
      return {
        ok: false,
        reason:
          "POLVO_UNTRUSTED_POOL is not set. Add a uid range for sandboxed checks (for example 62001-62004) and rerun deploy.sh install.",
      };
    return { ok: true };
  }

  return {
    available,

    async exec(space: SpaceRef, q) {
      const ok = available();
      if (!ok.ok) throw new EngineError("unavailable", ok.reason);
      const session = await inSpace(space, (db) => getSession(db, q.sessionId));
      if (!session?.checkoutPath)
        throw new EngineError("no_checkout", "That session has no checkout to run in.");
      if (d.workspaces.isRunning(session.checkoutPath))
        throw new EngineError("busy", "A run holds the checkout.");
      const rt: SpaceRuntime = await d.spaces.resolve(space);
      const checkout = session.checkoutPath;
      const uid = await pool!.lease();
      const slot: RunAs = { uid, gid: uid };
      const home = path.join(config.dataDir, "untrusted", `slot-${uid}`, "home");
      const token = `sandbox-${q.sessionId}-${uid}`;
      const wipe = async () => {
        await d.workspaces.removeDirectory({ path: home, runAs: slot }).catch(() => undefined);
        await rm(home, { recursive: true, force: true }).catch(() => undefined);
      };
      try {
        await wipe();
        await mkdir(home, { recursive: true, mode: 0o700 });
        await chown(home, uid, uid);
        await chownTree(checkout, uid, uid);
        const env: Record<string, string> = {
          PATH,
          HOME: home,
          CI: "1",
          npm_config_ignore_scripts: "true",
          LANG: "C.UTF-8",
        };
        if (q.network === "registry" && d.egress) {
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
          Object.assign(env, { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy });
        }
        const limits = ["--nproc=512", "--as=4294967296", "--fsize=1073741824", "--nofile=4096"];
        const cmd = privilegedCommand(PRLIMIT, [...limits, "--", "/bin/sh", "-c", q.command], slot);
        const out = tail(SANDBOX_OUTPUT_BYTES);
        let timedOut = false;
        const exitCode = await new Promise<number | null>((resolve) => {
          const child = spawn(cmd.bin, cmd.args, {
            cwd: checkout,
            env,
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
          });
          const killGroup = () => {
            try {
              if (child.pid) process.kill(-child.pid, "SIGKILL");
            } catch {
              // already gone
            }
          };
          const timer = setTimeout(() => {
            timedOut = true;
            killGroup();
          }, Math.max(1000, q.timeoutMs));
          const onAbort = () => killGroup();
          q.signal?.addEventListener("abort", onAbort, { once: true });
          child.stdout.on("data", (b: Buffer) => out.push(b));
          child.stderr.on("data", (b: Buffer) => out.push(b));
          child.on("error", () => resolve(null));
          child.on("close", (code) => {
            clearTimeout(timer);
            q.signal?.removeEventListener("abort", onAbort);
            killGroup(); // anything it left in its group
            resolve(code);
          });
        });
        return { exitCode, timedOut, output: d.redactor.redact(out.text()) };
      } finally {
        d.egress?.revoke(token);
        if (rt.runAs) await chownTree(checkout, rt.runAs.uid, rt.gid ?? rt.runAs.gid).catch(() => undefined);
        await wipe();
        pool!.release(uid);
      }
    },
  };
}
