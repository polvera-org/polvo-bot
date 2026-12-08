// pnpm checks: the whole check (install, build, typecheck, lint, every test suite on Postgres and
// on SQLite) on one machine, as fast as its CPUs allow, with one summary at the end. Made for the
// check hosts (deploy/checks/): runs in slots (each its own clone, lock and Postgres), a throwaway
// Postgres, its own temp dir, everything removed on exit. Detach it and read the summary later; an
// ssh drop does not stop it. From a laptop: scripts/checks-remote.mjs sends a commit to a host.
//
//   pnpm checks [--base ref]            what changed since the merge base with origin/<default
//                                       branch>, the current version branch (the default, also
//                                       --changed), as CI scopes it (ci-scope.mjs):
//                                       the changed packages are tested, their dependents only
//                                       typechecked; root changes run the script tests
//   pnpm checks --scope step            a flow step's check: build, lint and typecheck as above,
//                                       the changed packages' tests on SQLite only, and in engine,
//                                       api and web only the test files related to the changed
//                                       files (vitest --changed). Not a full pass: the summary says so
//   pnpm checks --scope full            the default: both databases, every test file of the
//                                       changed packages (run once on the merged flow branch)
//   pnpm checks --all                   everything (by hand only; nothing runs it by default)
//   pnpm checks --only engine --only db only these packages (name, folder, or the name's last part)
//   pnpm checks --backends sqlite       the database suites on these backends only (pg,sqlite)
//   pnpm checks --ref origin/feat/x     check out this ref (detached), then run its own checks.mjs;
//                                       refuses local changes
//   pnpm checks --tests-only            no typecheck, lint or script tests
//   pnpm checks --detach                run in the background; prints where the summary will be
//   pnpm checks --dry-run               print the plan, run nothing
//   polvo-checks [options]              on a check host, as root: the launcher, which runs this
//                                       as an unprivileged user in the limit (deploy/checks/)
//   --limit 90%    the run's share of the machine: CPU and memory (default 90%, or POLVO_CHECKS_LIMIT);
//                  --limit priority: no CPU quota, lowest CPU and IO priority; --limit none: no limit
//   --memory MB    the memory ceiling (default: the limit's share, at most all but 1 GB; 50% with
//                  priority); with POLVO_CHECKS_SLOTS=n (the launcher's) n runs share the cap
//   --cap N        jobs at once; --workers N  vitest workers per job; --shards engine=6,api=4
//                  test jobs per package (default: all three from the CPUs and memory, sizing())
//   --vitest=ARG   one more argument for every vitest job (repeatable), e.g. --vitest=--no-isolate
//   --lock path    the lock (default /opt/polvo/checks.lock, or POLVO_CHECKS_LOCK)
//   --dir path     logs, summaries and temp files (default ~/.cache/polvo-checks, or POLVO_CHECKS_DIR)
//
// How it runs (the stages in the summary):
//   prepare   lock, --ref, free disk (>= 5 GB), scope, install (skipped when the lockfile and Node
//             did not change since the last install in this checkout); Postgres starts here when
//             a job needs it
//   parallel  build of what the tests and typecheck need, then typecheck, lint, script tests and
//             every test job (package x backend x shard, the serial lane's files excluded) under
//             one concurrency cap, longest first (durations of the last run); tests that need no
//             build start while it builds
//   serial    the serial lane (scripts/test-lanes.mjs), one job at a time, nothing else running:
//             not in this run, and not in another slot's parallel stage (a shared lock in --dir,
//             serial.lock, that this stage takes exclusively, for at most 10 minutes)
//   rerun     each failed test file alone, to tell a load flake from a real failure (the run stays
//             red either way)
//
// Database suites: a package that is @polvo/db or depends on it runs once per backend. Postgres:
// one pgvector container per run (fsync off, as CI; the launcher's, or started here with --limit
// none), only when a job of the plan needs it, a database per job named
// polvo_check_* (the api suites' template database needs "check" in the name). SQLite: a temp dir
// per test file, under this run's TMPDIR. POLVO_REQUIRE_TEST_DB=1: a database that does not
// answer fails instead of skipping.
//
// The limit: the whole run (this script, everything it starts, its Postgres container) runs in the
// systemd slice polvo_checks.slice. With --limit 90% (the default) the slice gets CPUQuota = 90% of
// all CPUs and MemoryMax = 90% of the memory (at most all but 1 GB, or the host's RESERVE_MB), no
// swap, a low IO weight; with --limit priority it gets no CPU quota but CPU and IO weight 1 (it
// only gets CPU the app leaves idle). Both run at nice 19 and idle IO class. The job cap, vitest
// workers and shards follow the CPU share and the run's memory (sizing()). The slice and the
// Postgres container take root, and this script runs a branch's code, so it never runs as root:
// the launcher deploy/checks/polvo-checks (root) sets the slice, takes a slot, runs this script as
// an unprivileged user, and starts Postgres when this script asks (POLVO_CHECKS_PG_REQUEST,
// askForPostgres) or, for an older launcher, up front (POLVO_CHECKS_PG_URL). Without the launcher
// it refuses, unless --limit none (a laptop, CI).
//
// Output: <dir>/runs/<id>/ holds one log per job, vitest's JSON reports, summary.txt,
// summary.json and exit-code (written last; absent while running). <dir>/latest points at the
// newest run. Exit code: 0 green, 1 a failure, 2 bad usage or a refused start, 130 interrupted.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  SHELLCHECKED,
  defaultBase,
  fetchDefaultBranchArgs,
  localRepo,
} from "./check-changed.mjs";
import { defaultBranch, gitIn } from "./default-branch.mjs";
import { parseTurboLs, scope } from "./ci-scope.mjs";
import { SERIAL, parallelArgs, serialArgs } from "./test-lanes.mjs";

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), "..");

/** Free space the run needs where its temp files go. */
export const MIN_FREE_BYTES = 5 * 1024 ** 3;
/** Postgres for the database suites: the image CI uses, with CI's server flags (no fsync). */
export const PG_IMAGE =
  "pgvector/pgvector:0.8.0-pg17@sha256:40b404964359299eefdd5f8518facf1886c562848cf4de13b6eaf91cb70c2b87";
/**
 * Test jobs per package on a small host: the big suites split with vitest --shard so the cap stays
 * busy to the end, instead of one long job finishing alone. Measured on the 2-vCPU check host.
 * sizing() adds shards when a run has CPUs for them.
 */
export const SHARDS = { "@polvo/engine": 3, "@polvo/api": 2 };
/**
 * The big suites' share of the test work, in job minutes per backend on the 2-vCPU host
 * (2026-11-26): sizing() splits each into shards of about equal size.
 */
export const SHARD_WEIGHT = { "@polvo/engine": 7, "@polvo/api": 7.5, "@polvo/web": 8 };
/**
 * Vitest workers per CPU at once: 2.2 on a small host (2 vCPUs; the database suites wait on their
 * database a lot), 1.5 from 8 CPUs up (16 threads: at 2.6 the web suites' waits ran out).
 */
export const OVERCOMMIT = { small: 2.2, big: 1.5 };
/** Memory a test job holds, roughly: its vitest process, and each worker. */
export const JOB_MB = 300;
export const WORKER_MB = 250;
/** The packages a step run narrows to the test files related to the changed files. */
export const NARROWED = ["@polvo/engine", "@polvo/api", "@polvo/web"];
/** Runs kept under <dir>/runs. */
const KEEP_RUNS = 30;
/** How long the serial stage waits for other slots' parallel stages (and they for it). */
const SERIAL_WAIT_SECS = 600;
/** Failed test files re-run alone at the end, at most. */
const RERUN_MAX = 6;

// ── Plan ─────────────────────────────────────────────────────────────────────────────────────

/** Whether a package's suites touch a database: it is @polvo/db or depends on it. */
export function usesDb(pkg) {
  if (pkg.name === "@polvo/db") return true;
  return Boolean({ ...pkg.dependencies, ...pkg.devDependencies }["@polvo/db"]);
}

