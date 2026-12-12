// node scripts/cross-reads.mjs: fails when a package's tests read another workspace package that
// the scope cannot see (docs/reviews/ci-speed.review.md, M1).
//
// Turbo keys a package's cached test result on its own files and its workspace dependencies. A
// test that reads another package's files without depending on it (a path climbing out of its
// package, an `@polvo/*` import the vitest alias resolves anyway) is invisible to that: a change
// there would not invalidate the cached result. Every such read needs either a real dependency in
// package.json or an entry in EXTRA_DEPENDENTS below (and the matching `inputs` in turbo.json, so
// a cache hit cannot be stale). This script finds them.
//
// What it reads: every file under a package's test/ folder, `*.test.*` and `*.spec.*` files and
// vitest configs. What counts as a read:
//   - a string with `..` segments that resolves (from the file's folder or the package root, the
//     usual working directory of a test) to an existing path inside another package, or into its
//     dist/ (which exists only after a build);
//   - a template string part `/apps/<x>/...` or `/packages/<x>/...` right after an interpolation
//     (`${root}/packages/bundles/...`) that exists from the repository root;
//   - an import, `import()`, `require()` or `vi.mock()` of `@polvo/<x>`.
// It is a heuristic over source text, not a module graph: a path built from pieces it cannot see
// is missed. It errs towards reporting; a false report is fixed by declaring the dependency.
//
// CI runs it in the static job (every package change). Exit 1 and one line per undeclared read.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Packages whose tests read another package's files without depending on it, so turbo does not
 * list them as its dependents: `{ changed: [whose tests read it] }`. Each entry has a matching
 * `inputs` (or `dependsOn`) in turbo.json, so a cached test result cannot outlive a change it
 * read. The CI scope does not read this list: only changed packages are tested (ci-scope.mjs).
 */
export const EXTRA_DEPENDENTS = {
  // apps/api/test/contract loads the web client (apps/web/src/api) and drives the API with it.
  "@polvo/web": ["@polvo/api"],
  // apps/web/test: market-mock.test.ts imports packages/bundles/dist, team-rules.test.ts reads
  // packages/bundles/content/team.json. packages/ui/test/agent-presets.test.ts and
  // apps/www/test/cast.test.ts read packages/bundles/content/agents (each agent's look).
  // packages/engine/test/orchestration/work-goals.test.ts reads the work loop's
  // references/settings-template.md (its fixture is that block, word for word).
  "@polvo/bundles": ["@polvo/web", "@polvo/ui", "@polvo/www", "@polvo/engine"],
  // packages/bundles/test/content.test.ts reads packages/site-kit/AGENT_GUIDE.md.
  "@polvo/site-kit": ["@polvo/bundles"],
  // apps/web/test/automation-fixtures.test.ts runs the mock fixtures' generator on these packages'
  // source (automations-gen/generate.mjs) and compares its output with the committed fixtures.
  "@polvo/automations": ["@polvo/web"],
  "@polvo/kernel": ["@polvo/web"],
  "@polvo/pages": ["@polvo/web"],
  "@polvo/engine": ["@polvo/web"],
  "@polvo/plugin-research": ["@polvo/web"],
  "@polvo/plugin-slack": ["@polvo/web"],
  // packages/db/test/parity.test.ts pins the change proposal kinds and states to
  // packages/shared/src/change-proposals.ts.
  "@polvo/shared": ["@polvo/db"],
};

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

const PACKAGE_DIRS = ["apps", "packages", "packages/plugins"];
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", ".turbo", ".vitest", "coverage"]);
/**
 * Files under test/ that no test runs: generators a person runs by hand, whose output is committed
 * (and then read by tests inside their own package).
 */
