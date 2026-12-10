// What a change needs checked (docs/plans/ci-speed.design.md, D2-D5, D7, D11). CI's first job runs
// it; it decides once, and every other job reads its outputs.
//
//   node scripts/ci-scope.mjs                  base and event from the GitHub Actions environment
//   node scripts/ci-scope.mjs --base v0.5.0    compare HEAD with its merge base with v0.5.0
//   node scripts/ci-scope.mjs --light-pr       a pull request's light tier (as CI_MERGE_QUEUE=1)
//
// Branches (docs/plans/prerelease-channel.design.md, section 8): feature branches go by pull
// request into the current version branch (`vX.Y.Z`, the repository's default), and a version
// branch goes to main by its release pull request. There is no dev branch.
//
// Only what changed is tested (owner decision, 2026-11-25): a package is changed when a file
// under it changed. Its tests run (on Postgres and SQLite when it has database suites), it is
// built and linted; the packages that depend on it are only typechecked, a cheap guard against a
// broken API. A change outside every package (scripts/, deploy/, root configs, the lockfile,
// vitest.shared.ts, workflows) runs the script tests, the root lint and the side jobs whose paths
// changed, and no package's tests; a root config (ROOT_CONFIG) also typechecks every package.
//
// Three modes:
//   - skip:     every changed file is documentation (D5), or nothing changed. No code check runs.
//   - affected: the changed packages, their test groups, their dependents' typecheck, and the
//               side jobs whose paths changed. Documentation with changelog entries (changes/,
//               CHANGELOG.md) runs the root lint alone, which checks them.
//   - full:     everything. Only when asked for (a manual run with "full"), or when the base
//               cannot be found or anything fails: an error never makes a run smaller.
//
// Merge queue (issue #423): a merge group (event merge_group) compares with the group's base commit
// and runs everything unless only documentation changed, so what lands on the version branch passed
// the whole suite. With CI_MERGE_QUEUE=1 (ci.yml sets it once the queue is live), a pull request
// into the default version branch gets the light tier: its tests on SQLite only unless @polvo/db
// changed, no image build, no audit; the merge queue runs the rest. Without it a pull request is
// checked as before. The nightly schedule runs everything but macOS.
//
// The decision is pure (`decide`), and the git and turbo calls around it are thin and
// replaceable in tests.
//
// Outputs (to $GITHUB_OUTPUT when set, always as JSON on stdout):
//   mode       skip | affected | full
//   base       the commit compared with, or "" when there is none
//   reasons    why, one line each (also written to the job summary)
//   packages   JSON array of changed package names; [] in full mode (no filter: everything)
//   filter     turbo flags for build, lint and test: "--filter=a --filter=b", "" in full mode
//   typecheck  turbo flags for typecheck: the changed packages and their dependents,
//              "--filter=...a --filter=...b"; every package by name when a root config changed
//              (ROOT_CONFIG), even with no package changed; "" in full mode (everything)
//   code       true when build, lint and typecheck run over packages (or everything in full mode)
//   groups     JSON array of test-matrix entries: { name, id, group, packages, filter, shard, db,
//              serial } (`id` is `name` made safe for a cache key: "engine-1", "api"; `db` is
//              "pg", "sqlite" or false: a group with database suites runs once on each backend;
//              `serial` the turbo filters of the entry's packages with a serial test lane,
//              scripts/test-lanes.mjs, "" when none: the first shard runs that lane, after the rest;
//              a lane of test/isolation/ alone is left out, as those skip outside the container)
//   lint_root  true when the root files' lint runs (`pnpm lint:root`)
//   isolation  true when the isolation suites run
//   scripts    true when the script tests run on Linux
//   macos      true when the script tests run on macOS (only on the way to main: macosAllowed)
//   image      true when the app image's `prod` stage is built
//   audit      true when the production dependencies' audit runs (never on pull requests)
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SERIAL, hasNonIsolationSerial } from "./test-lanes.mjs";

