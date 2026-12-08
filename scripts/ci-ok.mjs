// The one status CI reports (docs/plans/ci-speed.design.md, D10): green only when the scope job
// succeeded and every other job either succeeded or was skipped because the scope did not ask for
// it. A failed or cancelled job anywhere, a scope that did not succeed, or a job the scope asked
// for that did not run all turn it red.
//
//   NEEDS='${{ toJSON(needs) }}' node scripts/ci-ok.mjs
//
// NEEDS is GitHub's `needs` context: { <job id>: { result, outputs } }. Writes a table to the job
// summary when GITHUB_STEP_SUMMARY is set; exits 1 when red.
import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The scope job's id in ci.yml. */
export const SCOPE = "scope";

/** For each gated job in ci.yml: whether the scope's outputs ask for it to run. */
export const EXPECTED = {
  static: (o) => o.code === "true" || o.lint_root === "true",
  test: (o) => groupCount(o.groups) > 0,
  isolation: (o) => o.isolation === "true",
  scripts: (o) => o.scripts === "true",
  "scripts-macos": (o) => o.macos === "true",
  image: (o) => o.image === "true",
  // A scope from before the audit output (absent) does not ask for it: report only, as before.
  audit: (o) => o.audit === "true",
};

const PASSING = new Set(["success", "skipped"]);

function groupCount(groups) {
  const parsed = JSON.parse(groups ?? "");
  if (!Array.isArray(parsed)) throw new Error("groups is not a JSON array");
  return parsed.length;
}

/**
 * The decision. Returns { ok, rows: [{ job, result, ok, why }] }; never throws.
 * `expected` is replaceable in tests.
 */
export function verdict(needs, expected = EXPECTED) {
  if (!needs || typeof needs !== "object" || Array.isArray(needs)) {
    return { ok: false, rows: [{ job: "-", result: "-", ok: false, why: "no needs context" }] };
  }
  const rows = [];
  const scope = needs[SCOPE];
  const scopeOk = scope?.result === "success";
  rows.push({
    job: SCOPE,
    result: scope?.result ?? "missing",
    ok: scopeOk,
    why: scopeOk ? "" : "the scope job did not succeed, so nothing below can be trusted",
  });
  const outputs = scope?.outputs ?? {};

  for (const job of Object.keys(expected)) {
    if (!(job in needs)) {
      rows.push({
        job,
        result: "missing",
        ok: false,
        why: "not in needs: ci.yml and ci-ok disagree",
      });
    }
  }
  for (const [job, { result } = {}] of Object.entries(needs)) {
    if (job === SCOPE) continue;
    if (!PASSING.has(result)) {
      rows.push({ job, result: String(result), ok: false, why: `${result ?? "no result"}` });
      continue;
    }
    if (result === "skipped" && scopeOk && job in expected) {
      let wanted;
      try {
        wanted = expected[job](outputs);
      } catch (err) {
        rows.push({ job, result, ok: false, why: `scope outputs unreadable (${err.message})` });
        continue;
      }
      if (wanted) {
        rows.push({ job, result, ok: false, why: "skipped although the scope asked for it" });
        continue;
      }
    }
    rows.push({ job, result, ok: true, why: result === "skipped" ? "not needed" : "" });
  }
  return { ok: rows.every((r) => r.ok), rows };
}

/** The job summary in Markdown. */
export function summary({ ok, rows }) {
  return [
    `### ci ok: ${ok ? "green" : "red"}`,
    "",
    "| Job | Result | |",
    "| --- | --- | --- |",
    ...rows.map((r) => `| ${r.job} | ${r.result} | ${r.ok ? r.why : `**${r.why}**`} |`),
    "",
  ].join("\n");
}

function main() {
  let needs;
  try {
    needs = JSON.parse(process.env.NEEDS ?? "");
  } catch {
    needs = undefined; // red
  }
  const v = verdict(needs);
  for (const r of v.rows) {
    process.stdout.write(
      `${r.ok ? "ok  " : "FAIL"} ${r.job}: ${r.result}${r.why ? ` (${r.why})` : ""}\n`,
    );
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(v));
  process.exitCode = v.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