/** Picks packages for --only: an exact name, a folder, or the last part of a name ("github"). */
export function pickPackages(packages, only) {
  const out = [];
  for (const want of only) {
    const w = want.replace(/\/$/, "");
    const hit = packages.filter(
      (p) =>
        p.name === w ||
        p.path === w ||
        p.name
          .split("/")
          .pop()
          .replace(/^plugin-/, "") === w,
    );
    if (hit.length !== 1)
      throw new Error(`--only ${want}: ${hit.length === 0 ? "no such package" : "ambiguous"}`);
    out.push(hit[0]);
  }
  return [...new Map(out.map((p) => [p.name, p])).values()];
}

/** A job id safe for a file name: "engine-pg-2of3", "api-sqlite-serial". */
const slug = (name) => name.replace(/^@polvo\//, "").replace(/[^\w-]+/g, "-");

/**
 * The test jobs for the chosen packages: { id, kind: "test", pkg, dir, backend, shard, lane,
 * changed }. `backend` is "pg", "sqlite" or null (no database suites). The serial lane is one job
 * per package, never sharded, on the first backend only: its files time the sandbox or test the
 * walls, none of them reads the database, and every job there is time nothing else can use.
 * `changed` (a commit): the packages in `narrowed` run only the test files related to what changed
 * since it (vitest --changed); their jobs carry it.
 */
export function testJobs(
  packages,
  { backends, shards = SHARDS, serial = SERIAL, changed = null, narrowed = NARROWED },
) {
  const jobs = [];
  for (const p of packages) {
    const dbs = p.db ? backends : [null];
    const since = changed && narrowed.includes(p.name) ? changed : null;
    const extra = since ? { changed: since } : {};
    for (const backend of dbs) {
      const n = shards[p.name] ?? 1;
      for (let i = 1; i <= n; i++) {
        const shard = n > 1 ? `${i}/${n}` : "";
        const id = [slug(p.name), backend, shard && `${i}of${n}`].filter(Boolean).join("-");
        jobs.push({
          id,
          kind: "test",
          pkg: p.name,
          dir: p.path,
          backend,
          shard,
          lane: "parallel",
          ...extra,
        });
      }
    }
    if ((serial[p.name] ?? []).length > 0 && dbs.length > 0) {
      const backend = dbs[0];
      const id = [slug(p.name), backend, "serial"].filter(Boolean).join("-");
      jobs.push({
        id,
        kind: "test",
        pkg: p.name,
        dir: p.path,
        backend,
        shard: "",
        lane: "serial",
        ...extra,
      });
    }
  }
  return jobs;
}

/** The vitest arguments of a test job. */
export function vitestArgs(job, { workers, report, extra = [] }) {
  const args = ["run", `--maxWorkers=${workers}`];
  if (job.shard) args.push(`--shard=${job.shard}`);
  if (job.lane === "serial") args.push("--passWithNoTests", ...serialArgs(job.pkg));
  else args.push(...parallelArgs(job.pkg));
  // Narrowed: only what the change reaches, which may be no file at all.
  if (job.changed) {
    args.push(`--changed=${job.changed}`);
    if (job.lane !== "serial") args.push("--passWithNoTests");
  }
  args.push(...extra, "--reporter=default", "--reporter=json", `--outputFile.json=${report}`);
  return args;
}

/**
 * Longest first (LPT): `estimate(job)` is seconds, from the last run when it has the job, else
 * from its test file count. Ties keep the input order.
 */
export function longestFirst(jobs, estimate) {
  return jobs
    .map((j, i) => ({ j, i, e: estimate(j) }))
    .sort((a, b) => b.e - a.e || a.i - b.i)
    .map((x) => x.j);
}

/**
 * Runs `jobs` (each { id, after?: [ids], run: () => Promise<result> }) with at most `cap` at once,
 * starting ready ones in list order. A job whose `after` did not pass is not run: its result is
 * { status: "skipped", why }. A job that throws failed. Resolves to a Map id → result.
 */
export async function pool(jobs, cap, onStart = () => {}, onEnd = () => {}) {
  const results = new Map();
  const pending = [...jobs];
  const running = new Map();
  const blockedBy = (job) => (job.after ?? []).find((d) => results.get(d)?.status !== "passed");
  return new Promise((resolve, reject) => {
    const tick = () => {
      for (let k = 0; k < pending.length && running.size < cap;) {
        const job = pending[k];
        const deps = job.after ?? [];
        if (!deps.every((d) => results.has(d))) {
          k++;
          continue;
        }
        pending.splice(k, 1);
        const dep = blockedBy(job);
        if (dep) {
          const r = { status: "skipped", why: `${dep} did not pass` };
          results.set(job.id, r);
          onEnd(job, r);
          continue;
        }
        onStart(job);
        const settle = (r) => {
          running.delete(job.id);
          results.set(job.id, r);
          onEnd(job, r);
          try {
            tick();
          } catch (err) {
            reject(err);
          }
        };
        running.set(
          job.id,
          Promise.resolve()
            .then(() => job.run())
            .then(settle, (err) => settle({ status: "failed", secs: 0, why: err.message })),
        );
        k = 0;
      }
      if (pending.length === 0 && running.size === 0) resolve(results);
      else if (running.size === 0 && pending.length > 0) {
        // Everything left waits on something that will never finish: a missing id.
        for (const job of pending.splice(0))
          results.set(job.id, { status: "skipped", why: "waits on a job that is not planned" });
        resolve(results);
      }
    };
    tick();
  });
}

// ── Reports ──────────────────────────────────────────────────────────────────────────────────

/** Counts from vitest's JSON report: tests passed/failed/skipped, and the failed files. */
export function readReport(file, dir) {
  if (!existsSync(file)) return null;
  try {
    const r = JSON.parse(readFileSync(file, "utf8"));
    const failedFiles = (r.testResults ?? [])
      .filter((t) => t.status === "failed")
      .map((t) => path.relative(dir, t.name));
    return {
      passed: r.numPassedTests ?? 0,
      failed: r.numFailedTests ?? 0,
      skipped: (r.numPendingTests ?? 0) + (r.numTodoTests ?? 0),
      files: (r.testResults ?? []).length,
      failedFiles,
    };
  } catch {
    return null;
  }
}

const fmtSecs = (s) =>
  s >= 60
    ? `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, "0")}s`
    : `${Math.round(s)}s`;

function table(rows) {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => String(r[c]).length)));
  return rows
    .map((r) =>
      r
        .map((v, c) => String(v).padEnd(widths[c]))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

/** The summary text: stages, jobs, suites x backends, reruns, verdict. */
export function summaryText(s) {
  const out = [];
  const scope = s.scope ?? "full";
  out.push(
    `polvo checks ${s.id}  ${s.head}${s.dirty ? " (+ local changes)" : ""}  scope ${scope}  mode ${s.mode}`,
  );
  if (scope === "step")
    out.push(
      "  STEP CHECK, NOT A FULL PASS: only the changed packages' tests, not their dependents';",
      "  run --scope full once on the merged branch.",
    );
  for (const r of s.reasons ?? []) out.push(`  - ${r}`);
  for (const n of s.narrowed ?? []) out.push(`  - narrowed: ${n}`);
  out.push("", "stages");
  out.push(table([["stage", "time"], ...s.stages.map((st) => [st.name, fmtSecs(st.secs)])]));
  out.push("", "jobs");
  const rows = [["job", "lane", "status", "time", "passed", "failed", "skipped"]];
  for (const j of s.jobs) {
    const c = j.counts;
    rows.push([
      j.id,
      j.lane ?? "",
      j.status,
      j.secs === undefined ? "-" : fmtSecs(j.secs),
      c?.passed ?? "",
      c?.failed ?? "",
      c?.skipped ?? "",
    ]);
  }
  out.push(table(rows));
  const suites = suiteRows(s.jobs);
  if (suites.length > 0) {
    out.push("", "suites (tests passed/failed/skipped)");
    const backends = [...new Set(suites.flatMap((r) => Object.keys(r.by)))];
    out.push(
      table([
        ["package", ...backends],
        ...suites.map((r) => [
          r.pkg,
          ...backends.map((b) =>
            r.by[b]
              ? `${r.by[b].passed}/${r.by[b].failed}/${r.by[b].skipped}${r.by[b].ok ? "" : " FAIL"}`
              : "-",
          ),
        ]),
      ]),
    );
  }
  if (s.reruns?.length > 0) {
    out.push("", "failed files re-run alone");
    for (const r of s.reruns)
      out.push(
        `  ${r.alone === "passed" ? "passes alone (load flake?)" : "fails alone"}  ${r.job}  ${r.file}`,
      );
  }
  for (const w of s.warnings ?? []) out.push(`warning: ${w}`);
  const used = s.load?.slicePeakMb
    ? `, the ${s.slots > 1 ? "slice's (all slots')" : "run's"} peak memory ${s.load.slicePeakMb} MB`
    : "";
  const oom = s.load?.oomKills
    ? `, ${s.load.oomKills} out-of-memory kills in the slice (since boot)`
    : "";
  const mem =
    (s.load?.minFreeMb != null ? `, memory available at least ${s.load.minFreeMb} MB` : "") +
    used +
    oom;
  out.push(
    "",
    `load: peak ${s.load?.peak ?? "?"} (1 min avg), end ${s.load?.end ?? "?"}${mem}; ${s.cpus} CPUs, cap ${s.cap}, ${s.workers} vitest workers per job${s.vitest?.length ? ` (+ ${s.vitest.join(" ")})` : ""}${shardText(s.shards)}${s.slots > 1 ? `; the ${s.slots} slots share ${s.cap} jobs at once` : ""}`,
  );
  out.push(`limit: ${s.limit ?? "none"}`);
  out.push(`logs: ${s.runDir}`);
  const which =
    scope === "step"
      ? "scope step: not a full check"
      : `scope ${scope}`;
  out.push(`${s.ok ? "GREEN" : "RED"}  ${which}  total ${fmtSecs(s.totalSecs)}`);
  return `${out.join("\n")}\n`;
}

const shardText = (shards) => {
  const parts = Object.entries(shards ?? {}).map(([p, n]) => `${p.replace(/^@polvo\//, "")} ${n}`);
  return parts.length > 0 ? `, shards ${parts.join(", ")}` : "";
};

/** Test jobs folded into package x backend (shards and lanes added up). */
export function suiteRows(jobs) {
  const by = new Map();
  for (const j of jobs) {
    if (j.kind !== "test") continue;
    const row = by.get(j.pkg) ?? { pkg: j.pkg, by: {} };
    const b = j.backend ?? "no db";
    const cell = (row.by[b] ??= { passed: 0, failed: 0, skipped: 0, ok: true });
    cell.passed += j.counts?.passed ?? 0;
    cell.failed += j.counts?.failed ?? 0;
    cell.skipped += j.counts?.skipped ?? 0;
    if (j.status !== "passed") cell.ok = false;
    by.set(j.pkg, row);
  }
  return [...by.values()];
}

// ── Processes ────────────────────────────────────────────────────────────────────────────────

const children = new Set();

/** Runs a command in its own process group, output to `log`; resolves { code, secs }. */
function run(cmd, args, { cwd = ROOT, env = process.env, log }) {
  const started = Date.now();
  const fd = openSync(log, "a");
  writeFileSync(fd, `$ ${[cmd, ...args].join(" ")}\n  (in ${path.relative(ROOT, cwd) || "."})\n\n`);
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", fd, fd], detached: true });
    children.add(child);
    if (child.pid) writeFileSync(fd, `(pid ${child.pid})\n`);
    let ended = false;
    const done = (code, signal) => {
      if (ended) return;
      ended = true;
      children.delete(child);
      closeSync(fd);
      resolve({ code, signal, secs: (Date.now() - started) / 1000 });
    };
    child.on("error", (err) => {
      writeFileSync(fd, `\n${err.message}\n`);
      done(127);
    });
    child.on("exit", (code, signal) => done(code ?? (signal ? 128 : 1), signal));
  });
}