/**
 * Paths outside every package that a package's own tests read (its turbo `inputs`): a change there
 * counts as a change of that package, and one that is not documentation still runs what any change
 * outside the packages runs (scripts/polvo-nft-render.test.mjs reads the entrypoint too). A ui test
 * reads docs/design/; the engine's redact/settings test reads polvo's settings in deploy/workspace.
 */
export const CROSS_PATHS = {
  "docs/design/": "@polvo/ui",
  "deploy/workspace/entrypoint.sh": "@polvo/engine",
  "deploy/workspace/Dockerfile": "@polvo/engine",
  "deploy/workspace/compose.yaml": "@polvo/engine",
  "deploy/workspace/compose.sandcrab.yaml": "@polvo/engine",
  "deploy/workspace/compose.dev.yaml": "@polvo/engine",
  "deploy/workspace/env.example": "@polvo/engine",
};
/** Agent instructions and packs: read by no build, test or lint (D5, extended). */
const DOCS_PREFIXES = ["docs/", ".github/ISSUE_TEMPLATE/", ".claude/", ".ministack/"];

/**
 * The walls' code: the isolation suites run when one of these changed (ci.yml's PR filter). A
 * folder ends in "/" and covers everything under it; anything else is one file and covers itself.
 * Each entry must match a file (scripts/path-keys.mjs, in `pnpm lint:root`).
 */
export const ISOLATION_PATHS = [
  "deploy/workspace/",
  // What the image's `base` stage takes from deploy/agent (the browser pin, shims, credential
  // helper, hook): this job is the one that builds `base`, and its suites run the browser.
  "deploy/agent/browser.pin",
  "deploy/agent/bin/",
  "deploy/agent/libexec/",
  "deploy/agent/hooks/",
  "packages/kernel/src/harness/",
  "packages/workspaces/",
  "packages/engine/src/runs/",
  "packages/engine/src/egress/",
  "packages/engine/src/sandbox/",
  "packages/engine/src/isolation/",
  // They start processes as other users: a check, a sign-in, an install, recovery's group kill.
  "packages/engine/src/checks/",
  "packages/engine/src/harness-login/",
  "packages/engine/src/harness-install/",
  "packages/engine/src/recovery/",
  "packages/acp/src/local.ts",
  "packages/engine/test/isolation/",
  "packages/plugins/cursor/test/isolation/",
  "apps/api/test/isolation/",
  // What apps/api/test/isolation runs for real: purging a space's files, and `polvo verify`.
  "apps/api/src/purge.ts",
  "apps/api/src/ops/",
  // The launcher the API binds and proves, and the sweep of the sign-in uid it wires.
  "apps/api/src/compose.ts",
  "apps/api/src/compose/harness.ts",
  // The Sandcrab launcher: a wall of its own (POLVO_ISOLATION=sandcrab), and where the API wires it.
  "packages/launcher-sandcrab/",
  "apps/api/src/sandcrab.ts",
  // Run by the pool-uid suite (packages/engine/test/isolation/privilege-drop.test.ts).
  "packages/kernel/src/testing/conformance/launcher.ts",
  "scripts/test-isolation.mjs",
];
/** ISOLATION_PATHS as one regex. */
export const ISOLATION = pathsRegex(ISOLATION_PATHS);
/**
 * What the app image's `prod` stage is built from (deploy/workspace/Dockerfile): the image build
 * runs when one of these changed. Not every source file the build stage compiles: the static job
 * builds those the same way. These are what only an image build exercises: the Dockerfile, its
 * context allowlist, the install's root files, and the page kit its smoke step deploys and builds
 * (@polvo/site-kit, and its workspace dependencies @polvo/ui, @polvo/character and @polvo/base:
 * `pnpm deploy --prod` lays them out by their `files` with production dependencies only, and the
 * smoke step builds a page from that production output, which no other job does). Plus this
 * workflow. Same form as ISOLATION_PATHS.
 */
