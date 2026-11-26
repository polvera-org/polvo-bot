// The copy a batch's steps run in, and the steps themselves (slot.ts has the reasons): the
// committed tree (`copyCommitted`), the change's history (`copyHistory`) and one step (`runStep`).
import path from "node:path";
import { PassThrough } from "node:stream";

import { buildGitEnv, type RunAs } from "@polvo/workspaces";

import type { StepNetwork } from "./runtime.js";
import { SlotError } from "./slot-dirs.js";
import type { RunResult, SlotExec, SlotOps, SlotPaths } from "./slot.js";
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

type PipeEnd = Omit<SlotExec, "timeoutMs" | "signal" | "input" | "output" | "max">;

interface Piped {
  from: RunResult;
  to: RunResult;
  timedOut: boolean;
  /** The side that failed first; the other was stopped for it. Null when both exited 0. */
  failed: "from" | "to" | null;
}

/**
 * `from`'s stdout into `to`'s stdin: two `exec`s joined by a stream, each side its own process
 * group. One controller stops both on the caller's signal and when one side fails, so neither
 * waits on the other. `input`: written to `from`'s stdin. Each side's `output` is the tail of its
 * stderr.
 */
async function pipeline(
  ops: SlotOps,
  from: PipeEnd & { input?: string },
  to: PipeEnd,
  o: { timeoutMs: number; signal?: AbortSignal },
): Promise<Piped> {
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  if (o.signal?.aborted) stop.abort();
  else o.signal?.addEventListener("abort", onAbort, { once: true });
  const pipe = new PassThrough();
  // ignore: a side that is gone fails on its own, and that is the answer
  pipe.on("error", () => undefined);
  let failed: Piped["failed"] = null;
  const fail = (side: "from" | "to") => {
    if (!stop.signal.aborted) failed ??= side;
    stop.abort();
  };
  try {
    const [a, b] = await Promise.all([
      ops
        .exec({ ...from, timeoutMs: o.timeoutMs, signal: stop.signal, output: pipe })
        .then((r) => {
          if (r.code !== 0) fail("from");
          return r;
        }),
      ops
        .exec({ ...to, timeoutMs: o.timeoutMs, signal: stop.signal, input: pipe })
        .then((r) => {
          if (r.code !== 0) fail("to");
          // `tar` stops at the archive's end marker, maybe before `from` is done: what is left
          // has no reader, so it is dropped rather than holding `from` back.
          pipe.resume();
          return r;
        }),
    ]);
    return { from: a, to: b, timedOut: a.timedOut || b.timedOut, failed };
  } finally {
    o.signal?.removeEventListener("abort", onAbort);
  }
}

/** The error of a pipeline's failed side, in the caller's words for each. */
function pipeError(r: Piped, words: { from: string; to: string }): SlotError | null {
  const side = r.failed ?? (r.from.code !== 0 ? "from" : r.to.code !== 0 ? "to" : null);
  if (!side) return null;
  return new SlotError(`${words[side]} (exit ${r[side].code}): ${r[side].output.trim()}`);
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
  const gitEnv = buildGitEnv({ safeDirs: [o.gitDir, path.dirname(o.gitDir)] });
  const tarEnv = { PATH: BASE_PATH.join(":"), LC_ALL: "C", HOME: o.p.home };

  // `git archive` runs as the space's run user, which the launcher holds until it has ended.
  const result = await pipeline(
    ops,
    {
      argv: ["git", "--no-pager", `--git-dir=${o.gitDir}`, "archive", "--format=tar", o.rev],
      as: o.sourceAs,
      limits: false,
      cwd: "/",
      env: gitEnv,
    },
    {
      argv: ["tar", "-x", "-f", "-", "-C", o.p.work, "--no-same-owner"],
      as: slot,
      limits: true,
      cwd: o.p.dir,
      env: tarEnv,
    },
    { timeoutMs: COPY_TIMEOUT_MS, ...(o.signal ? { signal: o.signal } : {}) },
  );
  if (result.timedOut) throw new SlotError("copying the checkout took longer than 5 minutes");
  if (o.signal?.aborted) throw new SlotError("aborted", "aborted");
  const err = pipeError(result, { from: "git archive failed", to: "extracting the copy failed" });
  if (err) throw err;
}

/** The commit `HEAD` of `gitDir` is, read as `sourceAs`. Throws SlotError. */
export async function resolveHead(ops: SlotOps, o: { gitDir: string; sourceAs: RunAs | null }): Promise<string> {
  const r = await ops.exec({
    argv: ["git", "--no-pager", `--git-dir=${o.gitDir}`, "rev-parse", "--verify", "-q", "HEAD^{commit}"],
    as: o.sourceAs,
    limits: false,
    cwd: "/",
    env: buildGitEnv({ safeDirs: [o.gitDir, path.dirname(o.gitDir)] }),
    timeoutMs: HOUSEKEEPING_TIMEOUT_MS,
  });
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
  const planned = await ops.exec({
    argv: ["/bin/sh", "-c", HISTORY_PLAN_SCRIPT, "polvo-history", o.gitDir, o.rev, o.base ?? "", String(MAX_HISTORY_COMMITS)],
    as: o.sourceAs,
    limits: false,
    cwd: "/",
    env: gitEnv,
    timeoutMs: COPY_TIMEOUT_MS,
    max: 256 * 1024,
    ...signal,
  });
  if (o.signal?.aborted) throw new SlotError("reading the change's history was cut short", "aborted");
  if (planned.timedOut) throw new SlotError("reading the change's history was cut short");
  if (planned.code !== 0) throw new SlotError(`reading the change's history failed (exit ${planned.code}): ${planned.output.trim().slice(-400)}`);
  const plan = historyPlan(planned.output, o.rev);
  const result = await pipeline(
    ops,
    {
      argv: ["/bin/sh", "-c", HISTORY_PACK_SCRIPT, "polvo-pack", o.gitDir],
      as: o.sourceAs,
      limits: false,
      cwd: "/",
      env: gitEnv,
      input: `${plan.commits.join("\n")}\n`,
    },
    {
      argv: [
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
      as: slot,
      limits: true,
      cwd: o.p.dir,
      env: buildGitEnv({ home: o.p.home }),
    },
    { timeoutMs: COPY_TIMEOUT_MS, ...signal },
  );
  if (result.timedOut) throw new SlotError("copying the change's history took longer than 5 minutes");
  if (o.signal?.aborted) throw new SlotError("aborted", "aborted");
  const err = pipeError(result, {
    from: "packing the change's history failed",
    to: "making the copy's repository failed",
  });
  if (err) throw err;
  return { base: plan.base };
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
  const cmd = ops.runtime.command({ argv, uid: o.uid, workspace: o.p.work, network: o.network });
  return ops.exec({
    argv: [cmd.bin, ...cmd.args],
    as: { uid: o.uid, gid: o.uid },
    limits: true,
    // The namespace launcher makes the step's user namespace; inside, the step gets NO_USERNS.
    userNamespace: true,
    cwd: o.p.dir,
    env: o.env,
    timeoutMs: o.timeoutMs,
    max: SANDBOX_OUTPUT_BYTES,
    ...(o.signal ? { signal: o.signal } : {}),
  });
}