/** Whether a process is alive (signal 0; the runs of all slots are the same user). */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/**
 * Jobs at once across the host's slots: `n` token files in `dir`, each held by one job of one run
 * (created exclusively, holding the run's pid; a token whose pid is gone is taken over). Several
 * runs at once then load the host like one. `acquire()` resolves to a release function, in the
 * order asked (this run's longest-first order); `releaseAll()` drops this run's tokens.
 */
export function hostTokens(dir, n, { pid = process.pid, alive = pidAlive, pollMs = 500 } = {}) {
  mkdirSync(dir, { recursive: true });
  const queue = [];
  const held = new Set();
  let timer = null;
  const claim = (file) => {
    try {
      writeFileSync(file, `${pid}\n`, { flag: "wx" });
      held.add(file);
      return true;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      return false;
    }
  };
  const take = () => {
    for (let i = 0; i < n; i++) {
      const file = path.join(dir, String(i));
      if (claim(file)) return file;
      let owner = 0;
      try {
        owner = Number(readFileSync(file, "utf8").trim());
      } catch {
        // just released
      }
      // Empty: being written. A dead owner's token is free: once.
      if (owner > 0 && owner !== pid && !alive(owner)) {
        rmSync(file, { force: true });
        if (claim(file)) return file;
      }
    }
    return null;
  };
  const release = (file) => () => {
    if (!held.delete(file)) return;
    rmSync(file, { force: true });
    pump();
  };
  function pump() {
    if (timer) clearTimeout(timer);
    timer = null;
    while (queue.length > 0) {
      const file = take();
      if (!file) break;
      queue.shift()(release(file));
    }
    if (queue.length > 0) timer = setTimeout(pump, pollMs);
  }
  return {
    acquire: () =>
      new Promise((resolve) => {
        queue.push(resolve);
        pump();
      }),
    releaseAll: () => {
      if (timer) clearTimeout(timer);
      queue.length = 0;
      for (const file of held) rmSync(file, { force: true });
      held.clear();
    },
  };
}

/**
 * Holds `file` locked with flock(1), shared or exclusive, until `release()`: resolves to
 * { release } once held, or null when there is no flock or the wait passed `timeoutSecs`.
 */
function holdLock(file, { exclusive, timeoutSecs }) {
  if (!has("flock")) return Promise.resolve(null);
  const child = spawn(
    "flock",
    [exclusive ? "-x" : "-s", "-w", String(timeoutSecs), file, "sh", "-c", "echo held; exec sleep 2147483647"],
    { stdio: ["ignore", "pipe", "ignore"], detached: true },
  );
  children.add(child);
  const release = () => {
    children.delete(child);
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // already gone
    }
  };
  return new Promise((resolve) => {
    child.stdout.once("data", () => resolve({ release }));
    child.on("error", () => resolve(null));
    child.on("exit", () => {
      children.delete(child);
      resolve(null);
    });
  });
}

function killChildren(signal = "SIGTERM") {
  for (const c of children) {
    try {
      process.kill(-c.pid, signal);
    } catch {
      // already gone
    }
  }
}

const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });

