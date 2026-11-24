// What a change needs checked (docs/plans/ci-speed.design.md, D2-D5, D7, D11). CI's first job runs
// it; it decides once, and every other job reads its outputs.
//
//   node scripts/ci-scope.mjs                  base and event from the GitHub Actions environment
//   node scripts/ci-scope.mjs --base dev       compare HEAD with its merge base with dev (local use)
//
// Three modes:
//   - skip:     every changed file is documentation (D5). No code check runs.
//   - affected: the packages the change touches and their dependents (turbo), the test groups
//               holding them, and the side jobs whose paths changed.
//   - full:     everything. For a push to main, a schedule, a manual run, a full-run trigger (D4),
//               any path this file does not know, a base it cannot find, or any error at all.
//
// It fails closed: nothing here can make a run smaller by failing. The decision is pure
// (`decide`), and the git and turbo calls around it are thin and replaceable in tests.
//
// Outputs (to $GITHUB_OUTPUT when set, always as JSON on stdout):
//   mode       skip | affected | full
//   base       the commit compared with, or "" when there is none
//   reasons    why, one line each (also written to the job summary)
//   packages   JSON array of affected package names; [] in full mode (no filter: everything)
//   filter     turbo flags for the package checks: "--filter=a --filter=b", "" in full mode
//   code       true when lint and typecheck run over packages (filter, or everything in full mode)
//   groups     JSON array of test-matrix entries: { name, id, group, packages, filter, shard, db,
//              serial } (`id` is `name` made safe for a cache key: "engine-1", "api"; `db` is
//              "pg", "sqlite" or false: a group with database suites runs once on each backend;
//              `serial` the turbo filters of the entry's packages with a serial test lane,
//              scripts/test-lanes.mjs, "" when none: the first shard runs that lane, after the rest)
//   lint_root  true when the root files' lint runs (`pnpm lint:root`)
//   isolation  true when the isolation suites run
//   scripts    true when the script tests run on Linux
//   macos      true when the script tests run on macOS
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SERIAL } from "./test-lanes.mjs";

/** Files whose change can affect every package, or how checks run: always a full run (D4). */
export const FULL_FILES = [
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "package.json",
  "turbo.json",
  "tsconfig.base.json",
  "vitest.shared.ts",
  "eslint.config.js",
  ".nvmrc",
  ".npmrc",
  ".github/workflows/ci.yml",
  "scripts/ci-scope.mjs",
];
/** Folders whose change is a full run (D4): a ui test reads docs/design/. */
export const FULL_PREFIXES = ["docs/design/"];
/**
 * A full run started only by these needs no macOS leg (unless MACOS_PATHS changed too): the script
 * tests install nothing, so a dependency bump cannot change them. The scheduled full run covers it.
 */
export const FULL_WITHOUT_MACOS = ["pnpm-lock.yaml"];
/** Agent instructions and packs: read by no build, test or lint (D5, extended). */
const DOCS_PREFIXES = ["docs/", ".github/ISSUE_TEMPLATE/", ".claude/", ".ministack/"];

/** The walls' code: the isolation suites run when one of these changed (ci.yml's PR filter). */
export const ISOLATION_PATHS =
  /^(deploy\/workspace\/|deploy\/homelab\/polvo\.nft$|packages\/kernel\/src\/harness\/|packages\/workspaces\/|packages\/engine\/src\/(runs|egress|sandbox|isolation)\/|packages\/engine\/test\/isolation\/|packages\/plugins\/cursor\/test\/isolation\/|apps\/api\/test\/isolation\/|scripts\/test-isolation\.mjs$)/;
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
  { name: "api", packages: ["@polvo/api"], shards: 1, db: true },
  { name: "frontend", packages: ["@polvo/web", "@polvo/ui", "@polvo/www"], shards: 1, db: false },
  { name: "rest", packages: null, shards: 1, db: true },
];

