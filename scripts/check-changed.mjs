// pnpm check:changed: the checks CI would run for this branch, before you commit
// (docs/plans/ci-speed.design.md, S5). Same scope rules (ci-scope.mjs) and the same turbo tasks and
// filters as CI's static and test jobs, run here. Says what it skipped and why.
//
//   pnpm check:changed                  compare with the merge base with origin/dev (fetched first;
//                                       a local dev when there is no origin/dev)
//   pnpm check:changed --base main      compare with the merge base with another ref
//   pnpm check:changed --dry-run        print the commands, run nothing
//
// In polvo's check sandbox (a fix's checks) the copy has no origin: POLVO_CHECK_BASE names the
// merge base of the pull request's base and its head, and is the default base there (no fetch).
//
// Unlike CI it also sees what is not committed yet: changed and untracked files in the working
// tree count. The full check stays `pnpm lint && pnpm typecheck && pnpm test`.
//
// The database suites: with TEST_DATABASE_URL set, POLVO_REQUIRE_TEST_DB=1 as in CI (a database
// that does not answer fails instead of skipping). Without it they skip here, and it says so: CI
// runs them.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ownerOf, parseTurboLs, repo, scope } from "./ci-scope.mjs";

/** The shell scripts CI runs shellcheck on (ci.yml, job scripts). */
export const SHELLCHECKED = [
  "deploy/workspace/install.sh",
  "deploy/workspace/polvo",
  "deploy/workspace/release-assets.sh",
  "deploy/homelab/backup.sh",
  "deploy/homelab/restore.sh",
];

/**
 * The commands for a scope decision: { run: [{ name, cmd, args }], skipped: [{ name, why }] }.
 * `has(tool)` says whether an optional tool (shellcheck) is installed. `sandbox`: running in
 * Polvo's check sandbox (`POLVO_SANDBOX=1`), where turbo runs one task at a time so tsc, eslint
 * and vitest do not each hold a heap at once in the slot's memory (soak1 re-run, OOM kills).
 */
export function plan(s, { has = () => true, sandbox = false } = {}) {
  const run = [];
  const one = sandbox ? ["--concurrency=1"] : [];
  const skipped = [];
  const filters = s.filter ? s.filter.split(" ").filter(Boolean) : [];

  // CI job "static".
  const tasks = [];
  const staticFilters = [];
  if (s.code) {
    tasks.push("build", "lint", "typecheck");
    staticFilters.push(...filters);
  }
  if (s.lint_root) {
    tasks.push("lint:root");
    if (!s.code || staticFilters.length > 0) staticFilters.push("--filter=//");
  }
  if (tasks.length > 0) {
    run.push({
      name: tasks.join(", "),
      cmd: "pnpm",
      args: ["turbo", "run", ...tasks, ...staticFilters, "--continue", ...one],
    });
  } else {
    skipped.push({ name: "build, lint, typecheck", why: "no package and no root file changed" });
  }

  // CI jobs "test (<group>)", as one turbo run over the same packages (no shards).
  if (s.groups.length > 0) {
    run.push({
      name: "test",
      cmd: "pnpm",
      args: ["turbo", "run", "test", ...filters, "--continue", ...one],
    });
  } else {
    skipped.push({ name: "test", why: "no package changed" });
  }

  // CI jobs "scripts" and "scripts-macos", and "isolation".
  if (s.scripts) {
    run.push({ name: "script tests", cmd: "pnpm", args: ["test:scripts"] });
    if (has("shellcheck")) {
      run.push({ name: "shellcheck", cmd: "shellcheck", args: ["-S", "warning", ...SHELLCHECKED] });
    } else {
      skipped.push({ name: "shellcheck", why: "not installed here (CI runs it)" });
    }
  } else {
    skipped.push({ name: "script tests", why: "nothing under scripts/ or deploy/ changed" });
  }
  if (s.isolation) {
    skipped.push({
      name: "isolation",
      why: "the walls' code changed: CI runs it; locally `pnpm test:isolation` (needs Docker)",
    });
  } else {
    skipped.push({ name: "isolation", why: "the walls' code did not change" });
  }
  if (s.macos) {
    skipped.push({ name: "script tests on macOS", why: "CI runs them; here they ran on this OS" });
  }
  return { run, skipped };
}

/**
 * ci-scope's git and turbo calls, changed for a working tree: files changed since the base
 * include uncommitted and untracked ones, and the affected packages are their owners plus every
 * package that depends on them (turbo `--filter=...<name>`, which needs no commit).
 */