function has(tool) {
  return spawnSync(tool, ["--version"], { stdio: "ignore" }).status === 0;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// ── Postgres ─────────────────────────────────────────────────────────────────────────────────

/** Starts the run's Postgres; resolves its admin URL base ("postgres://…:port") when it answers. */
async function startPostgres(name, log) {
  const port = await freePort();
  // Its data stays on disk (in the container, gone with it), not on tmpfs. (On the check host the
  // launcher starts it, in the run's slice.)
  const r = await run(
    "docker",
    [
      "run",
      "-d",
      "--name",
      name,
      "--label",
      "polvo-checks=1",
      "-p",
      `127.0.0.1:${port}:5432`,
      "-e",
      "POSTGRES_USER=polvo",
      "-e",
      "POSTGRES_PASSWORD=polvo",
      "-e",
      "POSTGRES_DB=polvo_check",
      "--shm-size=256m",
      PG_IMAGE,
      "postgres",
      "-c",
      "fsync=off",
      "-c",
      "synchronous_commit=off",
      "-c",
      "full_page_writes=off",
      "-c",
      "max_connections=400",
    ],
    { log },
  );
  if (r.code !== 0) throw new Error(`docker run failed (${log})`);
  for (let i = 0; i < 90; i++) {
    const ok =
      spawnSync("docker", [
        "exec",
        name,
        "pg_isready",
        "-q",
        "-h",
        "127.0.0.1",
        "-U",
        "polvo",
        "-d",
        "polvo_check",
      ]).status === 0;
    if (ok) {
      // pg_isready answers once during the image's init (a unix-socket-only server): ask twice.
      await new Promise((res) => setTimeout(res, 1000));
      if (
        spawnSync("docker", [
          "exec",
          name,
          "pg_isready",
          "-q",
          "-h",
          "127.0.0.1",
          "-U",
          "polvo",
          "-d",
          "polvo_check",
        ]).status === 0
      )
        return `postgres://polvo:polvo@127.0.0.1:${port}`;
    }
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error(`Postgres did not answer within 90 s (${log})`);
}

/**
 * Asks the launcher for the run's Postgres, which it starts only on request (deploy/checks/
 * polvo-checks): one byte into its FIFO `request`, then the answer it writes to `answer`, a URL or
 * "error: …". Opened without blocking, so a launcher that is gone fails here instead of hanging.
 */
export async function askForPostgres(request, answer, { timeoutMs = 300_000, pollMs = 1000 } = {}) {
  let fd;
  try {
    fd = openSync(request, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK);
  } catch (err) {
    throw new Error(`asking the launcher for Postgres (${request}): ${err.code ?? err.message}`);
  }
  try {
    writeSync(fd, "1\n");
  } finally {
    closeSync(fd);
  }
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const text = existsSync(answer) ? readFileSync(answer, "utf8").trim() : "";
    if (/^postgres:\/\/\S+$/.test(text)) return text;
    if (text) throw new Error(`the launcher could not start Postgres: ${text.slice(0, 200)}`);
    await new Promise((res) => setTimeout(res, pollMs));
  }
  throw new Error(`the launcher started no Postgres within ${Math.round(timeoutMs / 1000)} s`);
}

/** Creates a job's database, through the client @polvo/db installs (no Docker needed). */
async function createDatabase(url, db) {
  if (!/^\w+$/.test(db)) throw new Error(`create database ${db}: not a plain name`);
  const { Client } = createRequire(path.join(ROOT, "packages", "db", "package.json"))("pg");
  const client = new Client({ connectionString: `${url}/polvo_check` });
  await client.connect();
  try {
    await client.query(`create database ${db}`);
  } finally {
    await client.end();
  }
}

function removeContainers(filter) {
  const ids = spawnSync("docker", ["ps", "-aq", "--filter", filter], {
    encoding: "utf8",
  }).stdout?.trim();
  if (ids) spawnSync("docker", ["rm", "-f", ...ids.split(/\s+/)], { stdio: "ignore" });
}

// ── Main ─────────────────────────────────────────────────────────────────────────────────────

function options(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      all: { type: "boolean", default: false },
      changed: { type: "boolean", default: false },
      scope: { type: "string", default: "full" },
      base: { type: "string" },
      ref: { type: "string" },
      only: { type: "string", multiple: true, default: [] },
      backends: { type: "string" },
      cap: { type: "string" },
      workers: { type: "string" },
      shards: { type: "string" },
      limit: { type: "string" },
      memory: { type: "string" },
      vitest: { type: "string", multiple: true, default: [] },
      lock: { type: "string" },
      dir: { type: "string" },
      "tests-only": { type: "boolean", default: false },
      detach: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.all && values.changed) throw new Error("--all and --changed: pick one");
  if (values.changed && values.only.length > 0) throw new Error("--changed and --only: pick one");
  if (values.scope !== "step" && values.scope !== "full")
    throw new Error(`--scope ${values.scope}: step or full`);
  if (values.scope === "step" && (values.all || values.only.length > 0))
    throw new Error("--scope step checks what changed since --base: not with --all or --only");
  // A step runs the database suites on SQLite, the backend the owner deploys on; full on both.
  const backends = (values.backends ?? (values.scope === "step" ? "sqlite" : "pg,sqlite"))
    .split(",")
    .map((b) => b.trim())
    .filter(Boolean);
  for (const b of backends)
    if (b !== "pg" && b !== "sqlite") throw new Error(`--backends: ${b} is not pg or sqlite`);
  const int = (v, name) => {
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} ${v}: a whole number above 0`);
    return n;
  };
  // The machine's CPUs: inside the slice, availableParallelism() reads its quota (1 of 2 at 90%),
  // and the share below would take the limit a second time.
  const cpus = os.cpus().length || os.availableParallelism();
  const limit = parseLimit(values.limit ?? process.env.POLVO_CHECKS_LIMIT ?? "90%");
  const memoryMb =
    int(values.memory, "memory") ?? defaultMemoryMb(limit, Math.floor(os.totalmem() / 1024 ** 2));
  // The launcher's slots: runs at once on this host, sharing its job tokens (hostTokens()).
  const slots = int(process.env.POLVO_CHECKS_SLOTS, "slots (POLVO_CHECKS_SLOTS)") ?? 1;
  // The CPU share decides how many jobs and workers: 0.4 of a CPU is one job with one worker.
  const share = limit.kind === "quota" ? (cpus * limit.pct) / 100 : cpus;
  const size = sizing({
    cpus: share,
    memoryMb,
    cap: int(values.cap, "cap"),
    workers: int(values.workers, "workers"),
    shards: values.shards === undefined ? undefined : parseShards(values.shards),
  });
  return {
    ...values,
    backends,
    cpus,
    share,
    slots,
    limit,
    memoryMb,
    ...size,
    lock: values.lock ?? process.env.POLVO_CHECKS_LOCK ?? "/opt/polvo/checks.lock",
    dir: values.dir ?? process.env.POLVO_CHECKS_DIR,
  };
}

/** Packages typechecked, or linted, at once in their job: 1 up to a cap of 3, at most 4. */
export const staticConcurrency = (cap) => Math.max(1, Math.min(4, Math.floor(cap / 2)));

/** `--shards engine=6,api=4`: package (name, or its last part) → test jobs per backend. */
export function parseShards(v) {
  const out = {};
  for (const part of String(v).split(",").filter(Boolean)) {
    const m = /^(@polvo\/)?([\w-]+)=(\d+)$/.exec(part.trim());
    if (!m || Number(m[3]) < 1) throw new Error(`--shards ${v}: like engine=6,api=4`);
    out[`@polvo/${m[2]}`] = Number(m[3]);
  }
  return out;
}

/**
 * How a run spends the CPUs and memory of its limit: { cap, workers, shards }.
 *   cpus      the CPUs of the limit (its share of the machine's)
 *   memoryMb  the memory of the limit (the slice's ceiling), or null (no ceiling)
 *   cap, workers, shards   --cap, --workers, --shards: they win
 * Workers: 2 per job, as measured best on the small host, 3 from 8 CPUs up. Jobs at once: about
 * OVERCOMMIT vitest workers per CPU, and no more than the memory holds at JOB_MB a job and
 * WORKER_MB a worker. Shards: the big suites split so that each job is about an equal part of the
 * work (SHARD_WEIGHT) once the cap has room, never fewer than SHARDS. Runs in other slots share the
 * same cap through the host's job tokens (hostTokens()), so each run may plan for the whole limit.
 */
export function sizing({ cpus, memoryMb = null, cap, workers, shards }) {
  const w = workers ?? (cpus >= 8 ? 3 : Math.max(1, Math.min(2, Math.round(cpus))));
  const over = cpus >= 8 ? OVERCOMMIT.big : OVERCOMMIT.small;
  let c = cap ?? Math.max(1, Math.round((cpus * over) / w));
  if (cap === undefined && memoryMb)
    c = Math.max(1, Math.min(c, Math.floor(memoryMb / (JOB_MB + w * WORKER_MB))));
  // Shards only pay when jobs run side by side: each one collects its modules again.
  let sh = shards;
  if (!sh) {
    sh = {};
    if (c > 1) {
      const total = Object.values(SHARD_WEIGHT).reduce((a, b) => a + b, 0);
      for (const [pkg, weight] of Object.entries(SHARD_WEIGHT))
        sh[pkg] = Math.max(SHARDS[pkg] ?? 1, Math.round((weight * c) / total));
      for (const [pkg, n] of Object.entries(sh)) if (n <= 1) delete sh[pkg];
    }
  }
  return { cap: c, workers: w, shards: sh };
}

/** `--limit`: "20%" (a CPU and memory quota), "priority" or "none". */
export function parseLimit(v) {
  const t = String(v).trim().toLowerCase();
  if (t === "none" || t === "priority") return { kind: t };
  const m = /^(\d+(?:\.\d+)?)%?$/.exec(t);
  const pct = m ? Number(m[1]) : NaN;
  if (!(pct > 0 && pct <= 100)) throw new Error(`--limit ${v}: a share like 20%, priority or none`);
  return { kind: "quota", pct };
}

/**
 * The memory ceiling for a limit, in MB: the share, but at most all but 1 GB, which stays the
 * app's (no swap: a global OOM could pick an app process); half with priority; none without a
 * limit. The launcher (deploy/checks/polvo-checks) computes the same.
 */
export function defaultMemoryMb(limit, totalMb) {
  if (limit.kind === "priority") return Math.floor(totalMb / 2);
  if (limit.kind !== "quota") return null;
  return Math.max(256, Math.min(Math.floor((totalMb * limit.pct) / 100), totalMb - 1024));
}

/** The limit in words, for the summary. */
export function limitText(limit, { cpus, memoryMb }) {
  const mem = memoryMb ? `, memory ${memoryMb} MB, no swap` : "";
  if (limit.kind === "none") return "none (no slice, no quota)";
  if (limit.kind === "priority")
    return `priority: no CPU quota, CPU and IO weight 1, nice 19${mem}`;
  return `${limit.pct}%: CPU ${((cpus * limit.pct) / 100).toFixed(2)} of ${cpus}${mem}, IO weight 10, nice 19`;
}

const USAGE = readFileSync(SELF, "utf8")
  .split("\n")
  .filter((l) => l.startsWith("//"))
  .slice(0, 35)
  .map((l) => l.replace(/^\/\/ ?/, ""))
  .join("\n");

function newRunId() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${process.pid}`;
}