/**
 * Packages whose tests read another package's files without depending on it, so turbo does not
 * list them as its dependents: `{ changed: [whose tests read it] }`. Applied after turbo's
 * affected list, until nothing more is added. Each entry has a matching `inputs` (or `dependsOn`)
 * in turbo.json, so a cached test result cannot outlive a change it read. scripts/cross-reads.mjs
 * fails CI when a test reads a package that is neither a dependency nor listed here.
 */
export const EXTRA_DEPENDENTS = {
  // apps/api/test/contract loads the web client (apps/web/src/api) and drives the API with it.
  "@polvo/web": ["@polvo/api"],
  // apps/web/test: market-mock.test.ts imports packages/bundles/dist, team-rules.test.ts reads
  // packages/bundles/content/team.json.
  "@polvo/bundles": ["@polvo/web"],
  // packages/bundles/test/content.test.ts reads packages/site-kit/AGENT_GUIDE.md.
  "@polvo/site-kit": ["@polvo/bundles"],
};

const PACKAGE_AREAS = ["apps/", "packages/"];
const ZERO_SHA = /^0+$/;

/**
 * What one changed file asks for. `kind`: full (D4), docs (D5), package (apps/, packages/),
 * side (scripts/, deploy/: side jobs only) or unknown (a full run).
 */
