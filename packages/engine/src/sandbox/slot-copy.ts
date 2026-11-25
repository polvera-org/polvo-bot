// The copy a batch's steps run in, and the steps themselves (slot.ts has the reasons): the
// committed tree (`copyCommitted`), the change's history (`copyHistory`) and one step (`runStep`).
import { spawn } from "node:child_process";
import path from "node:path";

import { holdRunUser } from "@polvo/kernel/harness";
import { buildGitEnv, type RunAs } from "@polvo/workspaces";

import type { StepNetwork } from "./runtime.js";
import { SlotError } from "./slot-dirs.js";
import type { SlotOps, SlotPaths } from "./slot.js";
import { run, tail } from "./slot-procs.js";
import type { RunResult } from "./slot-procs.js";
import {
  BASE_PATH,
  HISTORY_INIT_SCRIPT,
  HISTORY_PACK_SCRIPT,
  HISTORY_PLAN_SCRIPT,
  HOUSEKEEPING_TIMEOUT_MS,
  STEP_SCRIPT,
} from "./slot-scripts.js";

export const SANDBOX_OUTPUT_BYTES = 64 * 1024;
const COPY_TIMEOUT_MS = 5 * 60_000;
/** At most this many commits between the merge base and the head go into the copy's history. */
export const MAX_HISTORY_COMMITS = 1000;

interface PipeEnd {
  cmd: { bin: string; args: string[] };
  cwd: string;
  env: Record<string, string>;
}

/**
 * `from`'s stdout into `to`'s stdin, each in its own process group, both killed on the timeout or
 * the signal. `input`: written to `from`'s stdin. The tail of each side's stderr is kept.
 */