export const IMAGE_PATHS = [
  "deploy/workspace/",
  ".dockerignore",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "packages/site-kit/",
  "packages/ui/",
  "packages/character/",
  "packages/base/",
  ".github/workflows/ci.yml",
];
/** IMAGE_PATHS as one regex. */
export const IMAGE = pathsRegex(IMAGE_PATHS);
/**
 * Package files a script test reads: a change to one runs the script tests too, as a change outside
 * the packages does. scripts/app-icons.test.mjs holds the committed icons to what the character
 * engine draws, in the colours of the theme's tokens. Same form as ISOLATION_PATHS.
 */
export const SCRIPT_TEST_PATHS = ["packages/character/src/", "packages/ui/src/theme/tokens.css"];
/** SCRIPT_TEST_PATHS as one regex. */
export const SCRIPT_TESTS = pathsRegex(SCRIPT_TEST_PATHS);
/** What install.sh and its test cover: the script tests run on macOS too (D11). */
export const MACOS_PATHS =
  /^(deploy\/workspace\/(install\.sh|polvo|release-assets\.sh)|scripts\/workspace-install\.test\.mjs)$/;

/**
 * Test groups (D7), in matrix order. `packages: null` is every package no other group names.
 * A group starts only when one of its packages is affected; `shards` splits it with vitest --shard.
 * `db`: the group has database suites, so each shard runs twice, on Postgres and on SQLite
 * (`POLVO_TEST_DB`, vitest.shared.ts); the SQLite leg needs no Postgres container.
 */
export const GROUPS = [
  { name: "engine", packages: ["@polvo/engine"], shards: 2, db: true },
  { name: "api", packages: ["@polvo/api"], shards: 2, db: true },
  {
    name: "frontend",
    packages: ["@polvo/web", "@polvo/ui", "@polvo/character", "@polvo/www"],
    shards: 2,
    db: false,
  },
  { name: "rest", packages: null, shards: 1, db: true },
];

/**
 * Root configs every package's build or typecheck reads: a change runs every package's typecheck
 * (cheap), still no package's tests.
 */
export const ROOT_CONFIG =
  /^(package\.json|pnpm-(lock|workspace)\.yaml|turbo\.json|tsconfig[\w.-]*\.json|eslint\.config\.[cm]?js|vitest\.shared\.ts)$/;

const PACKAGE_AREAS = ["apps/", "packages/"];
const ZERO_SHA = /^0+$/;
/** A version branch's name, `vX.Y.Z` without leading zeros (VERSION_BRANCH_RE in the design). */
const VERSION_BRANCH_RE = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

/** Whether a branch name (not a ref) is a version branch: v0.5.0, never v0.5 or v0.5.0-rc.1. */
export function isVersionBranch(name) {
  return typeof name === "string" && VERSION_BRANCH_RE.test(name);
}

/** Whether a push ref is one CI compares with the commit before it: main or a version branch. */
function isCheckedBranchRef(ref) {
  if (typeof ref !== "string" || !ref.startsWith("refs/heads/")) return false;
  const name = ref.slice("refs/heads/".length);
  return name === "main" || isVersionBranch(name);
}

