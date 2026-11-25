// pnpm checks: the whole check (install, build, typecheck, lint, every test suite on Postgres and
// on SQLite) on one machine, as fast as its CPUs allow, with one summary at the end. Made for the
// shared check host (2 vCPUs): one run at a time (a lock), a throwaway Postgres, its own temp dir,
// everything removed on exit. Detach it and read the summary later; an ssh drop does not stop it.
// It may use a fifth of the machine and no more: the rest is the app's (see "The limit" below).
//
//   pnpm checks [--base ref]            what changed since the merge base with origin/dev (the
//                                       default, also --changed), as CI scopes it (ci-scope.mjs):
//                                       the changed packages are tested, their dependents only
//                                       typechecked; root changes run the script tests
//   pnpm checks --all                   everything (by hand only; nothing runs it by default)
//   pnpm checks --only engine --only db only these packages (name, folder, or the name's last part)
//   pnpm checks --backends sqlite       the database suites on these backends only (pg,sqlite)
//   pnpm checks --ref origin/feat/x     check out this ref (detached) first; refuses local changes
//   pnpm checks --tests-only            no typecheck, lint or script tests
//   pnpm checks --detach                run in the background; prints where the summary will be
//   pnpm checks --dry-run               print the plan, run nothing
//   --limit 90%    the run's share of the machine: CPU and memory (default 90%, or POLVO_CHECKS_LIMIT);
//                  --limit priority: no CPU quota, lowest CPU and IO priority; --limit none: no limit
//   --memory MB    the run's memory ceiling (default: the limit's share; 50% with priority)
//   --cap N        jobs at once (default: from the limit); --workers N  vitest workers per job
//   --vitest=ARG   one more argument for every vitest job (repeatable), e.g. --vitest=--no-isolate
//   --lock path    the lock (default /opt/polvo/checks.lock, or POLVO_CHECKS_LOCK)
//   --dir path     logs, summaries and temp files (default ~/.cache/polvo-checks, or POLVO_CHECKS_DIR)
//
// How it runs (the stages in the summary):
//   prepare   lock, --ref, free disk (>= 5 GB), scope, install (skipped when the lockfile and Node
//             did not change since the last install here); the Postgres container starts here
//   parallel  build of what the tests and typecheck need, then typecheck, lint, script tests and
//             every test job (package x backend x shard, the serial lane's files excluded) under
//             one concurrency cap, longest first (durations of the last run); tests that need no
//             build start while it builds
//   serial    the serial lane (scripts/test-lanes.mjs), one job at a time, nothing else running
//   rerun     each failed test file alone, to tell a load flake from a real failure (the run stays
//             red either way)
//
// Database suites: a package that is @polvo/db or depends on it runs once per backend. Postgres:
// one pgvector container per run (tmpfs, fsync off, as CI), a database per job named
// polvo_check_* (the api suites' template database needs "check" in the name). SQLite: a temp dir
// per test file, under this run's TMPDIR. POLVO_REQUIRE_TEST_DB=1: a database that does not
// answer fails instead of skipping.
//
// The limit: the whole run (this script, everything it starts, its Postgres container) runs in the
// systemd slice polvo_checks.slice. With --limit 90% (the default) the slice gets CPUQuota = 90% of
// all CPUs and MemoryMax = 90% of the memory, no swap, a low IO weight; with --limit priority it
// gets no CPU quota but CPU and IO weight 1 (it only gets CPU the app leaves idle). Both run at
// nice 19 and idle IO class, and the job cap and vitest workers follow the CPU share. Placing the
// run in the slice takes root: run it as root and it drops to the repository's owner (setpriv);
// started as anyone else it refuses, unless --limit none.
//
// Output: <dir>/runs/<id>/ holds one log per job, vitest's JSON reports, summary.txt,
// summary.json and exit-code (written last; absent while running). <dir>/latest points at the
// newest run. Exit code: 0 green, 1 a failure, 2 bad usage or a refused start, 130 interrupted.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chownSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  statfsSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SHELLCHECKED, defaultBase, localRepo } from "./check-changed.mjs";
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
 * Test jobs per package: the big suites split with vitest --shard so the cap stays busy to the
 * end, instead of one long job finishing alone. Measured on the check host (2 vCPUs).
 */