/** Re-runs this script detached (own session, output to a file); prints where to look. */
function detach(argv, o) {
  const id = newRunId();
  const runDir = path.join(o.dir, "runs", id);
  mkdirSync(runDir, { recursive: true });
  const out = openSync(path.join(runDir, "output.txt"), "a");
  const args = argv.filter((a) => a !== "--detach");
  const child = spawn(process.execPath, [SELF, ...args], {
    cwd: process.cwd(),
    env: { ...process.env, POLVO_CHECKS_RUN: id },
    stdio: ["ignore", out, out],
    detached: true,
  });
  child.unref();
  process.stdout.write(
    `checks started in the background (pid ${child.pid}).\n` +
      `  follow:  tail -f ${path.join(runDir, "output.txt")}\n` +
      `  done when ${path.join(runDir, "exit-code")} exists; summary: ${path.join(runDir, "summary.txt")}\n`,
  );
}

/** Takes the lock by re-running this script under flock(1); resolves to its exit code. */
function underLock(argv, o) {
  if (process.env.POLVO_CHECKS_LOCKED === o.lock) return null;
  if (!has("flock")) {
    process.stdout.write(`no flock here: running without the lock (${o.lock})\n`);
    return null;
  }
  process.stdout.write(`lock ${o.lock}: waiting while another check holds it…\n`);
  return new Promise((resolve) => {
    const child = spawn("flock", [o.lock, process.execPath, SELF, ...argv], {
      stdio: "inherit",
      env: { ...process.env, POLVO_CHECKS_LOCKED: o.lock },
    });
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill(sig));
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 130 : 1)));
  });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/** The workspace packages with a test script: { name, path, db }. */
function workspace() {
  const bin = path.join(ROOT, "node_modules", ".bin", "turbo");
  const items = parseTurboLs(
    sh(bin, ["ls", "--output=json"], { env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" } }),
  );
  return items
    .map((p) => ({ ...p, json: readJson(path.join(ROOT, p.path, "package.json"), {}) }))
    .filter((p) => p.json.scripts?.test)
    .map((p) => ({ name: p.name, path: p.path, db: usesDb(p.json) }));
}

/** The packages whose builds `tasks` over `filters` need, from turbo's dry run. */
function buildsNeeded(tasks, filters) {
  const bin = path.join(ROOT, "node_modules", ".bin", "turbo");
  const out = sh(bin, ["run", ...tasks, ...filters, "--dry-run=json"], {
    env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
    maxBuffer: 64 * 1024 * 1024,
  });
  const dry = JSON.parse(out);
  const byId = new Map(dry.tasks.map((t) => [t.taskId, t]));
  /** Per package: whether its test task reaches a build. */
  const testNeedsBuild = new Map();
  const reaches = (id, seen = new Set()) => {
    if (seen.has(id)) return false;
    seen.add(id);
    const t = byId.get(id);
    if (!t) return false;
    return (t.dependencies ?? []).some((d) => d.endsWith("#build") || reaches(d, seen));
  };
  for (const t of dry.tasks)
    if (t.task === "test") testNeedsBuild.set(t.package, reaches(t.taskId));
  const builds = dry.tasks.filter((t) => t.task === "build").map((t) => t.package);
  return { builds: [...new Set(builds)].sort(), testNeedsBuild };
}

async function main() {
  const argv = process.argv.slice(2);
  let o;
  try {
    o = options(argv);
  } catch (err) {
    process.stderr.write(`checks: ${err.message}\n\n${USAGE}\n`);
    return 2;
  }
  if (o.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const refuse = (msg) => {
    process.stderr.write(`checks: ${msg}\n`);
    return 2;
  };
  // It runs a branch's code: never as root (docs/plans/db-providers.review.md, round 3, M3).
  if (process.getuid?.() === 0)
    return refuse(
      "it does not run as root. On the check host start it with the launcher " +
        "(/usr/local/sbin/polvo-checks, deploy/checks/), which runs it as an unprivileged user.",
    );
  if (!o["dry-run"] && o.limit.kind !== "none" && !process.env.POLVO_CHECKS_LIMITED)
    return refuse(
      `the limit (${limitText(o.limit, o)}) needs the launcher (/usr/local/sbin/polvo-checks, ` +
        "run as root), which places the run in its slice; or pass --limit none.",
    );
  o.dir = path.resolve(o.dir ?? path.join(os.homedir(), ".cache", "polvo-checks"));
  if (o.detach) {
    detach(argv, o);
    return 0;
  }
  if (!o["dry-run"]) {
    const locked = underLock(argv, o);
    if (locked) return locked;
  }
  if (o.ref) return checkoutRef(argv, o);
  return checks(o);
}

/** The arguments without `--ref`, in either form. */
export function withoutRef(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--ref") i++;
    else if (!argv[i].startsWith("--ref=")) out.push(argv[i]);
  }
  return out;
}

/**
 * `--ref`: checks out the ref (detached), then runs that checkout's own checks.mjs with the same
 * arguments minus --ref, so its scope rules, serial lane and shards are the ref's, not this
 * file's. A refusal still ends the run where `exit-code` is awaited.
 */
async function checkoutRef(argv, o) {
  const dry = o["dry-run"];
  const id = process.env.POLVO_CHECKS_RUN ?? newRunId();
  const refused = (why) => {
    process.stderr.write(`checks: --ref ${o.ref}: ${why}\n`);
    if (!dry) {
      const runDir = path.join(o.dir, "runs", id);
      mkdirSync(runDir, { recursive: true });
      writeFileSync(path.join(runDir, "summary.txt"), `--ref ${o.ref} refused: ${why}\nRED\n`);
      writeFileSync(path.join(runDir, "exit-code"), "2\n");
    }
    return 2;
  };
  if (dry) {
    process.stdout.write(
      `--ref ${o.ref}: a real run checks it out first; the plan below is HEAD's\n`,
    );
    return checks(o);
  }
  if (o.ref.startsWith("-")) return refused("not a ref");
  if (sh("git", ["status", "--porcelain", "--untracked-files=no"]).trim())
    return refused("the working tree has local changes");
  spawnSync("git", ["fetch", "--quiet", "origin"], { cwd: ROOT, stdio: "ignore" });
  const co = spawnSync("git", ["checkout", "--quiet", "--detach", "--end-of-options", o.ref], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (co.status !== 0) return refused(co.stderr.trim() || "git checkout failed");
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SELF, ...withoutRef(argv)], {
      stdio: "inherit",
      env: { ...process.env, POLVO_CHECKS_RUN: id, POLVO_CHECKS_LOCKED: o.lock },
    });
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill(sig));
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 130 : 1)));
  });
}