/** A list of folders ("x/": everything under it) and files (only itself) as one anchored regex. */
export function pathsRegex(paths) {
  const esc = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^(${paths.map((p) => (p.endsWith("/") ? esc(p) : `${esc(p)}$`)).join("|")})`);
}

/**
 * What one changed file asks for. `kind`: package (apps/, packages/), cross (a CROSS_PATHS file:
 * `pkg` is the package it counts for), docs (D5), or side (everything else: scripts, deploy,
 * root configs; the script tests, root lint and side jobs only).
 */
export function classify(file) {
  if (PACKAGE_AREAS.some((p) => file.startsWith(p))) return { kind: "package" };
  const cross = Object.keys(CROSS_PATHS).find((p) => file.startsWith(p));
  if (cross) return { kind: "cross", pkg: CROSS_PATHS[cross] };
  if (isDocs(file)) return { kind: "docs" };
  return { kind: "side" };
}

/** Documentation that no check reads (D5). Markdown under apps/ and packages/ ships: not docs. */
function isDocs(file) {
  return (
    /\.mdx?$/i.test(file) ||
    DOCS_PREFIXES.some((p) => file.startsWith(p)) ||
    file === "LICENSE" ||
    file === ".github/PULL_REQUEST_TEMPLATE.md"
  );
}

/** The changelog's entries and the changelog (scripts/changelog.mjs checks both). */
function isChangelog(file) {
  return file.startsWith("changes/") || file === "CHANGELOG.md";
}

/** The package that owns a file, by the longest matching package path; undefined when none. */
export function ownerOf(file, packages) {
  let best;
  for (const p of packages) {
    if (file.startsWith(`${p.path}/`) && (!best || p.path.length > best.path.length)) best = p;
  }
  return best;
}

/**
 * Test-matrix entries for a set of affected package names (all packages in full mode). A group
 * with database suites runs on each of `dbBackends`.
 */
export function groupsFor(affected, { full = false, dbBackends = ["pg", "sqlite"] } = {}) {
  const named = GROUPS.flatMap((g) => g.packages ?? []);
  const entries = [];
  for (const g of GROUPS) {
    const members = g.packages
      ? g.packages.filter((n) => full || affected.includes(n))
      : full
        ? null
        : affected.filter((n) => !named.includes(n)).sort();
    if (members !== null && members.length === 0) continue;
    // Full mode, rest group: everything the other groups do not name, without needing the list.
    const filter = members
      ? members.map((n) => `--filter=${n}`).join(" ")
      : named.map((n) => `--filter=!${n}`).join(" ");
    const serial = (members ?? Object.keys(SERIAL).filter((n) => !named.includes(n)))
      // Not a lane of test/isolation/ alone: those skip outside the workspace container.
      .filter((n) => hasNonIsolationSerial(n))
      .sort()
      .map((n) => `--filter=${n}`)
      .join(" ");
    for (const db of g.db ? dbBackends : [false]) {
      for (let i = 1; i <= g.shards; i++) {
        const shard = g.shards > 1 ? `${i}/${g.shards}` : "";
        const name = shard ? `${g.name} ${shard}` : g.name;
        const id = shard ? `${g.name}-${i}` : g.name;
        entries.push({
          name: db === "sqlite" ? `${name} sqlite` : name,
          id: db === "sqlite" ? `${id}-sqlite` : id,
          group: g.name,
          packages: members ?? [],
          filter,
          shard,
          db,
          serial: i === 1 ? serial : "",
        });
      }
    }
  }
  return entries;
}

/** The decision for a full run. */
export function fullScope(base, reasons) {
  return {
    mode: "full",
    base: base ?? "",
    reasons,
    packages: [],
    filter: "",
    typecheck: "",
    code: true,
    groups: groupsFor([], { full: true }),
    lint_root: true,
    isolation: true,
    scripts: true,
    macos: true,
    image: true,
  };
}

/**
 * The decision, from the changed files alone. `packages` is the workspace ({ name, path }), only
 * read when a package file changed (it may be a function, asked for then).
 */
export function decide({ base, files, packages }) {
  if (files.length === 0) return { ...fullScope(base, ["no changed files"]), ...SKIPPED };
  const byKind = { docs: [], package: [], cross: [], side: [] };
  for (const f of files) byKind[classify(f).kind].push(f);
  if (byKind.package.length + byKind.cross.length + byKind.side.length === 0) {
    // Changelog entries are Markdown that a check reads (`changelog.mjs check`, in the root lint).
    const entries = byKind.docs.filter(isChangelog);
    if (entries.length > 0) {
      return {
        ...fullScope(base, []),
        ...SKIPPED,
        mode: "affected",
        reasons: [`changelog entries (the root lint checks them): ${list(entries)}`],
        lint_root: true,
      };
    }
    return { ...fullScope(base, ["documentation only: no code check"]), ...SKIPPED };
  }

  const owned = new Set(byKind.cross.map((f) => classify(f).pkg));
  const side = [...byKind.side, ...byKind.cross.filter((f) => !isDocs(f))];
  const config = side.filter((f) => ROOT_CONFIG.test(f));
  let workspace;
  const ws = () => (workspace ??= typeof packages === "function" ? packages() : packages);
  if (byKind.package.length > 0) {
    ws();
    for (const f of byKind.package) {
      const owner = ownerOf(f, workspace);
      // A file under apps/ or packages/ in no package (a folder without package.json yet): no
      // package to test, so it counts as a root change.
      if (owner) owned.add(owner.name);
      else side.push(f);
    }
  }
  const names = [...owned].sort();

  const all = [...byKind.package, ...byKind.cross, ...side];
  const reasons = [];
  if (names.length > 0)
    reasons.push(`changed packages (tested; dependents typechecked): ${names.join(", ")}`);
  if (side.length > 0) reasons.push(`outside the packages (script tests): ${list(side)}`);
  const scriptReads = all.filter((f) => SCRIPT_TESTS.test(f));
  if (scriptReads.length > 0) reasons.push(`read by the script tests: ${list(scriptReads)}`);
  if (config.length > 0) reasons.push(`root config (every package typechecked): ${list(config)}`);
  const typecheck =
    config.length > 0
      ? ws()
          .map((p) => p.name)
          .sort()
          .map((n) => `--filter=${n}`)
      : names.map((n) => `--filter=...${n}`);
  return {
    mode: "affected",
    base,
    reasons,
    packages: names,
    filter: names.map((n) => `--filter=${n}`).join(" "),
    typecheck: typecheck.join(" "),
    code: names.length > 0,
    groups: groupsFor(names),
    // The root lint holds the database boundary check: cheap, so always.
    lint_root: true,
    isolation: all.some((f) => ISOLATION.test(f)),
    scripts: side.length > 0 || scriptReads.length > 0,
    macos: side.some((f) => MACOS_PATHS.test(f)),
    image: all.some((f) => IMAGE.test(f)),
  };
}

const SKIPPED = {
  mode: "skip",
  code: false,
  groups: [],
  lint_root: false,
  isolation: false,
  scripts: false,
  macos: false,
  image: false,
};

function list(files) {
  const shown = files.slice(0, 5).join(", ");
  return files.length > 5 ? `${shown} and ${files.length - 5} more` : shown;
}

/**
 * The commit to compare with (D3), or `{ base: null, reason }` for a full run.
 * `git` holds `mergeBase(ref)` and `isAncestor(sha)`; either may throw.
 */
export function resolveBase({ event, ref, baseRef, before, base, mergeGroupBase }, git) {
  try {
    if (base) {
      return { base: git.mergeBase(base), reason: `merge base with ${base}` };
    }
    if (event === "merge_group") {
      if (!mergeGroupBase || ZERO_SHA.test(mergeGroupBase)) {
        return { base: null, reason: "merge group without a base commit: everything" };
      }
      if (!git.isAncestor(mergeGroupBase)) {
        return {
          base: null,
          reason: `merge group whose base ${mergeGroupBase} is not an ancestor: everything`,
        };
      }
      return { base: mergeGroupBase, reason: `merge group: base ${mergeGroupBase}` };
    }
    if (event === "pull_request") {
      if (!baseRef) return { base: null, reason: "pull request without a base branch: everything" };
      return {
        base: git.mergeBase(`origin/${baseRef}`),
        reason: `merge base with origin/${baseRef}`,
      };
    }
    if (event === "push" && isCheckedBranchRef(ref)) {
      if (!before || ZERO_SHA.test(before)) {
        return { base: null, reason: "push without a previous commit (new branch): everything" };
      }
      if (!git.isAncestor(before)) {
        return {
          base: null,
          reason: `push whose previous commit ${before} is not an ancestor (force push): everything`,
        };
      }
      return { base: before, reason: `push: the commit before it, ${before}` };
    }
    return {
      base: null,
      reason: `${event || "unknown event"} ${ref || ""}`.trim() + ": everything",
    };
  } catch (err) {
    return { base: null, reason: `base not found (${firstLine(err)}): everything` };
  }
}

function firstLine(err) {
  return String(err instanceof Error ? err.message : err).split("\n")[0];
}

/** The git and turbo calls, in one checkout. */
export function repo(cwd) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const turbo = (args, env = {}) => {
    const bin = path.join(cwd, "node_modules", ".bin", "turbo");
    if (!existsSync(bin)) throw new Error("turbo is not installed (node_modules/.bin/turbo)");
    const out = execFileSync(bin, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1", ...env },
    });
    return parseTurboLs(out);
  };
  return {
    head: () => git("rev-parse", "HEAD").trim(),
    mergeBase: (ref) => git("merge-base", ref, "HEAD").trim(),
    isAncestor: (sha) => {
      try {
        git("merge-base", "--is-ancestor", sha, "HEAD");
        return true;
      } catch {
        return false;
      }
    },
    changedFiles: (base, head) =>
      git("diff", "--name-only", "--no-renames", "-z", base, head).split("\0").filter(Boolean),
    packages: () => turbo(["ls", "--output=json"]),
  };
}

/** `turbo ls --output=json`: { packages: { items: [{ name, path }] } }. Anything else throws. */
export function parseTurboLs(out) {
  const items = JSON.parse(out)?.packages?.items;
  if (
    !Array.isArray(items) ||
    items.some((p) => typeof p?.name !== "string" || typeof p?.path !== "string")
  ) {
    throw new Error("turbo ls printed an unexpected shape");
  }
  return items.map((p) => ({
    name: p.name,
    path: p.path.replaceAll("\\", "/").replace(/\/$/, ""),
  }));
}

/**
 * The macOS script tests are billed per minute on Blacksmith (GitHub often had no macOS runner free), so they run only on the way to
 * main: pushes to a version branch and to main, pull requests into main, and manual runs. The
 * release pull request into main is the last check before main moves: it runs everything (scope
 * mode full, isReleasePr), macOS included. (ci.yml runs on a push to main only; a push to a
 * version branch is allowed here should that change, but no such run gates the release.) Pull requests into a version branch (or any other base) keep the Linux script
 * tests alone. A merge group is on the way to main (it runs them when the installer changed); the
 * nightly schedule only keeps the caches warm and is not.
 */
export function macosAllowed({ event, ref, baseRef }) {
  if (event === "pull_request") return baseRef === "main";
  if (event === "push") return isCheckedBranchRef(ref);
  if (event === "schedule") return false;
  return true;
}

/**
 * Whether a pull request goes through the merge queue: one into the repository's default branch
 * when that is a version branch (the queue's ruleset targets the default branch). Pull requests
 * into main or into a patch branch that is not the default have no queue: their own checks are
 * the last before they land, so they keep the full pull request checks.
 */
export function isQueuedPr({ event, baseRef, defaultBranch }) {
  return event === "pull_request" && baseRef === defaultBranch && isVersionBranch(baseRef);
}

/**
 * The release pull request: this repository's own default branch (the current version branch)
 * into main. Nothing else checked its head as a whole: ci.yml does not run on a push to a version
 * branch, and a merge group checks only what it changed. So its scope is mode full (the "Check
 * everything" run), and `ci ok` on main means the whole branch passed at that commit. All of it
 * must be known and match: a fork's branch of the same name, another version branch (a patch
 * branch while the default is the next version) or any other head into main is checked as an
 * ordinary pull request (affected). ci.yml's `if:` lets every pull request into main through;
 * this is the only place the rule lives.
 */
export function isReleasePr({ baseRef, headRef, headRepo, repository, defaultBranch }) {
  return (
    baseRef === "main" &&
    Boolean(headRef && defaultBranch && headRepo && repository) &&
    headRef === defaultBranch &&
    headRepo === repository
  );
}

/**
 * Whether a pull request gets the ordinary pull request checks: one into a version branch or main
 * (but the release pull request, isReleasePr, which `scope` checks in full instead), or polvo's
 * stacked fix PR (head `polvo/fix-*`, base the PR it fixes).
 * ci.yml's `if:` can only test that the base starts with "v" (expressions have no regex); this is
 * the exact rule.
 */
export function prChecked(input) {
  const { baseRef, headRef } = input;
  if (baseRef === "main") return !isReleasePr(input);
  if (isVersionBranch(baseRef)) return true;
  return typeof headRef === "string" && headRef.startsWith("polvo/fix-");
}

/**
 * The decision for an event: `scopeFor`, widened for a merge group, narrowed for a light pull
 * request, with the macOS job held to `macosAllowed` (the reason said once) and the audit added.
 */
export function scope(input, r) {
  let s;
  if (input.event === "pull_request" && isReleasePr(input)) {
    // Nothing else checked this exact head: a version branch's push does not run ci.yml, and a
    // merge group checks only what it changed. So `ci ok` on main means the whole branch passed.
    s = fullScope(null, [
      `the release pull request ${input.headRef} into main: the whole branch at its head`,
    ]);
  } else if (input.event === "pull_request" && !prChecked(input)) {
    const why =
      `pull request into ${input.baseRef || "no base"}, not a version branch or main ` +
      "(nor a polvo fix PR): not checked";
    s = { ...fullScope(null, [why]), ...SKIPPED };
  } else if (input.event === "merge_group") {
    s = mergeGroupScope(input, r);
  } else {
    s = scopeFor(input, r);
    if (input.lightPr === true && isQueuedPr(input)) s = lightPrScope(s);
  }
  if (s.macos && !macosAllowed(input)) {
    const why =
      input.event === "schedule"
        ? "macOS script tests: not on the nightly schedule"
        : "macOS script tests: only on the way to main";
    s = { ...s, macos: false, reasons: [...s.reasons, why] };
  }
  // Report only (ci.yml), and not on pull requests: the merge queue, pushes and the nightly run.
  return { ...s, audit: s.mode !== "skip" && input.event !== "pull_request" };
}

/**
 * A merge group: documentation only (or nothing) skips; anything else runs the whole suite on both
 * database backends, macOS only when the installer's files changed. Any failure is a full run.
 */
function mergeGroupScope(input, r) {
  const s = scopeFor(input, r);
  if (s.mode !== "affected") return s;
  const full = fullScope(s.base, [...s.reasons, "merge group: the whole suite before it lands"]);
  if (s.macos) return full;
  return {
    ...full,
    macos: false,
    reasons: [...full.reasons, "macOS script tests: the installer did not change"],
  };
}

/**
 * A pull request's light tier (the merge queue runs the rest): its tests on SQLite only unless
 * @polvo/db changed, no image build. A skip stays a skip, and a full run (a failure) stays full.
 */
function lightPrScope(s) {
  if (s.mode !== "affected") return s;
  const db = s.packages.includes("@polvo/db");
  const groups = groupsFor(s.packages, { dbBackends: db ? ["pg", "sqlite"] : ["sqlite"] });
  const reasons = [...s.reasons];
  if (!db && s.groups.some((g) => g.db))
    reasons.push("database tests: sqlite only on PR (postgres runs in the merge queue)");
  if (s.image) reasons.push("app image: deferred to the merge queue");
  return { ...s, reasons, groups, image: false, macos: false };
}

/** The whole decision for a checkout; never throws. `r` replaces the git and turbo calls in tests. */
function scopeFor(input, r) {
  let base = null;
  try {
    const found = resolveBase(input, r);
    if (!found.base) return fullScope(null, [found.reason]);
    base = found.base;
    const head = r.head();
    const decision = decide({
      base,
      files: r.changedFiles(base, head),
      packages: () => r.packages(),
    });
    return { ...decision, reasons: [found.reason, ...decision.reasons] };
  } catch (err) {
    return fullScope(base, [`scope failed (${firstLine(err)}): everything`]);
  }
}

/** The event as GitHub Actions describes it, overridden by flags. */
export function inputFrom(argv, env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      base: { type: "string" },
      event: { type: "string" },
      ref: { type: "string" },
      "base-ref": { type: "string" },
      "head-ref": { type: "string" },
      "head-repo": { type: "string" },
      repository: { type: "string" },
      "default-branch": { type: "string" },
      before: { type: "string" },
      "merge-group-base": { type: "string" },
      "light-pr": { type: "boolean" },
    },
  });
  let event;
  const fromEvent = () => {
    if (event === undefined && env.GITHUB_EVENT_PATH && existsSync(env.GITHUB_EVENT_PATH)) {
      try {
        event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) ?? {};
      } catch {
        event = {}; // no base: a full run
      }
    }
    return event ?? {};
  };
  const before = values.before ?? fromEvent().before;
  // Empty counts as unset: ci.yml sets MERGE_GROUP_BASE from an expression empty off merge_group.
  const mergeGroupBase =
    values["merge-group-base"] || env.MERGE_GROUP_BASE || fromEvent().merge_group?.base_sha;
  return {
    base: values.base,
    event: values.event ?? env.GITHUB_EVENT_NAME,
    ref: values.ref ?? env.GITHUB_REF,
    baseRef: values["base-ref"] ?? env.GITHUB_BASE_REF,
    headRef: values["head-ref"] ?? env.GITHUB_HEAD_REF,
    // Set by ci.yml's scope step: the PR head's repository and the repository's default branch.
    headRepo: values["head-repo"] ?? env.HEAD_REPO,
    repository: values.repository ?? env.GITHUB_REPOSITORY,
    defaultBranch: values["default-branch"] ?? env.DEFAULT_BRANCH,
    before,
    mergeGroupBase: mergeGroupBase || undefined,
    // Exactly "1": anything else keeps a pull request's full checks.
    lightPr: values["light-pr"] === true || env.CI_MERGE_QUEUE === "1",
  };
}

/** `key=value` lines for $GITHUB_OUTPUT; arrays as one-line JSON. */
export function outputLines(s) {
  const value = (v) => (Array.isArray(v) ? JSON.stringify(v) : String(v));
  const keys = [
    "mode",
    "base",
    "packages",
    "filter",
    "typecheck",
    "code",
    "groups",
    "lint_root",
    "isolation",
    "scripts",
    "macos",
    "image",
    "audit",
  ];
  return (
    keys.map((k) => `${k}=${value(s[k])}\n`).join("") + `reasons=${JSON.stringify(s.reasons)}\n`
  );
}

/** The job summary in Markdown. */
export function summary(s) {
  const yes = (b) => (b ? "yes" : "no");
  return [
    "### Scope",
    `- Mode: **${s.mode}**${s.base ? ` (base ${s.base})` : ""}`,
    ...s.reasons.map((r) => `- ${r}`),
    `- Test groups: ${s.groups.map((g) => g.name).join(", ") || "none"}`,
    `- Root lint: ${yes(s.lint_root)}; isolation: ${yes(s.isolation)}; scripts: ${yes(s.scripts)}; macOS: ${yes(s.macos)}; image: ${yes(s.image)}; audit: ${yes(s.audit)}`,
    "",
  ].join("\n");
}

function main() {
  let s;
  try {
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
    s = scope(inputFrom(process.argv.slice(2), process.env), repo(root));
  } catch (err) {
    s = fullScope(null, [`scope failed (${firstLine(err)}): everything`]);
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputLines(s));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(s));
  process.stdout.write(`${JSON.stringify(s, null, 2)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