export const NOT_TESTS = [
  // Regenerates apps/web's automation mock fixtures from the built packages (its header says how).
  "apps/web/test/automations-gen/",
];
const IMPORT_BEFORE =
  /(\bfrom|\bimport\s*\(?|\brequire\s*\(|\bmock\s*\(|\bimportActual\s*\(|\bdoMock\s*\()\s*$/;

/** The workspace packages: [{ name, dir (relative, "/"), deps: [workspace names] }]. */
export function workspace(root) {
  const out = [];
  for (const d of PACKAGE_DIRS) {
    const abs = path.join(root, d);
    if (!existsSync(abs)) continue;
    for (const entry of readdirSync(abs).sort()) {
      const pj = path.join(abs, entry, "package.json");
      if (!existsSync(pj)) continue;
      const p = JSON.parse(readFileSync(pj, "utf8"));
      const deps = Object.keys({
        ...p.dependencies,
        ...p.devDependencies,
        ...p.peerDependencies,
        ...p.optionalDependencies,
      });
      out.push({ name: p.name, dir: `${d}/${entry}`, deps });
    }
  }
  const names = new Set(out.map((p) => p.name));
  for (const p of out) p.deps = p.deps.filter((n) => names.has(n));
  return out;
}

/** Every workspace package `name` depends on, directly or not. */
export function closure(name, packages) {
  const byName = new Map(packages.map((p) => [p.name, p]));
  const seen = new Set();
  const stack = [...(byName.get(name)?.deps ?? [])];
  while (stack.length > 0) {
    const n = stack.pop();
    if (seen.has(n)) continue;
    seen.add(n);
    stack.push(...(byName.get(n)?.deps ?? []));
  }
  return seen;
}

/**
 * Whether a change to `target` reaches `reader`'s tests' cache key: turbo's affected list (target
 * and every package depending on it), then EXTRA_DEPENDENTS.
 */
export function covered(reader, target, packages, extra = EXTRA_DEPENDENTS) {
  const affected = [
    target,
    ...packages.filter((p) => closure(p.name, packages).has(target)).map((p) => p.name),
  ];
  return withExtraDependents(affected, extra).includes(reader);
}

/**
 * The string literals of a JavaScript or TypeScript source, comments skipped:
 * [{ value, before, afterInterpolation }]. `before` is the code just before the literal (for
 * telling an import from a plain string); template literals give one entry per static part.
 */
export function literals(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
    } else if (c === '"' || c === "'") {
      const start = i;
      i++;
      let v = "";
      while (i < n && src[i] !== c && src[i] !== "\n") {
        if (src[i] === "\\") i++;
        v += src[i] ?? "";
        i++;
      }
      i++;
      out.push({
        value: v,
        before: src.slice(Math.max(0, start - 40), start),
        afterInterpolation: false,
      });
    } else if (c === "`") {
      i = template(src, i + 1, out);
    } else {
      i++;
    }
  }
  return out;
}

/** Reads a template literal from just after its backtick; returns the index after its end. */
function template(src, i, out) {
  const start = i - 1;
  let v = "";
  let afterInterpolation = false;
  const n = src.length;
  const push = () => {
    out.push({ value: v, before: src.slice(Math.max(0, start - 40), start), afterInterpolation });
    v = "";
  };
  while (i < n) {
    const c = src[i];
    if (c === "\\") {
      v += src[i + 1] ?? "";
      i += 2;
    } else if (c === "`") {
      push();
      return i + 1;
    } else if (c === "$" && src[i + 1] === "{") {
      push();
      i += 2;
      let depth = 1;
      while (i < n && depth > 0) {
        if (src[i] === "{") depth++;
        else if (src[i] === "}") depth--;
        else if (src[i] === "`") {
          i = template(src, i + 1, out) - 1;
        }
        i++;
      }
      afterInterpolation = true;
    } else {
      v += c;
      i++;
    }
  }
  push();
  return n;
}

/** The workspace package holding a repository-relative path, by the longest folder; or undefined. */
function ownerOf(rel, packages) {
  let best;
  for (const p of packages) {
    if (
      (rel === p.dir || rel.startsWith(`${p.dir}/`)) &&
      (!best || p.dir.length > best.dir.length)
    ) {
      best = p;
    }
  }
  return best;
}

const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.js"];
function exists(abs) {
  return EXTENSIONS.some((e) => existsSync(abs + e));
}

/** The other packages one test file reads: [{ target, how }]. `pkg` is the file's package. */
export function readsOf(root, file, pkg, packages) {
  const src = readFileSync(path.join(root, file), "utf8");
  const found = [];
  const add = (target, how) => {
    if (target && target !== pkg.name && !found.some((f) => f.target === target)) {
      found.push({ target, how });
    }
  };
  const bases = [path.join(root, path.dirname(file)), path.join(root, pkg.dir)];
  for (const { value, before, afterInterpolation } of literals(src)) {
    const bare = /^(@polvo\/[a-z0-9-]+)/.exec(value);
    if (bare && IMPORT_BEFORE.test(before)) {
      if (packages.some((p) => p.name === bare[1])) add(bare[1], `imports ${value}`);
      continue;
    }
    if (afterInterpolation && /^\/(apps|packages)\//.test(value)) {
      const rel = value.slice(1).replace(/\/+$/, "");
      const owner = ownerOf(rel, packages);
      if (
        exists(path.join(root, rel)) ||
        (owner && /^dist(\/|$)/.test(rel.slice(owner.dir.length + 1)))
      ) {
        add(owner?.name, `reads ${rel}`);
      }
      continue;
    }
    if (!/(^|\/)\.\.(\/|$)/.test(value) || /\s/.test(value)) continue;
    for (const base of bases) {
      const abs = path.resolve(base, value);
      const rel = path.relative(root, abs).split(path.sep).join("/");
      if (rel.startsWith("..")) continue;
      const owner = ownerOf(rel, packages);
      // A package's dist/ only exists after a build: counted without it, so the answer is the
      // same before and after one.
      if (!exists(abs) && !(owner && /^dist(\/|$)/.test(rel.slice(owner.dir.length + 1)))) continue;
      add(owner?.name, `reads ${rel}`);
      break;
    }
  }
  return found;
}

/** The test files of one package (repository-relative). */
export function testFiles(root, pkg) {
  const out = [];
  const walk = (rel, inTest) => {
    for (const entry of readdirSync(path.join(root, rel)).sort()) {
      if (SKIP_DIRS.has(entry)) continue;
      const child = `${rel}/${entry}`;
      if (statSync(path.join(root, child)).isDirectory()) {
        // Nested packages are their own (packages/plugins/* under packages/).
        if (existsSync(path.join(root, child, "package.json"))) continue;
        walk(child, inTest || entry === "test" || entry === "__tests__");
      } else if (
        SOURCE.test(entry) &&
        (inTest || /\.(test|spec)\.[^.]+$/.test(entry) || /^vitest\.[^/]*$/.test(entry))
      ) {
        if (!NOT_TESTS.some((p) => child.startsWith(p))) out.push(child);
      }
    }
  };
  walk(pkg.dir, false);
  return out;
}

/** Every undeclared read: [{ file, reader, target, how }]. */
export function check(root, extra = EXTRA_DEPENDENTS) {
  const packages = workspace(root);
  const bad = [];
  for (const pkg of packages) {
    for (const file of testFiles(root, pkg)) {
      for (const r of readsOf(root, file, pkg, packages)) {
        if (!covered(pkg.name, r.target, packages, extra)) {
          bad.push({ file, reader: pkg.name, target: r.target, how: r.how });
        }
      }
    }
  }
  return bad;
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const bad = check(root);
  if (bad.length === 0) {
    process.stdout.write("cross-package reads: every one is a dependency or in EXTRA_DEPENDENTS\n");
    return;
  }
  for (const b of bad) {
    process.stdout.write(
      `${b.file}: ${b.reader} ${b.how}, but does not depend on ${b.target}. Add the dependency, or ` +
        `"${b.target}": ["${b.reader}"] to EXTRA_DEPENDENTS in scripts/cross-reads.mjs and an input in turbo.json.\n`,
    );
  }
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