async function checks(o) {
  const t0 = Date.now();
  const dry = o["dry-run"];
  const id = process.env.POLVO_CHECKS_RUN ?? newRunId();
  const runDir = path.join(o.dir, "runs", id);
  // Temp files outside any home folder: tests that look for a user's own config files up the
  // tree (the Cursor plugin refuses a folder under ~/.claude/settings.json) must not find one.
  // On the main disk (/var/tmp) unless the launcher gives a folder (its slot's, maybe a tmpfs).
  const tmpBase =
    process.env.POLVO_CHECKS_TMP ??
    (existsSync("/var/tmp")
      ? `/var/tmp/polvo-checks-${os.userInfo().username}`
      : path.join(o.dir, "tmp"));
  const tmpRoot = path.join(tmpBase, id);
  const container = `polvo-checks-${id}`;
  // Started by the launcher, which owns the Postgres container (this user has no Docker): it
  // hands over its URL up front, or starts it when asked.
  const pgRequest = process.env.POLVO_CHECKS_PG_REQUEST;
  const launched = Boolean(process.env.POLVO_CHECKS_PG_URL || pgRequest);
  const say = (line = "") => process.stdout.write(`${line}\n`);
  const stages = [];
  let stageStart = Date.now();
  const stage = (name) => {
    const now = Date.now();
    stages.push({ name, secs: (now - stageStart) / 1000 });
    stageStart = now;
  };
  mkdirSync(o.dir, { recursive: true });
  const limited = process.env.POLVO_CHECKS_LIMITED;
  if (limited && !dry) {
    // Lowest CPU and IO priority, inherited by everything it starts.
    os.setPriority(19);
    spawnSync("ionice", ["-c", "3", "-p", String(process.pid)], { stdio: "ignore" });
  }
  const state = readJson(path.join(o.dir, "state.json"), { durations: {} });
  const summary = {
    id,
    runDir,
    cpus: o.cpus,
    cap: o.cap,
    workers: o.workers,
    shards: o.shards,
    slots: o.slots,
    vitest: o.vitest,
    limit: limited ?? limitText(o.limit, o),
    scope: o.scope,
    mode: "",
    reasons: [],
    narrowed: [],
    stages,
    jobs: [],
    reruns: [],
    warnings: [],
    ok: false,
    head: "",
    dirty: false,
  };

  // Load average and free memory, sampled while it runs (Linux only).
  const load = { peak: 0, end: null, minFreeMb: null };
  const sample = () => {
    if (!existsSync("/proc/loadavg")) return;
    const one = Number(readFileSync("/proc/loadavg", "utf8").split(" ")[0]);
    load.peak = Math.max(load.peak, one);
    load.end = one;
    const m = /MemAvailable:\s+(\d+)/.exec(readFileSync("/proc/meminfo", "utf8"));
    if (m) load.minFreeMb = Math.min(load.minFreeMb ?? Infinity, Math.round(Number(m[1]) / 1024));
    const slice = process.env.POLVO_CHECKS_SLICE;
    const current = slice && `/sys/fs/cgroup/${slice}/memory.current`;
    if (current && existsSync(current)) {
      const mb = Math.round(Number(readFileSync(current, "utf8")) / 1024 ** 2);
      load.slicePeakMb = Math.max(load.slicePeakMb ?? 0, mb);
    }
  };
  const sampler = setInterval(sample, 5000);

  // The host's job tokens, shared with the other slots' runs (hostTokens()).
  let tokens = null;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(sampler);
    tokens?.releaseAll();
    killChildren("SIGKILL");
    if (!dry && !launched && has("docker")) removeContainers(`name=^${container}$`);
    rmSync(tmpRoot, { recursive: true, force: true });
  };
  const finish = (code) => {
    sample();
    const slice = process.env.POLVO_CHECKS_SLICE;
    const events = slice && `/sys/fs/cgroup/${slice}/memory.events`;
    if (events && existsSync(events)) {
      const m = /oom_kill (\d+)/.exec(readFileSync(events, "utf8"));
      load.oomKills = m ? Number(m[1]) : 0;
    }
    summary.load = load;
    summary.totalSecs = (Date.now() - t0) / 1000;
    summary.ok = code === 0;
    const text = summaryText(summary);
    writeFileSync(path.join(runDir, "summary.txt"), text);
    writeFileSync(path.join(runDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
    writeFileSync(path.join(runDir, "exit-code"), `${code}\n`);
    say(`\n${text}`);
    return code;
  };
  /** A dry run's end: no summary file, so its warnings go to stderr. */
  const dryEnd = (code) => {
    for (const w of summary.warnings) process.stderr.write(`warning: ${w}\n`);
    return code;
  };
  let interrupted = false;
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => {
      if (interrupted) return;
      interrupted = true;
      say(`\n${sig}: stopping and cleaning up`);
      summary.warnings.push(`interrupted by ${sig}`);
      killChildren("SIGTERM");
      setTimeout(() => {
        cleanup();
        finish(130);
        process.exit(130);
      }, 2000).unref();
    });
  }
  process.on("exit", cleanup);

  try {
    if (!dry) {
      mkdirSync(runDir, { recursive: true });
      say(`checks ${id}\n  logs ${runDir}`);
      rmSync(path.join(o.dir, "latest"), { force: true });
      symlinkSync(runDir, path.join(o.dir, "latest"));
      pruneRuns(o.dir);
      // Leftovers of a run that was killed: we hold the lock, so no other run is alive. (Through
      // the launcher the lock is a slot's, and so is tmpBase: another slot's files are elsewhere.)
      if (!launched && has("docker")) removeContainers("label=polvo-checks=1");
      for (const old of existsSync(tmpBase) ? readdirSync(tmpBase) : [])
        if (old !== id) rmSync(path.join(tmpBase, old), { recursive: true, force: true });
    }

    summary.head = sh("git", ["log", "--oneline", "-1"]).trim();
    summary.dirty = sh("git", ["status", "--porcelain", "--untracked-files=no"]).trim() !== "";

    mkdirSync(tmpRoot, { recursive: true });
    for (const where of [o.dir, tmpRoot]) {
      const fs = statfsSync(where);
      const free = fs.bavail * fs.bsize;
      if (free < MIN_FREE_BYTES) {
        summary.warnings.push(
          `${(free / 1024 ** 3).toFixed(1)} GB free under ${where}: needs 5 GB`,
        );
        return dry ? dryEnd(2) : finish(2);
      }
    }
    stage("setup");

    // Install: skipped when the lockfile, the workspace file and Node are what the last install in
    // this checkout saw (its key is kept in node_modules: slots have a checkout each).
    const installKey = createHash("sha256")
      .update(readFileSync(path.join(ROOT, "pnpm-lock.yaml")))
      .update(readFileSync(path.join(ROOT, "pnpm-workspace.yaml")))
      .update(`${process.version} ${ROOT}`)
      .digest("hex");
    const keyFile = path.join(ROOT, "node_modules", ".polvo-checks-install");
    // The key also names the install it was written after (pnpm's own record), so an install by
    // anything else in this checkout, such as a branch with an older copy of this script, is seen.
    const modulesFile = path.join(ROOT, "node_modules", ".modules.yaml");
    const installMark = () =>
      `${installKey} ${createHash("sha256").update(readFileSync(modulesFile)).digest("hex")}`;
    const installed =
      existsSync(modulesFile) &&
      existsSync(keyFile) &&
      readFileSync(keyFile, "utf8").trim() === installMark();
    if (installed || dry) say(`install: ${installed ? "skipped, lockfile unchanged" : "needed"}`);
    else {
      say("install: pnpm install --frozen-lockfile");
      const r = await run("pnpm", ["install", "--frozen-lockfile"], {
        log: path.join(runDir, "install.log"),
      });
      const status = r.code === 0 ? "passed" : "failed";
      summary.jobs.push({ id: "install", kind: "setup", status, secs: r.secs });
      if (r.code !== 0) return finish(1);
      writeFileSync(keyFile, `${installMark()}\n`);
    }
    stage("install");

    // Scope: which packages, and whether the static checks and script tests run.
    const all = workspace();
    let chosen = all;
    let everything = true;
    let lintRoot = true;
    let scripts = true;
    let typecheckFilters;
    // A step run narrows these packages' tests to what the change reaches, since this commit.
    let changedSince = null;
    if (o.only.length > 0) {
      chosen = pickPackages(all, o.only);
      everything = false;
      lintRoot = false;
      scripts = false;
      summary.mode = "only";
      summary.reasons.push(`--only ${chosen.map((p) => p.name).join(", ")}`);
    } else if (!o.all) {
      const refExists = (ref) =>
        spawnSync("git", ["rev-parse", "--verify", "-q", `${ref}^{commit}`], { cwd: ROOT })
          .status === 0;
      let name;
      const branch = () => (name ??= defaultBranch({ git: gitIn(ROOT), env: process.env }));
      if (!o.base && !dry)
        spawnSync("git", fetchDefaultBranchArgs(branch()), { cwd: ROOT, stdio: "ignore" });
      // As CI scopes it (ci-scope.mjs): the changed packages are tested, their dependents only
      // typechecked; a change outside the packages runs the script tests.
      const s = scope(
        { base: defaultBase(o.base, refExists, process.env, branch) },
        localRepo(ROOT),
      );
      summary.mode = `changed (${s.mode})`;
      summary.reasons.push(...s.reasons);
      if (s.mode !== "full") {
        chosen = all.filter((p) => s.packages.includes(p.name));
        everything = false;
        typecheckFilters = s.typecheck ? s.typecheck.split(" ").filter(Boolean) : [];
        lintRoot = s.lint_root;
        scripts = s.scripts;
      }
      if (o.scope === "step") {
        if (s.mode === "affected" && s.base) changedSince = s.base;
        else if (s.mode === "full")
          summary.narrowed.push("none: no base to compare with, so every test file of every package");
      }
    } else summary.mode = "all";
    if (o["tests-only"]) {
      lintRoot = false;
      scripts = false;
    }
    const filters = everything ? [] : chosen.map((p) => `--filter=${p.name}`);
    typecheckFilters ??= filters;
    const doLint = !o["tests-only"] && chosen.length > 0;
    // A root config change typechecks every package, even with none changed.
    const doTypecheck = !o["tests-only"] && (chosen.length > 0 || typecheckFilters.length > 0);

    const shards = o.shards;
    const tests = testJobs(chosen, { backends: o.backends, shards, changed: changedSince });
    if (changedSince)
      for (const p of chosen.filter((c) => NARROWED.includes(c.name)))
        summary.narrowed.push(
          `${p.name}: only the test files related to the files changed since ${changedSince.slice(0, 12)} (vitest --changed)`,
        );
    if (o.scope === "step") {
      if (summary.narrowed.length === 0 && chosen.length > 0)
        summary.narrowed.push("not engine, api or web: the changed packages' whole suites");
      summary.reasons.push(`database suites on ${o.backends.join(" and ")} only`);
    }
    const { builds, testNeedsBuild } =
      chosen.length > 0
        ? buildsNeeded(["test", ...(doLint ? ["lint"] : [])], filters)
        : { builds: [], testNeedsBuild: new Map() };
    if (doTypecheck) {
      // The dependents' typecheck needs their dependencies built too.
      for (const b of buildsNeeded(["typecheck"], typecheckFilters).builds)
        if (!builds.includes(b)) builds.push(b);
      builds.sort();
    }

    // Postgres, only when a job needs it: the launcher's (up already, or started now on request),
    // or one started here; the jobs that need it wait.
    let pgUrl = null;
    const pgReady = !(tests.some((j) => j.backend === "pg") && !dry)
      ? Promise.resolve(null)
      : process.env.POLVO_CHECKS_PG_URL
        ? Promise.resolve((pgUrl = process.env.POLVO_CHECKS_PG_URL))
        : pgRequest
          ? askForPostgres(pgRequest, process.env.POLVO_CHECKS_PG_ANSWER ?? "").then(
              (u) => (pgUrl = u),
            )
          : startPostgres(container, path.join(runDir, "postgres.log")).then((u) => (pgUrl = u));
    pgReady.catch(() => {});

    // The parallel stage: build, static checks and the parallel lane's tests under one cap.
    const durations = state.durations ?? {};
    const fileCount = new Map();
    const estimate = (j) => {
      if (durations[j.id]) return durations[j.id];
      if (j.kind !== "test") return 240;
      if (!fileCount.has(j.dir)) fileCount.set(j.dir, countTests(path.join(ROOT, j.dir)));
      return (fileCount.get(j.dir) * 4) / (shards[j.pkg] ?? 1);
    };
    const turbo = path.join(ROOT, "node_modules", ".bin", "turbo");
    const staticEnv = {
      ...process.env,
      TURBO_TELEMETRY_DISABLED: "1",
      NO_COLOR: "1",
      TMPDIR: path.join(tmpRoot, "static"),
    };
    const logOf = (jid) => path.join(runDir, `${jid}.log`);
    const command = (jid, cmd, args, extra = {}) => ({
      id: jid,
      kind: "static",
      lane: "parallel",
      ...extra,
      run: async () => {
        mkdirSync(staticEnv.TMPDIR, { recursive: true });
        const r = await run(cmd, args, { env: staticEnv, log: logOf(jid) });
        return { status: r.code === 0 ? "passed" : "failed", secs: r.secs };
      },
    });
    const jobs = [];
    if (builds.length > 0) {
      const args = ["run", "build", ...builds.map((n) => `--filter=${n}`)];
      // As many at once as the run has jobs: its cap already follows its CPUs and memory.
      args.push(`--concurrency=${Math.max(2, o.cap)}`, "--output-logs=errors-only");
      jobs.push(command("build", turbo, args, { first: true }));
    }
    const afterBuild = builds.length > 0 ? ["build"] : [];
    // --only: the builds they need ran in the build job; turbo restores nothing under the tests.
    // One package at a time on a small host (tsc and eslint hold a large heap each); more when
    // the run has jobs to spare, so they do not end alone after the tests.
    const tail = [
      "--only",
      `--concurrency=${staticConcurrency(o.cap)}`,
      "--output-logs=errors-only",
      "--continue",
    ];
    // Lint the changed packages; typecheck them and their dependents.
    if (doTypecheck)
      jobs.push(
        command("typecheck", turbo, ["run", "typecheck", ...typecheckFilters, ...tail], {
          after: afterBuild,
        }),
      );
    if (doLint)
      jobs.push(
        command("lint", turbo, ["run", "lint", ...filters, ...tail], { after: afterBuild }),
      );
    if (lintRoot) jobs.push(command("lint-root", "pnpm", ["lint:root"]));
    if (scripts) {
      const files = readdirSync(path.join(ROOT, "scripts"))
        .filter((f) => f.endsWith(".test.mjs"))
        .map((f) => `scripts/${f}`);
      jobs.push(command("scripts", process.execPath, ["--test", ...files]));
      if (has("shellcheck"))
        jobs.push(command("shellcheck", "shellcheck", ["-S", "warning", ...SHELLCHECKED]));
      else summary.warnings.push("shellcheck is not installed here: skipped (CI runs it)");
    }

    /** Runs vitest for a test job: `files` replaces the lane's arguments (a re-run). */
    const vitest = async (j, files) => {
      const env = { ...process.env, NO_COLOR: "1", POLVO_REQUIRE_TEST_DB: "1" };
      // Under a CPU quota the UI suites' waits get room (their test setup reads it); never else.
      if (limited && o.limit.kind === "quota") env.POLVO_TEST_SLOW_CPU = "1";
      else delete env.POLVO_TEST_SLOW_CPU;
      env.TMPDIR = path.join(tmpRoot, j.id);
      delete env.TEST_DATABASE_URL;
      delete env.POLVO_TEST_DATABASE_URL;
      delete env.POLVO_TEST_DB;
      if (j.backend === "sqlite") env.POLVO_TEST_DB = "sqlite";
      if (j.backend === "pg") {
        await pgReady;
        const db = `polvo_check_${j.id.replace(/-/g, "_")}`;
        await createDatabase(pgUrl, db);
        env.POLVO_TEST_DB = "pg";
        env.TEST_DATABASE_URL = `${pgUrl}/${db}`;
      }
      mkdirSync(env.TMPDIR, { recursive: true });
      const report = path.join(runDir, `${j.id}.json`);
      const args = files
        ? ["run", ...files, `--maxWorkers=${o.workers}`]
        : vitestArgs(j, { workers: o.workers, report, extra: o.vitest });
      const bin = path.join(ROOT, j.dir, "node_modules", ".bin", "vitest");
      const cwd = path.join(ROOT, j.dir);
      const r = await run(bin, args, { cwd, env, log: logOf(j.id) });
      rmSync(env.TMPDIR, { recursive: true, force: true });
      const status = r.code === 0 ? "passed" : "failed";
      const why = r.signal === "SIGKILL" ? "killed: out of memory?" : undefined;
      return { status, secs: r.secs, why, counts: files ? undefined : readReport(report, cwd) };
    };
    const parallelTests = tests.filter((j) => j.lane === "parallel");
    const serialTests = tests.filter((j) => j.lane === "serial");
    for (const j of parallelTests) {
      const after = testNeedsBuild.get(j.pkg) ? afterBuild : [];
      jobs.push({ ...j, after, run: () => vitest(j) });
    }
    const ordered = [
      ...jobs.filter((j) => j.first),
      ...longestFirst(
        jobs.filter((j) => !j.first),
        estimate,
      ),
    ];
    stage("plan");

    if (dry) {
      say(`mode ${summary.mode}`);
      for (const r of summary.reasons) say(`  - ${r}`);
      say(`builds: ${builds.join(", ") || "none"}`);
      say(`parallel stage (cap ${o.cap}, ${o.workers} vitest workers per job), longest first:`);
      for (const j of ordered) {
        const after = j.after?.length ? `  after ${j.after.join(", ")}` : "";
        say(`  ${j.id}  ~${Math.round(estimate(j))}s${after}`);
      }
      say("serial stage, one at a time:");
      for (const j of serialTests) say(`  ${j.id}  vitest ${serialArgs(j.pkg).join(" ")}`);
      return 0;
    }

    const line = (j, r) => {
      const secs = r.secs !== undefined ? ` ${fmtSecs(r.secs)}` : "";
      say(`${r.status.padEnd(7)} ${j.id}${secs}${r.why ? ` (${r.why})` : ""}`);
    };
    // Other slots' serial stages wait for this parallel stage, and it for theirs (serial.lock).
    const serialLock = path.join(o.dir, "serial.lock");
    const shared = await holdLock(serialLock, { exclusive: false, timeoutSecs: SERIAL_WAIT_SECS });
    // With slots, each job also takes one of the host's o.cap job tokens: runs in other slots
    // share them, so the host never runs more than o.cap jobs whatever the number of runs.
    let planned = ordered;
    if (o.slots > 1) {
      tokens = hostTokens(path.join(o.dir, "tokens"), o.cap);
      planned = ordered.map((j) => ({
        ...j,
        run: async () => {
          const release = await tokens.acquire();
          try {
            return await j.run();
          } finally {
            release();
          }
        },
      }));
    }
    // Each result goes into the summary as it ends, so a stopped run still shows what finished.
    const parallel = await pool(
      planned,
      o.cap,
      (j) => say(`start   ${j.id}`),
      (j, r) => {
        line(j, r);
        summary.jobs.push({ ...strip(j), ...r });
      },
    );
    stage("parallel");
    shared?.release();

    // The serial lane and the re-runs: one job at a time, nothing else running, here or in
    // another slot (once its parallel stage ends; at most SERIAL_WAIT_SECS).
    let alone = { release() {} };
    if (serialTests.length > 0 || summary.jobs.some((j) => j.kind === "test" && j.status === "failed")) {
      alone = await holdLock(serialLock, { exclusive: true, timeoutSecs: SERIAL_WAIT_SECS });
      if (!alone)
        summary.warnings.push(
          `the serial lane ran without waiting any longer for other slots (${SERIAL_WAIT_SECS} s, ${serialLock})`,
        );
      stage("wait");
    }
    for (const j of serialTests) {
      const blocked = testNeedsBuild.get(j.pkg) && parallel.get("build")?.status !== "passed";
      say(`start   ${j.id}`);
      const r = blocked
        ? { status: "skipped", why: "build did not pass" }
        : await vitest(j).catch((err) => ({ status: "failed", secs: 0, why: err.message }));
      line(j, r);
      summary.jobs.push({ ...strip(j), ...r });
    }
    if (serialTests.length > 0) stage("serial");

    // Each failed test file alone: a file that passes here failed from load (a flake), not a bug.
    // The run stays red either way.
    const failed = summary.jobs
      .filter((j) => j.kind === "test" && j.status === "failed")
      .flatMap((j) => (j.counts?.failedFiles ?? []).map((file) => ({ j, file })))
      .slice(0, RERUN_MAX);
    for (const { j, file } of failed) {
      const again = { ...j, id: `${j.id}-rerun${summary.reruns.length + 1}` };
      const r = await vitest(again, [file]).catch(() => ({ status: "failed" }));
      say(`rerun   ${j.id} ${file}: ${r.status} alone`);
      summary.reruns.push({ job: j.id, file, alone: r.status });
    }
    if (failed.length > 0) stage("rerun");
    alone?.release();

    // Durations, for the next run's order.
    for (const j of summary.jobs)
      if (j.status === "passed" && j.secs) durations[j.id] = Math.round(j.secs);
    state.durations = durations;
    saveState(o.dir, state);

    return finish(summary.jobs.every((j) => j.status === "passed") ? 0 : 1);
  } catch (err) {
    summary.warnings.push(`checks stopped: ${err.stack ?? err.message}`);
    return dry ? dryEnd(1) : finish(1);
  } finally {
    cleanup();
  }
}

/** A job without its function, for the summary. */
const strip = ({ run: _run, after: _after, ...rest }) => rest;

function countTests(dir) {
  let n = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.test\.[cm]?[jt]sx?$/.test(e.name)) n++;
    }
  };
  if (existsSync(path.join(dir, "test"))) walk(path.join(dir, "test"));
  if (existsSync(path.join(dir, "src"))) walk(path.join(dir, "src"));
  return n;
}

/** Writes state.json whole (a rename): runs in other slots read it at their start. */
function saveState(dir, state) {
  const file = path.join(dir, "state.json");
  writeFileSync(`${file}.${process.pid}`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${file}.${process.pid}`, file);
}

function pruneRuns(dir) {
  const runs = path.join(dir, "runs");
  const all = readdirSync(runs).sort();
  for (const old of all.slice(0, Math.max(0, all.length - KEEP_RUNS)))
    rmSync(path.join(runs, old), { recursive: true, force: true });
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  // A closed output (its reader stopped) must not end the run before its cleanup and summary.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`checks: ${err.stack ?? err.message}\n`);
      process.exit(1);
    },
  );
}