export function localRepo(cwd, r = repo(cwd)) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const changedFiles = (base) => {
    const tracked = git("diff", "--name-only", "--no-renames", "-z", base).split("\0");
    const untracked = git("ls-files", "--others", "--exclude-standard", "-z").split("\0");
    return [...new Set([...tracked, ...untracked].filter(Boolean))].sort();
  };
  const turboLs = (args) => {
    const bin = path.join(cwd, "node_modules", ".bin", "turbo");
    if (!existsSync(bin)) throw new Error("turbo is not installed (node_modules/.bin/turbo)");
    return parseTurboLs(
      execFileSync(bin, ["ls", ...args, "--output=json"], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
      }),
    );
  };
  return {
    ...r,
    changedFiles,
    affected: (base) => {
      const workspace = r.packages();
      const owners = new Set();
      for (const f of changedFiles(base)) {
        const owner = ownerOf(f, workspace);
        if (owner) owners.add(owner.name);
      }
      if (owners.size === 0) return [];
      return turboLs([...owners].map((n) => `--filter=...${n}`)).map((p) => p.name);
    },
  };
}

/** The sandbox's merge base (POLVO_CHECK_BASE), when it is a full commit id; else null. */
export function sandboxBase(env) {
  const v = env.POLVO_CHECK_BASE;
  return typeof v === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v) ? v : null;
}

/**
 * The ref to compare with: --base, else the sandbox's merge base, else origin/dev (what CI
 * compares with), else dev.
 */
export function defaultBase(base, refExists, env = {}) {
  if (base) return base;
  const sandbox = sandboxBase(env);
  if (sandbox) return sandbox;
  return refExists("origin/dev") || !refExists("dev") ? "origin/dev" : "dev";
}

/**
 * `r` with the sandbox's merge base taken as its own merge base: it already is one, and the copy's
 * history may stop at it (a shallow copy where the walk between the two ends is cut).
 */
export function withKnownMergeBase(r, mergeBase) {
  if (!mergeBase) return r;
  return { ...r, mergeBase: (ref) => (ref === mergeBase ? mergeBase : r.mergeBase(ref)) };
}

/**
 * The environment for the test run, as CI's test jobs set it: { env, note }. With a test database
 * configured, POLVO_REQUIRE_TEST_DB=1 (unless already set). Without one, the database suites skip:
 * `note` says so.
 */
export function testEnv(env) {
  if (env.TEST_DATABASE_URL || env.POLVO_TEST_DATABASE_URL) {
    return { env: { POLVO_REQUIRE_TEST_DB: "1", ...env }, note: null };
  }
  return {
    env,
    note: "no TEST_DATABASE_URL: the database suites skip here (CI runs them against Postgres)",
  };
}

const quote = (a) => (/^[\w@/.:=,+-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`);
export const commandLine = (step) => [step.cmd, ...step.args].map(quote).join(" ");

function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { base: { type: "string" }, "dry-run": { type: "boolean", default: false } },
  });
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const refExists = (ref) =>
    spawnSync("git", ["rev-parse", "--verify", "-q", `${ref}^{commit}`], { cwd: root }).status ===
    0;
  const has = (tool) => spawnSync(tool, ["--version"], { stdio: "ignore" }).status === 0;

  const out = (line = "") => process.stdout.write(`${line}\n`);
  // The default base is CI's: origin/dev, as fresh as it can be had (offline: as it is). In the
  // sandbox it is the merge base polvo gives, and there is nothing to fetch from.
  const known = values.base ? null : sandboxBase(process.env);
  if (!values.base && !known && !values["dry-run"]) {
    spawnSync("git", ["fetch", "--quiet", "origin", "dev"], { cwd: root, stdio: "ignore" });
  }
  const baseRef = defaultBase(values.base, refExists, process.env);
  const local = withKnownMergeBase(localRepo(root), known);
  let files;
  try {
    files = local.changedFiles(local.mergeBase(baseRef));
  } catch {
    files = undefined; // scope says why, and runs everything
  }
  if (files?.length === 0) {
    out(`check:changed: nothing changed since the merge base with ${baseRef}; nothing to check.`);
    return;
  }

  const s = scope({ base: baseRef }, local);
  const { run, skipped } = plan(s, { has, sandbox: process.env.POLVO_SANDBOX === "1" });
  const tests = testEnv(process.env);
  if (tests.note && run.some((step) => step.name === "test")) {
    skipped.push({ name: "database suites", why: tests.note });
  }

  out(`check:changed: ${s.mode}${s.base ? ` (base ${s.base.slice(0, 12)})` : ""}`);
  for (const r of s.reasons) out(`  - ${r}`);
  if (s.mode === "full")
    out("  This is everything: the same as pnpm lint && pnpm typecheck && pnpm test.");
  out();
  for (const k of skipped) out(`skip  ${k.name}: ${k.why}`);
  for (const step of run) out(`run   ${step.name}: ${commandLine(step)}`);
  if (values["dry-run"] || run.length === 0) return;

  const results = [];
  for (const step of run) {
    out(`\n── ${step.name} ──`);
    const env = step.name === "test" ? tests.env : process.env;
    const r = spawnSync(step.cmd, step.args, { cwd: root, stdio: "inherit", env });
    results.push({ step, ok: r.status === 0 });
  }
  out("\ncheck:changed results:");
  for (const { step, ok } of results) out(`${ok ? "ok    " : "FAILED"} ${step.name}`);
  for (const k of skipped) out(`skip   ${k.name}`);
  process.exitCode = results.every((r) => r.ok) ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