export const SHARDS = { "@polvo/engine": 3, "@polvo/api": 2 };
/** Runs kept under <dir>/runs. */
const KEEP_RUNS = 10;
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
 * The test jobs for the chosen packages: { id, kind: "test", pkg, dir, backend, shard, lane }.
 * `backend` is "pg", "sqlite" or null (no database suites). The serial lane is one job per
 * package, never sharded, on the first backend only: its files time the sandbox or test the
 * walls, none of them reads the database, and every job there is time nothing else can use.
 */
export function testJobs(packages, { backends, shards = SHARDS, serial = SERIAL }) {
  const jobs = [];
  for (const p of packages) {
    const dbs = p.db ? backends : [null];
    for (const backend of dbs) {
      const n = shards[p.name] ?? 1;
      for (let i = 1; i <= n; i++) {
        const shard = n > 1 ? `${i}/${n}` : "";
        const id = [slug(p.name), backend, shard && `${i}of${n}`].filter(Boolean).join("-");
        jobs.push({ id, kind: "test", pkg: p.name, dir: p.path, backend, shard, lane: "parallel" });
      }
    }
    if ((serial[p.name] ?? []).length > 0 && dbs.length > 0) {
      const backend = dbs[0];
      const id = [slug(p.name), backend, "serial"].filter(Boolean).join("-");
      jobs.push({ id, kind: "test", pkg: p.name, dir: p.path, backend, shard: "", lane: "serial" });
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
  out.push(`polvo checks ${s.id}  ${s.head}${s.dirty ? " (+ local changes)" : ""}  mode ${s.mode}`);
  for (const r of s.reasons ?? []) out.push(`  - ${r}`);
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
  const used = s.load?.slicePeakMb ? `, the run's peak memory ${s.load.slicePeakMb} MB` : "";
  const oom = s.load?.oomKills
    ? `, ${s.load.oomKills} out-of-memory kills in the slice (since boot)`
    : "";
  const mem =
    (s.load?.minFreeMb != null ? `, memory available at least ${s.load.minFreeMb} MB` : "") +
    used +
    oom;
  out.push(
    "",
    `load: peak ${s.load?.peak ?? "?"} (1 min avg), end ${s.load?.end ?? "?"}${mem}; ${s.cpus} CPUs, cap ${s.cap}, ${s.workers} vitest workers per job${s.vitest?.length ? ` (+ ${s.vitest.join(" ")})` : ""}`,
  );
  out.push(`limit: ${s.limit ?? "none"}`);
  out.push(`logs: ${s.runDir}`);
  out.push(`${s.ok ? "GREEN" : "RED"}  total ${fmtSecs(s.totalSecs)}`);
  return `${out.join("\n")}\n`;
}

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
async function startPostgres(name, log, slice) {
  const port = await freePort();
  // In the run's slice, so the limit holds it too. Its data stays on disk (in the container, gone
  // with it), not on tmpfs: tmpfs pages would count against the run's memory.
  const parent = slice ? [`--cgroup-parent=${slice}`] : [];
  const r = await run(
    "docker",
    [
      "run",
      "-d",
      "--name",
      name,
      "--label",
      "polvo-checks=1",
      ...parent,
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

function createDatabase(name, db) {
  const r = spawnSync(
    "docker",
    [
      "exec",
      name,
      "psql",
      "-U",
      "polvo",
      "-d",
      "polvo_check",
      "-v",
      "ON_ERROR_STOP=1",
      "-qc",
      `create database ${db}`,
    ],
    { encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`create database ${db}: ${r.stderr}`);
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
      base: { type: "string" },
      ref: { type: "string" },
      only: { type: "string", multiple: true, default: [] },
      backends: { type: "string", default: "pg,sqlite" },
      cap: { type: "string" },
      workers: { type: "string" },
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
  const backends = values.backends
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
  const cpus = os.availableParallelism();
  const limit = parseLimit(values.limit ?? process.env.POLVO_CHECKS_LIMIT ?? "90%");
  const totalMb = Math.floor(os.totalmem() / 1024 ** 2);
  const memoryMb =
    int(values.memory, "memory") ??
    (limit.kind === "quota"
      ? Math.floor((totalMb * limit.pct) / 100)
      : limit.kind === "priority"
        ? Math.floor(totalMb / 2)
        : null);
  // The CPU share decides how many jobs and workers: 0.4 of a CPU is one job with one worker.
  const share = limit.kind === "quota" ? (cpus * limit.pct) / 100 : cpus;
  return {
    ...values,
    backends,
    cpus,
    limit,
    memoryMb,
    cap: int(values.cap, "cap") ?? Math.max(1, Math.round(share)),
    workers: int(values.workers, "workers") ?? Math.max(1, Math.min(2, Math.round(share))),
    lock: values.lock ?? process.env.POLVO_CHECKS_LOCK ?? "/opt/polvo/checks.lock",
    dir: values.dir ?? process.env.POLVO_CHECKS_DIR,
  };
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

/** The slice's properties for a limit (systemctl set-property). */
export function sliceProperties(limit, { cpus, memoryMb }) {
  const mem = memoryMb
    ? [`MemoryMax=${memoryMb}M`, "MemorySwapMax=0"]
    : ["MemoryMax=", "MemorySwapMax="];
  if (limit.kind === "quota")
    return [`CPUQuota=${Math.round(cpus * limit.pct)}%`, "CPUWeight=100", "IOWeight=10", ...mem];
  return ["CPUQuota=", "CPUWeight=1", "IOWeight=1", ...mem];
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
  .slice(0, 25)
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

export const SLICE = "polvo_checks.slice";

/**
 * Runs this script again inside the slice, with its limit set, as the repository's owner. In the
 * foreground a scope (output here); with --detach a service (output to the run's output.txt), which
 * an ssh drop does not touch. Root only: placing a process in a system slice needs it.
 */
async function inSlice(argv, o) {
  const fail = (msg) => {
    process.stderr.write(`checks: ${msg}\n`);
    return 2;
  };
  if (!has("systemd-run"))
    return fail("no systemd here to hold the limit; --limit none runs without one");
  if (process.getuid?.() !== 0)
    return fail(
      `the limit (${limitText(o.limit, o)}) needs root to place the run in ${SLICE}. ` +
        "Run it as root (it runs as the repository's owner), or pass --limit none.",
    );
  const { uid } = statSync(ROOT);
  const [user, , , gid, , home] = sh("getent", ["passwd", String(uid)])
    .trim()
    .split(":");
  const dir = path.resolve(o.dir ?? path.join(home, ".cache", "polvo-checks"));
  const set = spawnSync(
    "systemctl",
    ["set-property", "--runtime", SLICE, ...sliceProperties(o.limit, o)],
    {
      encoding: "utf8",
    },
  );
  if (set.status !== 0) return fail(`systemctl set-property ${SLICE}: ${set.stderr.trim()}`);

  const id = newRunId();
  const env = {
    PATH: `${path.dirname(process.execPath)}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    HOME: home,
    USER: user,
    LOGNAME: user,
    LANG: process.env.LANG ?? "C.UTF-8",
    POLVO_CHECKS_LIMITED: limitText(o.limit, o),
    POLVO_CHECKS_SLICE: SLICE,
    POLVO_CHECKS_RUN: id,
  };
  for (const [k, v] of Object.entries(process.env))
    if (/^(POLVO_|TURBO_)/.test(k) && !(k in env)) env[k] = v;
  const args = [...argv.filter((a) => a !== "--detach"), "--dir", dir];
  const cmd = [
    "setpriv",
    `--reuid=${uid}`,
    `--regid=${gid}`,
    "--init-groups",
    "/usr/bin/env",
    "-i",
    ...Object.entries(env).map(([k, v]) => `${k}=${v}`),
    process.execPath,
    SELF,
    ...args,
  ];
  if (o.detach) {
    const runDir = path.join(dir, "runs", id);
    mkdirSync(runDir, { recursive: true });
    for (const d of [dir, path.join(dir, "runs"), runDir]) chownSync(d, uid, Number(gid));
    const out = path.join(runDir, "output.txt");
    const r = spawnSync(
      "systemd-run",
      [
        `--unit=polvo-checks-${id}`,
        `--slice=${SLICE}`,
        "--quiet",
        "--collect",
        `--working-directory=${process.cwd()}`,
        // A job killed for memory fails on its own; the run goes on and reports it.
        "-p",
        "OOMPolicy=continue",
        "-p",
        `StandardOutput=append:${out}`,
        "-p",
        `StandardError=append:${out}`,
        "--",
        ...cmd,
      ],
      { encoding: "utf8" },
    );
    if (r.status !== 0) return fail(`systemd-run: ${r.stderr.trim()}`);
    process.stdout.write(
      `checks started in the background: unit polvo-checks-${id}, limit ${env.POLVO_CHECKS_LIMITED}.\n` +
        `  follow:  tail -f ${out}\n` +
        `  done when ${path.join(runDir, "exit-code")} exists; summary: ${path.join(runDir, "summary.txt")}\n` +
        `  stop:    systemctl stop polvo-checks-${id}\n`,
    );
    return 0;
  }
  return new Promise((resolve) => {
    const child = spawn(
      "systemd-run",
      [
        "--scope",
        "--quiet",
        "--collect",
        `--slice=${SLICE}`,
        "-p",
        "OOMPolicy=continue",
        "--",
        ...cmd,
      ],
      {
        stdio: "inherit",
      },
    );
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill(sig));
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 130 : 1)));
  });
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
  if (!o["dry-run"] && o.limit.kind !== "none" && !process.env.POLVO_CHECKS_LIMITED)
    return inSlice(argv, o);
  o.dir = path.resolve(o.dir ?? path.join(os.homedir(), ".cache", "polvo-checks"));
  if (o.detach) {
    detach(argv, o);
    return 0;
  }
  if (!o["dry-run"]) {
    const locked = underLock(argv, o);
    if (locked) return locked;
  }
  return checks(o);
}

async function checks(o) {
  const t0 = Date.now();
  const dry = o["dry-run"];
  const id = process.env.POLVO_CHECKS_RUN ?? newRunId();
  const runDir = path.join(o.dir, "runs", id);
  // Temp files outside any home folder: tests that look for a user's own config files up the
  // tree (the Cursor plugin refuses a folder under ~/.claude/settings.json) must not find one.
  // On the main disk (/var/tmp), not a tmpfs.
  const tmpBase =
    process.env.POLVO_CHECKS_TMP ??
    (existsSync("/var/tmp")
      ? `/var/tmp/polvo-checks-${os.userInfo().username}`
      : path.join(o.dir, "tmp"));
  const tmpRoot = path.join(tmpBase, id);
  const container = `polvo-checks-${id}`;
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
  const state = readJson(path.join(o.dir, "state.json"), { install: null, durations: {} });
  const summary = {
    id,
    runDir,
    cpus: o.cpus,
    cap: o.cap,
    workers: o.workers,
    vitest: o.vitest,
    limit: limited ?? limitText(o.limit, o),
    mode: "",
    reasons: [],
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

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(sampler);
    killChildren("SIGKILL");
    if (!dry && has("docker")) removeContainers(`name=^${container}$`);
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
      // Leftovers of a run that was killed: we hold the lock, so no other run is alive.
      if (has("docker")) removeContainers("label=polvo-checks=1");
      for (const old of existsSync(tmpBase) ? readdirSync(tmpBase) : [])
        if (old !== id) rmSync(path.join(tmpBase, old), { recursive: true, force: true });
    }

    if (o.ref) {
      if (sh("git", ["status", "--porcelain", "--untracked-files=no"]).trim()) {
        summary.warnings.push("--ref refused: the working tree has local changes");
        return finish(2);
      }
      spawnSync("git", ["fetch", "--quiet", "origin"], { cwd: ROOT, stdio: "ignore" });
      sh("git", ["checkout", "--quiet", "--detach", o.ref]);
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
        return dry ? 2 : finish(2);
      }
    }
    stage("setup");

    // Install: skipped when the lockfile, the workspace file and Node are what the last install saw.
    const installKey = createHash("sha256")
      .update(readFileSync(path.join(ROOT, "pnpm-lock.yaml")))
      .update(readFileSync(path.join(ROOT, "pnpm-workspace.yaml")))
      .update(`${process.version} ${ROOT}`)
      .digest("hex");
    const installed =
      existsSync(path.join(ROOT, "node_modules", ".modules.yaml")) && state.install === installKey;
    if (installed || dry) say(`install: ${installed ? "skipped, lockfile unchanged" : "needed"}`);
    else {
      say("install: pnpm install --frozen-lockfile");
      const r = await run("pnpm", ["install", "--frozen-lockfile"], {
        log: path.join(runDir, "install.log"),
      });
      const status = r.code === 0 ? "passed" : "failed";
      summary.jobs.push({ id: "install", kind: "setup", status, secs: r.secs });
      if (r.code !== 0) return finish(1);
      state.install = installKey;
      saveState(o.dir, state);
    }
    stage("install");

    // Scope: which packages, and whether the static checks and script tests run.
    const all = workspace();
    let chosen = all;
    let everything = true;
    let lintRoot = true;
    let scripts = true;
    let typecheckFilters;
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
      if (!o.base && !dry)
        spawnSync("git", ["fetch", "--quiet", "origin", "dev"], { cwd: ROOT, stdio: "ignore" });
      // As CI scopes it (ci-scope.mjs): the changed packages are tested, their dependents only
      // typechecked; a change outside the packages runs the script tests.
      const s = scope({ base: defaultBase(o.base, refExists, process.env) }, localRepo(ROOT));
      summary.mode = `changed (${s.mode})`;
      summary.reasons.push(...s.reasons);
      if (s.mode !== "full") {
        chosen = all.filter((p) => s.packages.includes(p.name));
        everything = false;
        typecheckFilters = s.typecheck ? s.typecheck.split(" ").filter(Boolean) : [];
        lintRoot = s.lint_root;
        scripts = s.scripts;
      }
    } else summary.mode = "all";
    if (o["tests-only"]) {
      lintRoot = false;
      scripts = false;
    }
    const doStatic = !o["tests-only"] && chosen.length > 0;
    const filters = everything ? [] : chosen.map((p) => `--filter=${p.name}`);
    typecheckFilters ??= filters;

    // Shards only pay when jobs run side by side: each one collects its modules again.
    const shards = o.cap > 1 ? SHARDS : {};
    const tests = testJobs(chosen, { backends: o.backends, shards });
    const { builds, testNeedsBuild } =
      chosen.length > 0
        ? buildsNeeded(["test", ...(doStatic ? ["lint"] : [])], filters)
        : { builds: [], testNeedsBuild: new Map() };
    if (doStatic && typecheckFilters !== filters) {
      // The dependents' typecheck needs their dependencies built too.
      for (const b of buildsNeeded(["typecheck"], typecheckFilters).builds)
        if (!builds.includes(b)) builds.push(b);
      builds.sort();
    } else if (doStatic) {
      for (const b of buildsNeeded(["typecheck"], filters).builds)
        if (!builds.includes(b)) builds.push(b);
      builds.sort();
    }

    // Postgres starts now; the jobs that need it wait for it.
    let pgUrl = null;
    const pgReady =
      tests.some((j) => j.backend === "pg") && !dry
        ? startPostgres(
            container,
            path.join(runDir, "postgres.log"),
            process.env.POLVO_CHECKS_SLICE,
          ).then((u) => (pgUrl = u))
        : Promise.resolve(null);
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
      args.push(`--concurrency=${o.cpus}`, "--output-logs=errors-only");
      jobs.push(command("build", turbo, args, { first: true }));
    }
    const afterBuild = builds.length > 0 ? ["build"] : [];
    if (doStatic) {
      // --only: the builds they need ran in the build job; turbo restores nothing under the tests.
      const tail = ["--only", "--concurrency=1", "--output-logs=errors-only", "--continue"];
      // Lint the changed packages; typecheck them and their dependents.
      jobs.push(
        command("typecheck", turbo, ["run", "typecheck", ...typecheckFilters, ...tail], {
          after: afterBuild,
        }),
      );
      jobs.push(command("lint", turbo, ["run", "lint", ...filters, ...tail], { after: afterBuild }));
    }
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
        createDatabase(container, db);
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
    // Each result goes into the summary as it ends, so a stopped run still shows what finished.
    const parallel = await pool(
      ordered,
      o.cap,
      (j) => say(`start   ${j.id}`),
      (j, r) => {
        line(j, r);
        summary.jobs.push({ ...strip(j), ...r });
      },
    );
    stage("parallel");

    // The serial lane: one job at a time, nothing else running.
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

    // Durations, for the next run's order.
    for (const j of summary.jobs)
      if (j.status === "passed" && j.secs) durations[j.id] = Math.round(j.secs);
    state.durations = durations;
    saveState(o.dir, state);

    return finish(summary.jobs.every((j) => j.status === "passed") ? 0 : 1);
  } catch (err) {
    summary.warnings.push(`checks stopped: ${err.stack ?? err.message}`);
    return dry ? 1 : finish(1);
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

function saveState(dir, state) {
  writeFileSync(path.join(dir, "state.json"), `${JSON.stringify(state, null, 2)}\n`);
}

function pruneRuns(dir) {
  const runs = path.join(dir, "runs");
  const all = readdirSync(runs).sort();
  for (const old of all.slice(0, Math.max(0, all.length - KEEP_RUNS)))
    rmSync(path.join(runs, old), { recursive: true, force: true });
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(`checks: ${err.stack ?? err.message}\n`);
      process.exit(1);
    },
  );
}
