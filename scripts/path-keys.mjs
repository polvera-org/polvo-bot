// node scripts/path-keys.mjs: fails when a path the tooling is keyed to matches no file
// (docs/plans/project-structure/03-api-modules-and-ground-rules.spec.md, "The guard"). Flat ESLint
// config, the scope scripts and turbo's inputs hold paths as strings; a move that forgets one fails
// silently: a lint rule stops applying, a suite stops running, a cached result outlives a change.
//
// It reads each list where it lives, so there is no second copy:
//   - SERIAL (test-lanes.mjs) and SUITES (test-isolation.mjs): each path holds a test file. A
//     serial path that holds none would leave the serial lane passing with no files
//     (--passWithNoTests) and the test it meant running in the parallel lane.
//   - NOT_TESTS (cross-reads.mjs), CROSS_PATHS, ISOLATION_PATHS, IMAGE_PATHS and
//     SCRIPT_TEST_PATHS (ci-scope.mjs):
//     each path exists.
//   - eslint.config.js: every `files` and `ignores` glob of every block, except those that start
//     with `**`, matches a file; braces are expanded here and each alternative is checked alone.
//     A group in a name with a wildcard (`*.{ts,tsx}`) names kinds of file, not paths: it passes
//     when one alternative matches. A group in a plain name (`{kernel,db}`, `{markup,tar}.ts`)
//     names paths, and each must match.
//   - turbo.json: every `$TURBO_ROOT$/…` input matches a file.
//   - PINNED: source files that deploy files name, each with who reads it.
//
// "A file" is one git knows of and that is on disk: `git ls-files`, plus files not yet added and
// not ignored, less files deleted but not yet committed. A path ending in "/" is a folder: it
// matches when a file is under it.
//
// One line per dead path and exit 1; silent but for one summary line when all match. It runs at
// the end of `pnpm lint:root`, which every step check runs.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CROSS_PATHS, IMAGE_PATHS, ISOLATION_PATHS, SCRIPT_TEST_PATHS } from "./ci-scope.mjs";
import { NOT_TESTS, workspace } from "./cross-reads.mjs";
import { SERIAL } from "./test-lanes.mjs";
import { SUITES } from "./test-isolation.mjs";

/** Source files that deploy files and scripts name by path; `text`: a line they read from it. */
export const PINNED = [
  {
    path: "apps/api/src/main.ts",
    reader: "the API's entry: dist/main.js in entrypoint.sh, Dockerfile, package.json `start`",
  },
  {
    path: "apps/api/src/ops/cli.ts",
    reader: "the `polvo` CLI: dist/ops/cli.js in apps/api/bin/polvo.mjs and the Dockerfile",
  },
  {
    path: "apps/api/src/ops/env-file.ts",
    reader: "dist/ops/env-file.js in apps/api/bin/polvo.mjs",
  },
  {
    path: "apps/api/src/compose.ts",
    reader: "the release version: install.sh, deploy/workspace/polvo, release-assets.sh, image.yml",
    text: /^const API_VERSION = "[^"]*";/m,
  },
];

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const TURBO_ROOT = "$TURBO_ROOT$/";

/**
 * A glob with `{a,b}` groups as the list of its alternatives, nested groups included; a group
 * without a closing brace stays as written.
 */
export function expandBraces(glob) {
  const open = glob.indexOf("{");
  if (open === -1) return [glob];
  const parts = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < glob.length; i++) {
    const c = glob[i];
    if (c === "{") depth++;
    else if (c === "," && depth === 1) {
      parts.push(glob.slice(start, i));
      start = i + 1;
    } else if (c === "}" && --depth === 0) {
      parts.push(glob.slice(start, i));
      const head = glob.slice(0, open);
      const tail = glob.slice(i + 1);
      return parts.flatMap((p) => expandBraces(`${head}${p}${tail}`));
    }
  }
  return [glob];
}

/**
 * The paths a glob names, each to match a file: its brace groups expanded, except in a name that
 * holds a wildcard, where the alternatives are kinds of file and stay together.
 */
export function pathAlternatives(glob) {
  const names = [""];
  let depth = 0;
  for (const c of glob) {
    if (c === "{") depth++;
    else if (c === "}") depth--;
    if (c === "/" && depth === 0) names.push("");
    else names[names.length - 1] += c;
  }
  let out = [];
  for (const n of names) {
    const alts = /[*?]/.test(n) ? [n] : expandBraces(n);
    out = out.length === 0 ? alts : out.flatMap((a) => alts.map((x) => `${a}/${x}`));
  }
  return out;
}

/**
 * One glob without braces as an anchored regex: `**` spans folders (none too), `*` and `?` stay
 * inside one name. Anything else is literal, character classes included.
 */