export function classify(file) {
  const inPackages = PACKAGE_AREAS.some((p) => file.startsWith(p));
  if (FULL_FILES.includes(file) || FULL_PREFIXES.some((p) => file.startsWith(p))) {
    return { kind: "full" };
  }
  if (inPackages) return { kind: "package" };
  if (isDocs(file)) return { kind: "docs" };
  if (file.startsWith("scripts/") || file.startsWith("deploy/")) return { kind: "side" };
  return { kind: "unknown" };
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

/** The package that owns a file, by the longest matching package path; undefined when none. */
export function ownerOf(file, packages) {
  let best;
  for (const p of packages) {
    if (file.startsWith(`${p.path}/`) && (!best || p.path.length > best.path.length)) best = p;
  }
  return best;
}

/** Test-matrix entries for a set of affected package names (all packages in full mode). */
export function groupsFor(affected, { full = false } = {}) {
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
      .filter((n) => SERIAL[n]?.length > 0)
      .sort()
      .map((n) => `--filter=${n}`)
      .join(" ");
    for (const db of g.db ? ["pg", "sqlite"] : [false]) {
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
    code: true,
    groups: groupsFor([], { full: true }),
    lint_root: true,
    isolation: true,
    scripts: true,
    macos: true,
  };
}

/**
 * The decision, from the changed files alone. `packages` is the workspace ({ name, path }),
 * `affected` turbo's affected package names (changed packages and their dependents); both are
 * only read when a package file changed, and may be functions so they are only asked for then.
 */
export function decide({ base, files, packages, affected }) {
  if (files.length === 0) return fullScope(base, ["no changed files found: everything"]);
  const byKind = { full: [], docs: [], package: [], side: [], unknown: [] };
  for (const f of files) byKind[classify(f).kind].push(f);

  if (byKind.unknown.length > 0) {
    return fullScope(base, [`path outside the known layout: ${list(byKind.unknown)}`]);
  }
  if (byKind.full.length > 0) {
    const s = fullScope(base, [`full-run trigger changed: ${list(byKind.full)}`]);
    if (byKind.full.every((f) => FULL_WITHOUT_MACOS.includes(f))) {
      s.macos = files.some((f) => MACOS_PATHS.test(f));
      if (!s.macos)
        s.reasons.push("macOS: not for a lockfile change alone (the scheduled run has it)");
    }
    return s;
  }
  if (byKind.package.length === 0 && byKind.side.length === 0) {
    return { ...fullScope(base, ["documentation only: no code check"]), ...SKIPPED };
  }

  let names = [];
  if (byKind.package.length > 0) {
    const workspace = typeof packages === "function" ? packages() : packages;
    const owned = new Set();
    const orphans = [];
    for (const f of byKind.package) {
      const owner = ownerOf(f, workspace);
      if (owner) owned.add(owner.name);
      else orphans.push(f);
    }
    if (orphans.length > 0) {
      return fullScope(base, [`file under apps/ or packages/ in no package: ${list(orphans)}`]);
    }
    const fromTurbo = typeof affected === "function" ? affected() : affected;
    // Turbo adds the dependents; the owners are added again in case it ever missed one.
    names = withExtraDependents([...fromTurbo, ...owned]);
  }

  const side = byKind.side;
  const all = [...byKind.package, ...side];
  const reasons = [];
  if (names.length > 0) reasons.push(`affected packages: ${names.join(", ")}`);
  if (side.length > 0) reasons.push(`scripts or deploy changed: ${list(side)}`);
  return {
    mode: "affected",
    base,
    reasons,
    packages: names,
    filter: names.map((n) => `--filter=${n}`).join(" "),
    code: names.length > 0,
    groups: groupsFor(names),
    lint_root: side.some((f) => f.startsWith("scripts/")),
    isolation: all.some((f) => ISOLATION_PATHS.test(f)),
    scripts: side.length > 0,
    macos: side.some((f) => MACOS_PATHS.test(f)),
  };
}

/** The names plus their EXTRA_DEPENDENTS, transitively; sorted, without duplicates. */
export function withExtraDependents(names, extra = EXTRA_DEPENDENTS) {
  const out = new Set(names);
  const queue = [...out];
  while (queue.length > 0) {
    for (const d of extra[queue.shift()] ?? []) {
      if (!out.has(d)) {
        out.add(d);
        queue.push(d);
      }
    }
  }
  return [...out].sort();
}

const SKIPPED = {
  mode: "skip",
  code: false,
  groups: [],
  lint_root: false,
  isolation: false,
  scripts: false,
  macos: false,
};

function list(files) {
  const shown = files.slice(0, 5).join(", ");
  return files.length > 5 ? `${shown} and ${files.length - 5} more` : shown;
}

/**
 * The commit to compare with (D3), or `{ base: null, reason }` for a full run.
 * `git` holds `mergeBase(ref)` and `isAncestor(sha)`; either may throw.
 */
export function resolveBase({ event, ref, baseRef, before, base }, git) {
  try {
    if (base) {
      return { base: git.mergeBase(base), reason: `merge base with ${base}` };
    }
    if (event === "pull_request") {
      if (!baseRef) return { base: null, reason: "pull request without a base branch: everything" };
      return {
        base: git.mergeBase(`origin/${baseRef}`),
        reason: `merge base with origin/${baseRef}`,
      };
    }
    if (event === "push" && ref === "refs/heads/dev") {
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
    affected: (base, head) =>
      turbo(["ls", "--affected", "--output=json"], {
        TURBO_SCM_BASE: base,
        TURBO_SCM_HEAD: head,
      }).map((p) => p.name),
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

/** The whole decision for a checkout; never throws. `r` replaces the git and turbo calls in tests. */
export function scope(input, r) {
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
      affected: () => r.affected(base, head),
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
      before: { type: "string" },
    },
  });
  let before = values.before;
  if (before === undefined && env.GITHUB_EVENT_PATH && existsSync(env.GITHUB_EVENT_PATH)) {
    try {
      before = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")).before;
    } catch {
      before = undefined; // no base: a full run
    }
  }
  return {
    base: values.base,
    event: values.event ?? env.GITHUB_EVENT_NAME,
    ref: values.ref ?? env.GITHUB_REF,
    baseRef: values["base-ref"] ?? env.GITHUB_BASE_REF,
    before,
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
    "code",
    "groups",
    "lint_root",
    "isolation",
    "scripts",
    "macos",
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
    `- Root lint: ${yes(s.lint_root)}; isolation: ${yes(s.isolation)}; scripts: ${yes(s.scripts)}; macOS: ${yes(s.macos)}`,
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
