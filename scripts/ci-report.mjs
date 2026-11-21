// Job-summary tables for CI (docs/plans/ci-speed.design.md, 2.1). Report only: it never fails a
// job, and a file it cannot read is skipped.
//
//   node scripts/ci-report.mjs turbo      every task of the turbo runs in .turbo/runs: hit or miss, seconds
//   node scripts/ci-report.mjs slowest    the 20 slowest test files from each package's .vitest/report.json
//
// Writes to $GITHUB_STEP_SUMMARY when set, else to stdout.
import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const seconds = (ms) => (ms / 1000).toFixed(1);

/** Rows from turbo `--summarize` files: { task, cache, seconds }. */
export function turboRows(summaries) {
  const rows = [];
  for (const s of summaries) {
    for (const t of s?.tasks ?? []) {
      const { startTime, endTime } = t.execution ?? {};
      rows.push({
        task: String(t.taskId),
        cache: t.cache?.status ?? "?",
        ms: Number.isFinite(endTime - startTime) ? endTime - startTime : 0,
      });
    }
  }
  return rows.sort((a, b) => b.ms - a.ms);
}

export function turboTable(rows) {
  if (rows.length === 0) return "### Turbo tasks\n\nNo turbo run summary found.\n";
  const hits = rows.filter((r) => r.cache === "HIT").length;
  return [
    "### Turbo tasks",
    "",
    `${hits} of ${rows.length} from the cache.`,
    "",
    "| Task | Cache | s |",
    "| --- | --- | --- |",
    ...rows.map((r) => `| ${r.task} | ${r.cache} | ${seconds(r.ms)} |`),
    "",
  ].join("\n");
}

/** Rows from vitest JSON reports: { file, ms }, slowest first, at most `n`. */
export function slowestRows(reports, root, n = 20) {
  const rows = [];
  for (const r of reports) {
    for (const f of r?.testResults ?? []) {
      const ms = f.endTime - f.startTime;
      if (!Number.isFinite(ms)) continue;
      const file = path.isAbsolute(String(f.name)) ? path.relative(root, f.name) : String(f.name);
      rows.push({ file, ms });
    }
  }
  return rows.sort((a, b) => b.ms - a.ms).slice(0, n);
}

export function slowestTable(rows) {
  if (rows.length === 0) return "### Slowest test files\n\nNo vitest report found.\n";
  return [
    "### Slowest test files",
    "",
    "| s | File |",
    "| --- | --- |",
    ...rows.map((r) => `| ${seconds(r.ms)} | ${r.file} |`),
    "",
  ].join("\n");
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/** Each package folder's `.vitest/report.json` under apps/ and packages/ (two levels deep). */
export function reportFiles(root) {
  const found = [];
  const walk = (dir, depth) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === "node_modules" || e.name.startsWith(".")) continue;
      const pkg = path.join(dir, e.name);
      const report = path.join(pkg, ".vitest", "report.json");
      if (existsSync(report)) found.push(report);
      if (depth > 1) walk(pkg, depth - 1);
    }
  };
  for (const area of ["apps", "packages"]) walk(path.join(root, area), 2);
  return found.sort();
}

function main() {
  const root = process.cwd();
  const [cmd] = process.argv.slice(2);
  let md;
  if (cmd === "turbo") {
    const dir = path.join(root, ".turbo", "runs");
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
    md = turboTable(turboRows(files.map((f) => readJson(path.join(dir, f)))));
  } else if (cmd === "slowest") {
    md = slowestTable(slowestRows(reportFiles(root).map(readJson), root));
  } else {
    process.stderr.write("usage: node scripts/ci-report.mjs turbo|slowest\n");
    process.exitCode = 2;
    return;
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  else process.stdout.write(md);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