export function globRegex(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        re += "(?:[^/]*/)*";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/** Whether a path ("x/" a folder, else one file) matches one of `files`; `test`: a test file. */
function pathMatches(p, files, test) {
  const hit = p.endsWith("/") ? (f) => f.startsWith(p) : (f) => f === p;
  return files.some((f) => hit(f) && (!test || TEST_FILE.test(f)));
}

/**
 * The paths the tooling is keyed to, as { source, key, kind, …}. kind: "path" (exists), "tests"
 * (holds a test file), "glob" (matches a file), "text" (`path` exists and holds `text`), "dead"
 * (wrong before any file is looked at: `why`).
 */
export function collect(lists) {
  const keys = [];
  const dirOf = new Map(lists.packages.map((p) => [p.name, p.dir]));
  for (const [name, paths] of Object.entries(lists.serial)) {
    const dir = dirOf.get(name);
    for (const p of paths) {
      const source = `SERIAL (scripts/test-lanes.mjs) ${name}`;
      if (dir === undefined) keys.push({ source, key: p, kind: "dead", why: "no such package" });
      else keys.push({ source, key: `${dir}/${p}`, kind: "tests" });
    }
  }
  for (const s of lists.suites) {
    const source = "SUITES (scripts/test-isolation.mjs)";
    keys.push({ source, key: `${s.dir}/`, kind: "path" });
    // Vitest's file filters among its arguments: the ones that name a path.
    for (const a of s.args.filter((x) => x.includes("/")))
      keys.push({ source, key: `${s.dir}/${a}`, kind: "tests" });
  }
  for (const p of lists.notTests)
    keys.push({ source: "NOT_TESTS (scripts/cross-reads.mjs)", key: p, kind: "path" });
  for (const p of lists.crossPaths)
    keys.push({ source: "CROSS_PATHS (scripts/ci-scope.mjs)", key: p, kind: "path" });
  for (const p of lists.isolation)
    keys.push({ source: "ISOLATION_PATHS (scripts/ci-scope.mjs)", key: p, kind: "path" });
  for (const p of lists.image)
    keys.push({ source: "IMAGE_PATHS (scripts/ci-scope.mjs)", key: p, kind: "path" });
  for (const p of lists.scriptTests ?? [])
    keys.push({ source: "SCRIPT_TEST_PATHS (scripts/ci-scope.mjs)", key: p, kind: "path" });
  for (const block of lists.eslint) {
    for (const field of ["files", "ignores"]) {
      for (const g of [block[field] ?? []].flat(Infinity)) {
        if (typeof g !== "string") continue;
        const glob = g.startsWith("!") ? g.slice(1) : g;
        if (!glob.startsWith("**"))
          keys.push({ source: `eslint.config.js ${field}`, key: glob, kind: "glob" });
      }
    }
  }
  for (const input of lists.turbo)
    keys.push({ source: "turbo.json inputs", key: input, kind: "glob" });
  for (const p of lists.pinned) {
    const kind = p.text ? "text" : "path";
    keys.push({ source: `PINNED (${p.reader})`, key: p.path, kind, text: p.text });
  }
  // A block that `extends` another repeats its globs: one key each.
  const byId = new Map(keys.map((k) => [`${k.source}\0${k.key}`, k]));
  return [...byId.values()];
}

/**
 * The keys that match nothing, as { source, key, why }. `files`: the repository's files, relative,
 * with "/"; `read(file)`: its content (for "text" keys).
 */
export function dead(keys, files, read) {
  const out = [];
  for (const k of keys) {
    const fail = (why) => out.push({ source: k.source, key: k.key, why });
    if (k.kind === "dead") fail(k.why);
    else if (k.kind === "path") {
      if (!pathMatches(k.key, files, false)) fail("matches no file");
    } else if (k.kind === "tests") {
      if (!pathMatches(k.key, files, true)) fail("holds no test file");
    } else if (k.kind === "text") {
      if (!files.includes(k.key)) fail("matches no file");
      else if (!k.text.test(read(k.key))) fail(`does not contain ${k.text}`);
    } else {
      for (const alt of pathAlternatives(k.key)) {
        const res = expandBraces(alt).map(globRegex);
        if (!files.some((f) => res.some((re) => re.test(f))))
          fail(alt === k.key ? "matches no file" : `matches no file in its alternative ${alt}`);
      }
    }
  }
  return out;
}

/** Every `$TURBO_ROOT$/…` string in turbo.json, without the prefix. */
export function turboRootInputs(json) {
  const out = [];
  const walk = (v) => {
    if (typeof v === "string") {
      if (v.startsWith(TURBO_ROOT)) out.push(v.slice(TURBO_ROOT.length));
    } else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(json);
  return out;
}

/** The repository's files: tracked or new and not ignored, less those deleted on disk. */
export function listFiles(root) {
  const git = (...a) =>
    execFileSync("git", ["ls-files", "-z", ...a], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 })
      .split("\0")
      .filter(Boolean);
  const gone = new Set(git("--deleted"));
  const all = new Set(git("--cached", "--others", "--exclude-standard"));
  return [...all].filter((f) => !gone.has(f));
}

/** The lists of this repository, read where they live. */
export async function repoLists(root) {
  const eslint = (await import(pathToFileURL(path.join(root, "eslint.config.js")).href)).default;
  return {
    packages: workspace(root),
    serial: SERIAL,
    suites: SUITES,
    notTests: NOT_TESTS,
    crossPaths: Object.keys(CROSS_PATHS),
    isolation: ISOLATION_PATHS,
    image: IMAGE_PATHS,
    scriptTests: SCRIPT_TEST_PATHS,
    eslint,
    turbo: turboRootInputs(JSON.parse(readFileSync(path.join(root, "turbo.json"), "utf8"))),
    pinned: PINNED,
  };
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const keys = collect(await repoLists(root));
  const bad = dead(keys, listFiles(root), (f) => {
    const abs = path.join(root, f);
    return existsSync(abs) ? readFileSync(abs, "utf8") : "";
  });
  if (bad.length === 0) {
    process.stdout.write(`path keys: all ${keys.length} paths the tooling names match a file\n`);
    return;
  }
  for (const b of bad) process.stdout.write(`error: ${b.source}: ${b.key} ${b.why}\n`);
  process.stdout.write("When a file moves, the keys that name it change in the same commit.\n");
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
