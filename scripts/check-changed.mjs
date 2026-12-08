// pnpm check:changed: the checks CI would run for this branch, before you commit
// (docs/plans/ci-speed.design.md, S5). Same scope rules (ci-scope.mjs) and the same turbo tasks and
// filters as CI's static and test jobs, run here. Says what it skipped and why.
//
//   pnpm check:changed                  compare with the merge base with origin/<default branch>,
//                                       the current version branch (scripts/default-branch.mjs;
//                                       fetched first; the local branch when there is no origin/…)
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
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { repo, scope } from "./ci-scope.mjs";
import { defaultBranch, gitIn } from "./default-branch.mjs";

/** The shell scripts CI runs shellcheck on (ci.yml, job scripts). */
export const SHELLCHECKED = [
  "deploy/workspace/install.sh",
  "deploy/workspace/polvo",
  "deploy/workspace/release-assets.sh",
  "deploy/workspace/backup.sh",
  "deploy/workspace/restore.sh",
  "deploy/checks/polvo-checks",
  "deploy/checks/setup.sh",
  "deploy/vm-lab/vm",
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

  // CI job "static": build and lint the changed packages, typecheck them and their dependents.
  const tasks = [];
  const staticFilters = [];
  if (s.code) {
    tasks.push("build", "lint");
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
  if (s.code) {
    const typecheck = s.typecheck ? s.typecheck.split(" ").filter(Boolean) : [];
    run.push({
      name: "typecheck",
      cmd: "pnpm",
      args: ["turbo", "run", "typecheck", ...typecheck, "--continue", ...one],
    });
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
  // CI job "image".
  if (s.image) {
    skipped.push({
      name: "app image",
      why: "what the image is built from changed: CI builds its prod stage; locally `docker build --target prod -f deploy/workspace/Dockerfile .` (needs Docker)",
    });
  }
  return { run, skipped };
}

/**
 * ci-scope's git and turbo calls, changed for a working tree: files changed since the base
 * include uncommitted and untracked ones.
 */
export function localRepo(cwd, r = repo(cwd)) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const changedFiles = (base) => {
    const tracked = git("diff", "--name-only", "--no-renames", "-z", base).split("\0");
    const untracked = git("ls-files", "--others", "--exclude-standard", "-z").split("\0");
    return [...new Set([...tracked, ...untracked].filter(Boolean))].sort();
  };
  return { ...r, changedFiles };
}

/** The sandbox's merge base (POLVO_CHECK_BASE), when it is a full commit id; else null. */
export function sandboxBase(env) {
  const v = env.POLVO_CHECK_BASE;
  return typeof v === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v) ? v : null;
}

/**
 * `git fetch` of the default branch into origin/<name>, by full ref names: after a release the tag
 * vX.Y.Z and the branch vX.Y.Z coexist, and `git fetch origin vX.Y.Z` would take the tag.
 */
export function fetchDefaultBranchArgs(name) {
  return ["fetch", "--quiet", "origin", `+refs/heads/${name}:refs/remotes/origin/${name}`];
}

/**
 * The ref to compare with: --base, else the sandbox's merge base, else origin/<default branch>
 * (what CI compares a pull request with), else the local branch of that name; both by full ref
 * name, so a tag of the same name never wins. `branch` names the default branch
 * (scripts/default-branch.mjs), asked only when needed; it throws when it cannot tell, and the
 * error says to pass --base.
 */
export function defaultBase(
  base,
  refExists,
  env = {},
  branch = () => defaultBranch({ git: gitIn(process.cwd()), env }),
) {
  if (base) return base;
  const sandbox = sandboxBase(env);
  if (sandbox) return sandbox;
  const name = branch();
  const remote = `refs/remotes/origin/${name}`;
  const local = `refs/heads/${name}`;
  return refExists(remote) || !refExists(local) ? remote : local;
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
 * configured, POLVO_REQUIRE_TEST_DB=1 (unless already set). On SQLite (POLVO_TEST_DB=sqlite) they
 * need nothing. Otherwise the database suites skip: `note` says so.
 */
export function testEnv(env) {
  if (env.POLVO_TEST_DB === "sqlite") return { env, note: null };
  if (env.TEST_DATABASE_URL || env.POLVO_TEST_DATABASE_URL) {
    return { env: { POLVO_REQUIRE_TEST_DB: "1", ...env }, note: null };
  }
  return {
    env,
    note: "no TEST_DATABASE_URL: the database suites skip here (set POLVO_TEST_DB=sqlite to run them on SQLite)",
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
  // The default base is CI's: origin/<the default branch>, as fresh as it can be had (offline: as
  // it is). In the sandbox it is the merge base polvo gives, and there is nothing to fetch from.
  const known = values.base ? null : sandboxBase(process.env);
  let name;
  const branch = () => (name ??= defaultBranch({ git: gitIn(root), env: process.env }));
  let baseRef;
  try {
    if (!values.base && !known && !values["dry-run"]) {
      spawnSync("git", fetchDefaultBranchArgs(branch()), { cwd: root, stdio: "ignore" });
    }
    baseRef = defaultBase(values.base, refExists, process.env, branch);
  } catch (err) {
    process.stderr.write(`check:changed: ${err instanceof Error ? err.message : err}\n`);
    process.exitCode = 2;
    return;
  }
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