function pipeline(
  from: PipeEnd & { input?: string },
  to: PipeEnd,
  o: { timeoutMs: number; signal?: AbortSignal },
): Promise<{ from: number | null; to: number | null; timedOut: boolean; errs: { from: string; to: string } }> {
  const errs = { from: tail(4096), to: tail(4096) };
  return new Promise((resolve) => {
    const a = spawn(from.cmd.bin, from.cmd.args, { cwd: from.cwd, env: from.env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const b = spawn(to.cmd.bin, to.cmd.args, { cwd: to.cwd, env: to.env, detached: true, stdio: ["pipe", "ignore", "pipe"] });
    let timedOut = false;
    const codes: { from?: number | null; to?: number | null } = {};
    const kill = () => {
      for (const c of [a, b])
        try {
          if (c.pid) process.kill(-c.pid, "SIGKILL");
        } catch {
          // ignore: already gone
        }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, o.timeoutMs);
    const onAbort = () => kill();
    o.signal?.addEventListener("abort", onAbort, { once: true });
    const settle = () => {
      if (!("from" in codes) || !("to" in codes)) return;
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      resolve({ from: codes.from ?? null, to: codes.to ?? null, timedOut, errs: { from: errs.from.text(), to: errs.to.text() } });
    };
    // No input: an empty stdin, as `ignore` would give.
    a.stdin.on("error", () => undefined);
    a.stdin.end(from.input ?? "");
    a.stderr.on("data", (x: Buffer) => errs.from.push(x));
    b.stderr.on("data", (x: Buffer) => errs.to.push(x));
    b.stdin.on("error", () => undefined); // `to` gone: `from` sees EPIPE and fails too
    a.stdout.pipe(b.stdin);
    a.on("error", () => ((codes.from = null), b.stdin.end(), settle()));
    b.on("error", () => ((codes.to = null), settle()));
    a.on("close", (c) => ((codes.from = c), settle()));
    b.on("close", (c) => ((codes.to = c), settle()));
  });
}

/**
 * `git archive` of `rev` from `gitDir`, as `sourceAs`, extracted into the slot's work folder as
 * the slot. Throws SlotError with the tail of either side's output.
 */
export async function copyCommitted(
  ops: SlotOps,
  o: { gitDir: string; rev: string; sourceAs: RunAs | null; p: SlotPaths; uid: number; signal?: AbortSignal },
): Promise<void> {
  const slot: RunAs = { uid: o.uid, gid: o.uid };
  const archive = ops.command(
    ["git", "--no-pager", `--git-dir=${o.gitDir}`, "archive", "--format=tar", o.rev],
    o.sourceAs,
    false,
  );
  const extract = ops.command(["tar", "-x", "-f", "-", "-C", o.p.work, "--no-same-owner"], slot, true);
  const gitEnv = buildGitEnv({ safeDirs: [o.gitDir, path.dirname(o.gitDir)] });
  const tarEnv = { PATH: BASE_PATH.join(":"), LC_ALL: "C", HOME: o.p.home };

  // Review N2: `git archive` runs as the space's run user, held until both sides have closed.
  const releaseUser = await holdRunUser(o.sourceAs);
  const result = await pipeline(
    { cmd: archive, cwd: "/", env: gitEnv },
    { cmd: extract, cwd: o.p.dir, env: tarEnv },
    { timeoutMs: COPY_TIMEOUT_MS, ...(o.signal ? { signal: o.signal } : {}) },
  ).finally(releaseUser);
  if (result.timedOut) throw new SlotError("copying the checkout took longer than 5 minutes");
  if (o.signal?.aborted) throw new SlotError("aborted", "aborted");
  if (result.from !== 0) throw new SlotError(`git archive failed (exit ${result.from}): ${result.errs.from.trim()}`);
  if (result.to !== 0) throw new SlotError(`extracting the copy failed (exit ${result.to}): ${result.errs.to.trim()}`);
}

/** The commit `HEAD` of `gitDir` is, read as `sourceAs`. Throws SlotError. */
export async function resolveHead(ops: SlotOps, o: { gitDir: string; sourceAs: RunAs | null }): Promise<string> {
  const releaseUser = await holdRunUser(o.sourceAs);
  const r = await run(
    ops.command(["git", "--no-pager", `--git-dir=${o.gitDir}`, "rev-parse", "--verify", "-q", "HEAD^{commit}"], o.sourceAs, false),
    { cwd: "/", env: buildGitEnv({ safeDirs: [o.gitDir, path.dirname(o.gitDir)] }), timeoutMs: HOUSEKEEPING_TIMEOUT_MS },
  ).finally(releaseUser);
  const sha = r.output.trim();
  if (r.code !== 0 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw new SlotError("the checkout has no commit to copy");
  return sha;
}

/** What `copyHistory` put in the copy. `base`: the merge base, or null when there is none. */
export interface CopiedHistory {
  base: string | null;
}

/** `HISTORY_PLAN_SCRIPT`'s answer: the merge base, the commits to copy and the shallow ones. */
export function historyPlan(out: string, rev: string): { base: string | null; commits: string[]; shallow: string[] } {
  const lines = out.split("\n").map((l) => l.trim()).filter(Boolean);
  const head = /^base ?([0-9a-f]{40}|[0-9a-f]{64})?$/.exec(lines[0] ?? "");
  if (!head) throw new SlotError("could not read the change's history");
  const base = head[1] ?? null;
  const commits = new Set<string>([rev]);
  const shallow = new Set<string>();
  for (const l of lines.slice(1)) {
    const m = /^(-?)([0-9a-f]{40}|[0-9a-f]{64})$/.exec(l);
    if (!m) throw new SlotError("could not read the change's history");
    commits.add(m[2]!);
    if (m[1]) shallow.add(m[2]!);
  }
  // No range listed (no base, the head is the base, or too many commits between): only the two
  // ends, each without parents. A diff of the two still works; a walk between them does not.
  if (lines.length === 1) {
    if (base) commits.add(base);
    for (const c of commits) shallow.add(c);
  }
  return { base, commits: [...commits], shallow: [...shallow] };
}

/**
 * The copy's git (see the header): run after `copyCommitted`. `base`: a full commit id the change
 * is measured against (a pull request's base); its merge base with `rev` and the commits between
 * go in. `baseRef`: the base's branch name, for `refs/remotes/origin/<baseRef>`. Throws SlotError.
 */
export async function copyHistory(
  ops: SlotOps,
  o: {
    gitDir: string;
    rev: string;
    base?: string;
    baseRef?: string;
    sourceAs: RunAs | null;
    p: SlotPaths;
    uid: number;
    signal?: AbortSignal;
  },
): Promise<CopiedHistory> {
  const slot: RunAs = { uid: o.uid, gid: o.uid };
  const gitEnv = buildGitEnv({ safeDirs: [o.gitDir, path.dirname(o.gitDir)] });
  const signal = o.signal ? { signal: o.signal } : {};
  const releaseUser = await holdRunUser(o.sourceAs);
  try {
    const planned = await run(
      ops.command(
        ["/bin/sh", "-c", HISTORY_PLAN_SCRIPT, "polvo-history", o.gitDir, o.rev, o.base ?? "", String(MAX_HISTORY_COMMITS)],
        o.sourceAs,
        false,
      ),
      { cwd: "/", env: gitEnv, timeoutMs: COPY_TIMEOUT_MS, max: 256 * 1024, ...signal },
    );
    if (o.signal?.aborted) throw new SlotError("reading the change's history was cut short", "aborted");
    if (planned.timedOut) throw new SlotError("reading the change's history was cut short");
    if (planned.code !== 0) throw new SlotError(`reading the change's history failed (exit ${planned.code}): ${planned.output.trim().slice(-400)}`);
    const plan = historyPlan(planned.output, o.rev);
    const pack = ops.command(["/bin/sh", "-c", HISTORY_PACK_SCRIPT, "polvo-pack", o.gitDir], o.sourceAs, false);
    const init = ops.command(
      [
        "/bin/sh",
        "-c",
        HISTORY_INIT_SCRIPT,
        "polvo-git",
        o.p.work,
        o.rev,
        plan.base ?? "",
        plan.base && o.baseRef ? o.baseRef : "",
        ...plan.shallow,
      ],
      slot,
      true,
    );
    const result = await pipeline(
      { cmd: pack, cwd: "/", env: gitEnv, input: `${plan.commits.join("\n")}\n` },
      { cmd: init, cwd: o.p.dir, env: buildGitEnv({ home: o.p.home }) },
      { timeoutMs: COPY_TIMEOUT_MS, ...signal },
    );
    if (result.timedOut) throw new SlotError("copying the change's history took longer than 5 minutes");
    if (o.signal?.aborted) throw new SlotError("aborted", "aborted");
    if (result.from !== 0) throw new SlotError(`packing the change's history failed (exit ${result.from}): ${result.errs.from.trim()}`);
    if (result.to !== 0) throw new SlotError(`making the copy's repository failed (exit ${result.to}): ${result.errs.to.trim()}`);
    return { base: plan.base };
  } finally {
    releaseUser();
  }
}

/**
 * One step, as the slot, in the copy, under SLOT_LIMITS, in a network namespace of its own
 * (the runtime, runtime.ts): with a `proxy` network, the egress proxy is reachable at
 * 127.0.0.1:<port>; with `none`, nothing outside the step is.
 */
export function runStep(
  ops: SlotOps,
  o: {
    p: SlotPaths;
    uid: number;
    command: string;
    env: Record<string, string>;
    timeoutMs: number;
    network: StepNetwork;
    signal?: AbortSignal;
  },
): Promise<RunResult> {
  const argv = ["/bin/sh", "-c", STEP_SCRIPT, "polvo-sandbox", o.p.work, o.p.tmp, o.command];
  return run(ops.runtime.command({ argv, uid: o.uid, workspace: o.p.work, network: o.network }), {
    cwd: o.p.dir,
    env: o.env,
    timeoutMs: o.timeoutMs,
    max: SANDBOX_OUTPUT_BYTES,
    ...(o.signal ? { signal: o.signal } : {}),
  });
}
