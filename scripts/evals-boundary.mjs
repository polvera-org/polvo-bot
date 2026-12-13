// node scripts/evals-boundary.mjs [--strict]: the evals seam's import boundary. Core evals code
// and the scorecard must not reach a source through a plugin, the plugin registry or a
// GitHub-named binding; they reach a source only through @polvo/kernel (evalSourceKey,
// ScorecardEvidenceSource). The scorecard keeps the lowercase core helpers it already uses
// (githubFullName, parseGithubRemote) and @polvo/db/github ledger reads, which is known, accepted
// coupling outside this seam's fence: R1-R3 apply to both sets, R4-R5 to core evals only.
//
// Every guarded path must exist, so the guard cannot go stale after a rename. One line per
// finding; with --strict (as `pnpm lint:root` runs it) any such line fails the run.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Core evals code: every .ts file below a listed directory, or the listed file. */
export const STRICT = [
  "apps/api/src/evals",
  "apps/api/src/modules/evals",
  "packages/base/src/evals.ts",
  "packages/kernel/src/points/evals.ts",
  "packages/shared/src/evals.ts",
  "packages/shared/src/rubrics",
  "packages/db/src/repos/evals.ts",
  "packages/router/src/quality-judge.ts",
];
/** Scorecard code: it may keep lowercase core helpers, but not the plugin or GitHub types. */
export const SCORECARD = ["apps/api/src/scorecard"];

/** The registry directory a relative specifier must not resolve into. */
const PLUGINS_DIR = "apps/api/src/plugins";
const SOURCE = /\.ts$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".turbo"]);

const TAIL =
  "Evals and scorecard code reach a source only through @polvo/kernel (evalSourceKey, ScorecardEvidenceSource).";
const CORE_TAIL = "Core evals code names no GitHub concept.";

/** A specifier after `from`, `import` or `import(`. */
const SPECIFIER = /(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g;
/** An `import`/`export` declaration with a brace list: keyword, text before `{`, body, text after `}`. */
const DECL = /\b(import|export)\b(?!\s*\()([^{};]*)\{([^{}]*)\}([^{};]*)/g;
/** An identifier inside a brace list. */
const NAME = /[A-Za-z_$][\w$]*/g;

/**
 * The text with block comments and `//` line comments blanked out, newlines kept so every line
 * number stays right. String literals are left alone, so a `//` inside one is not a comment.
 */
function stripComments(text) {
  let out = "";
  let quote = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (quote) {
      out += c;
      if (c === "\\" && i + 1 < text.length) {
        out += text[i + 1];
        i += 2;
        continue;
      }
      if (c === quote) quote = "";
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }
    if (text.startsWith("/*", i)) {
      out += "  ";
      i += 2;
      while (i < text.length && !text.startsWith("*/", i)) {
        out += text[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < text.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** The 1-based line of `index` in `text`. */
function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text[i] === "\n") line++;
  return line;
}

/** Every `.ts` file under `abs` (or `abs` itself), build output and dependencies left out. */
function* tsSources(abs) {
  if (statSync(abs).isFile()) {
    if (SOURCE.test(abs)) yield abs;
    return;
  }
  for (const entry of readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(abs, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* tsSources(full);
    } else if (SOURCE.test(entry.name)) {
      yield full;
    }
  }
}

/** The imported names in `import { … }` / `import type { … }` / `export { … } from` braces. */
function* bindingNames(text) {
  for (const m of text.matchAll(DECL)) {
    const keyword = m[1];
    const before = m[2];
    const after = m[4];
    if (before.includes("(") || before.includes("=")) continue;
    if (keyword === "export" && !/\bfrom\b/.test(after)) continue;
    const bodyStart = m.index + m[0].indexOf("{") + 1;
    let skip = false;
    for (const t of m[3].matchAll(NAME)) {
      const name = t[0];
      if (skip) {
        skip = false;
        continue;
      }
      if (name === "as") {
        skip = true;
        continue;
      }
      yield { name, line: lineAt(text, bodyStart + t.index) };
    }
  }
}

/** Whether a relative `spec` resolves, from the importing file's folder, into the plugin registry. */
function resolvesIntoPlugins(root, file, spec) {
  if (!spec.startsWith(".")) return false;
  const base = path.resolve(path.dirname(file), spec);
  const candidates = spec.endsWith(".js") ? [base.slice(0, -3) + ".ts", base] : [base, base + ".ts"];
  const registry = path.join(root, PLUGINS_DIR);
  return candidates.some((c) => c === registry || c.startsWith(registry + path.sep));
}

/** One finding for a source file: every specifier and binding that breaks a rule. */
function scanFile(root, file, rel, strict) {
  const text = stripComments(readFileSync(file, "utf8"));
  const out = [];
  for (const m of text.matchAll(SPECIFIER)) {
    const spec = m[1];
    const line = lineAt(text, m.index);
    if (/^@polvo\/plugin-/.test(spec)) {
      out.push({ file: rel, line, message: `${rel}:${line} imports ${spec}. ${TAIL}` });
    } else if (resolvesIntoPlugins(root, file, spec)) {
      out.push({ file: rel, line, message: `${rel}:${line} imports ${spec} (the plugin registry). ${TAIL}` });
    }
    if (strict && spec === "@polvo/db/github") {
      out.push({ file: rel, line, message: `${rel}:${line} imports @polvo/db/github. ${CORE_TAIL}` });
    }
  }
  for (const { name, line } of bindingNames(text)) {
    if (/^Git[Hh]ub/.test(name)) {
      out.push({ file: rel, line, message: `${rel}:${line} imports ${name}, a GitHub type. ${TAIL}` });
    }
    if (strict && /github/i.test(name)) {
      out.push({ file: rel, line, message: `${rel}:${line} imports ${name}. ${CORE_TAIL}` });
    }
  }
  return out;
}

/**
 * [{ file, line, message }] for every guarded path that is gone and every guarded source that
 * breaks a rule. `file` is relative to `root`; `line` is 1-based, or null for a path that is gone.
 */
export function check(root) {
  const out = [];
  let strictFiles = 0;
  for (const [set, strict] of [
    [STRICT, true],
    [SCORECARD, false],
  ]) {
    for (const rel of set) {
      const abs = path.join(root, rel);
      if (!existsSync(abs)) {
        out.push({ file: rel, line: null, message: `${rel} is gone: update scripts/evals-boundary.mjs` });
        continue;
      }
      for (const file of tsSources(abs)) {
        if (strict) strictFiles++;
        out.push(...scanFile(root, file, path.relative(root, file), strict));
      }
    }
  }
  if (strictFiles === 0) {
    out.push({ file: STRICT[0], line: null, message: "the strict set holds no files: update scripts/evals-boundary.mjs" });
  }
  return out;
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const strict = process.argv.includes("--strict");
  const findings = check(root);
  if (findings.length === 0) {
    process.stdout.write(
      "evals boundary: core evals and scorecard code reach a source only through @polvo/kernel\n",
    );
    return;
  }
  const level = strict ? "error" : "warning";
  for (const f of findings) process.stdout.write(`${level}: ${f.message}\n`);
  if (strict) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
