// Everything polvo posts on GitHub is built here (contract §5). Agent-sourced text goes through
// `toGithubMarkdown` after redaction, so it cannot mention anyone, link an issue, autolink a URL,
// open a code fence (no `suggestion` block) or carry HTML. Structure (headings, lists, markers) is
// added by the host after escaping.
import type { GithubFinding, GithubFindings } from "@polvo/shared";

import type { CheckResult, CheckRow } from "./checks.js";

const ZWSP = "​";
const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
const META = /[\\`*_{}[\]()#+\-.!|<>~]/g;

/** Control characters except newline and tab; line endings normalised. */
function clean(text: string): string {
  return (
    text
      .replace(/\r\n?/g, "\n")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, "")
  );
}

function escapeText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(META, (c) => `\\${c}`)
    .replace(/@/g, `@${ZWSP}`)
    .replace(/\\#(?=\d)/g, `\\#${ZWSP}`)
    .replace(/\b(GH)\\-(?=\d)/gi, `$1\\-${ZWSP}`);
}

/** A URL as inline code: shown, never autolinked. */
const codeUrl = (url: string) => `\`${url.replace(/`/g, "%60")}\``;

/**
 * Agent or PR text as inert GitHub markdown (contract §5). `max` caps the length of the input.
 * Pass already-redacted text: this does not know the space's secrets.
 */
export function toGithubMarkdown(text: string, max = 4000): string {
  const t = clean(text).slice(0, max);
  let out = "";
  let at = 0;
  for (const m of t.matchAll(URL_RE)) {
    out += escapeText(t.slice(at, m.index));
    out += codeUrl(m[0]);
    at = m.index + m[0].length;
  }
  out += escapeText(t.slice(at));
  return out;
}

/** One line of untrusted text, for a heading or a list item. */
export const inlineText = (text: string, max = 200): string =>
  toGithubMarkdown(text.replace(/\s+/g, " ").trim(), max);

// ── the diff ─────────────────────────────────────────────────────────────────

/** Lines of the head version (RIGHT side) that a unified patch shows: added and context lines. */
export function rightLines(patch: string | undefined): Set<number> {
  const out = new Set<number>();
  if (!patch) return out;
  let line = 0;
  let inHunk = false;
  for (const raw of patch.split("\n")) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (h) {
      line = Number(h[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith("-")) continue;
    if (raw.startsWith("\\")) continue; // "\ No newline at end of file"
    out.add(line);
    line++;
  }
  return out;
}

/** Path → commentable lines, from `GET /pulls/:n/files`. */
export function diffIndex(files: { filename: string; patch?: string }[]): Map<string, Set<number>> {
  return new Map(files.map((f) => [f.filename, rightLines(f.patch)]));
}

// ── what gets posted ────────────────────────────────────────────────────────

export const reviewMarker = (ledgerId: string) => `<!-- polvo:review run=${ledgerId} -->`;
export const escalateMarker = (reviewId: string) => `<!-- polvo:escalate review=${reviewId} -->`;
/** Any polvo marker: comments and reviews carrying one are polvo's own and are never fed back. */
export const POLVO_MARKER_RE = /<!-- polvo:[a-z]+ [a-z]+=[0-9a-f-]{36} -->/;

const SEVERITY = { minor: "Minor", major: "Major", needs_human: "Needs a person" } as const;

function where(f: GithubFinding): string {
  if (!f.path) return "";
  return ` (${inlineText(f.path, 400)}${f.line ? `, line ${f.line}` : ""})`;
}

/** A `major` finding's decision (version 2), or null. */
const decisionOf = (f: GithubFinding): string | null => ("decision" in f ? f.decision : null);

function findingLines(f: GithubFinding, redact: (s: string) => string, o: { decision?: boolean } = {}): string[] {
  const lines = [`- **${inlineText(redact(f.title), 120)}**${where(f)} · ${f.category}`];
  lines.push(`  ${toGithubMarkdown(redact(f.body), 2000).replace(/\n/g, "\n  ")}`);
  if (f.fix) lines.push(`  Fix: ${toGithubMarkdown(redact(f.fix), 1000).replace(/\n/g, "\n  ")}`);
  const decision = o.decision === false ? null : decisionOf(f);
  if (decision) lines.push(`  Decision: ${toGithubMarkdown(redact(decision), 500).replace(/\n/g, "\n  ")}`);
  return lines;
}

export interface BuiltReview {
  body: string;
  comments: { path: string; line: number; side: "RIGHT"; body: string }[];
}

/**
 * One COMMENT review: inline comments for findings whose path and line are in the diff, the rest
 * in the body, which ends with the run's marker. Version 2 adds `major` findings, their count and
 * each one's decision; a version 1 review reads as it always did.
 */
export function buildReview(o: {
  findings: GithubFindings;
  diff: Map<string, Set<number>>;
  ledgerId: string;
  redact: (s: string) => string;
}): BuiltReview {
  const { findings, diff, redact } = o;
  const inline: BuiltReview["comments"] = [];
  const rest: GithubFinding[] = [];
  for (const f of findings.findings) {
    if (f.path && f.line && diff.get(f.path)?.has(f.line)) {
      const decision = decisionOf(f);
      const body = [
        `**${SEVERITY[f.severity]} · ${f.category}:** ${inlineText(redact(f.title), 120)}`,
        "",
        toGithubMarkdown(redact(f.body), 2000),
        ...(f.fix ? ["", `Fix: ${toGithubMarkdown(redact(f.fix), 1000)}`] : []),
        ...(decision ? ["", `Decision: ${toGithubMarkdown(redact(decision), 500)}`] : []),
      ].join("\n");
      inline.push({ path: f.path, line: f.line, side: "RIGHT", body });
    } else rest.push(f);
  }
  const counts = (s: GithubFinding["severity"]) => findings.findings.filter((f) => f.severity === s).length;
  const parts = [
    "### polvo review",
    "",
    findings.summary ? toGithubMarkdown(redact(findings.summary), 1500) : "No summary.",
    "",
    findings.version === 2
      ? `Major: ${counts("major")} · Minor: ${counts("minor")} · Needs a person: ${counts("needs_human")}`
      : `Minor: ${counts("minor")} · Needs a person: ${counts("needs_human")}`,
  ];
  for (const sev of ["needs_human", "major", "minor"] as const) {
    const list = rest.filter((f) => f.severity === sev);
    if (!list.length) continue;
    parts.push("", `**${SEVERITY[sev]}**`, ...list.flatMap((f) => findingLines(f, redact)));
  }
  parts.push("", "_Posted by polvo. Its findings are an agent's reading, not a verdict._", reviewMarker(o.ledgerId));
  return { body: parts.join("\n"), comments: inline };
}

export const fixMarker = (ledgerId: string) => `<!-- polvo:fix run=${ledgerId} -->`;

/** The fix PR's title: host text only. */
export const fixTitle = (prNumber: number) => `polvo: fix findings in #${prNumber}`;

/**
 * The fix commit's message: host text only, ending with the trailer the loop guard looks for. The
 * trailer counts only with this install's `mark` (`mark.ts`) and the bot's account as author.
 */
export const fixCommitMessage = (prNumber: number, ledgerId: string, mark: string | null = null) =>
  `${fixTitle(prNumber)}\n\nPolvo-Run: ${ledgerId}${mark ? ` ${mark}` : ""}`;

export const DEV_MODE_CHECKS =
  "Checks were not run: this install runs in development mode, where repository code would run as your own user.";
export const NO_CHECKS = "No checks were declared for this repo, so no checks ran on this fix.";
/** Under the checks table: what the sandbox cannot run, said plainly (spike §3.4). */
export const SANDBOX_LIMITS =
  "The checks ran in a sandbox with no network, no secrets and no database. Tests that need a database or the network were skipped there, so a pass means \"not broken as far as these commands can tell\", not the same as CI.";

/** A host or owner value shown as inline code: no backticks inside, one line. */
const code = (text: string, max = 200) => `\`${clean(text).replace(/[`\n]/g, " ").slice(0, max)}\``;

/** A GitHub web address the host got from GitHub, or null. */
function webUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null; // not a URL: not linked
  }
}

/** A duration in words: `9s`, `1m 33s`. */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** One cell: the result and its time. Host text only: never the output. */
function resultCell(r: CheckResult): string {
  const t = duration(r.durationMs);
  if (r.status === "passed") return `passed (${t})`;
  if (r.status === "timed_out") return `timed out (${t})`;
  if (r.status === "not_run") return "not run";
  return `failed (exit ${r.exit ?? "none"}, ${t})`;
}

/** A command in a table cell: inline code, and no `|` that would end the cell. */
const cellCode = (text: string) => code(text).replace(/\|/g, "\\|");
const list = (rows: CheckRow[]) => rows.map((r) => (r.install ? "installing dependencies" : code(r.command))).join(", ");

/**
 * The checks section of a fix PR (design §2.1): one line per command with its result before the
 * fix and with it, and the time. No output: it stays in the app.
 */
export function buildChecksTable(o: { rows: CheckRow[]; tries: number; brokenAfterTries: boolean }): string[] {
  const lines = [
    "| Command | Before this fix | With this fix |",
    "| --- | --- | --- |",
    ...o.rows.map((r) => {
      const fix = r.secondRun && r.verdict === "flaky" ? `passed on a second run (${duration(r.secondRun.durationMs)})` : resultCell(r.fix);
      return `| ${r.install ? "Install dependencies" : cellCode(r.command)} | ${resultCell(r.baseline)} | ${fix} |`;
    }),
    "| Tests that need a database or the network | skipped | skipped |",
    "",
    SANDBOX_LIMITS,
  ];
  const by = (v: CheckRow["verdict"]) => o.rows.filter((r) => r.verdict === v);
  const broken = by("broken");
  const already = by("already_failing");
  const repaired = by("repaired");
  const flaky = by("flaky");
  if (broken.length && o.brokenAfterTries)
    lines.push(
      "",
      `**This fix did not pass its checks.** Passed before this fix and fail with it, after ${o.tries} ${o.tries === 1 ? "try" : "tries"}: ${list(broken)}. It is a draft so that nothing red lands.`,
    );
  if (already.length) lines.push("", `Already failing before this fix: ${list(already)}.`);
  if (repaired.length) lines.push("", `Failing before this fix and passing with it: ${list(repaired)}.`);
  if (flaky.length) lines.push("", `Passed on a second run: ${list(flaky)}.`);
  return lines;
}

export type FixPrChecks =
  | { kind: "ran"; rows: CheckRow[]; tries: number; brokenAfterTries: boolean }
  | { kind: "none" }
  | { kind: "dev_mode" };

/**
 * The stacked fix PR's body, or (`landed`) the comment on the PR a fix commit was added to: which
 * findings, a link to the review, the decisions taken on `major` findings (design §2.5), what the
 * checks said, and the run's marker. Finding text is untrusted and escaped like a review's.
 */
export function buildFixPr(o: {
  prNumber: number;
  reviewUrl: string | null;
  findings: GithubFinding[];
  checks: FixPrChecks;
  ledgerId: string;
  redact: (s: string) => string;
  /** The fix commit landed on the PR's own branch (no fix PR). */
  landed?: { sha: string; branch: string };
}): string {
  const review = webUrl(o.reviewUrl);
  const n = o.findings.length;
  const checks =
    o.checks.kind === "dev_mode"
      ? [`**${DEV_MODE_CHECKS}**`]
      : o.checks.kind === "none"
        ? [`**${NO_CHECKS}**`]
        : buildChecksTable(o.checks);
  const from = `${n} finding${n === 1 ? "" : "s"} from ${review ? `polvo's [review](${review})` : "polvo's review"} of #${o.prNumber}`;
  const decisions = o.findings.flatMap((f) => {
    const d = decisionOf(f);
    return d ? [`- ${inlineText(o.redact(f.title), 120)}: ${toGithubMarkdown(o.redact(d), 500).replace(/\n/g, " ")}`] : [];
  });
  return [
    "### polvo fix",
    "",
    o.landed
      ? `polvo added ${code(o.landed.sha.slice(0, 12))} to ${code(o.landed.branch)}, a branch it opened, after its checks passed. It fixes ${from}.`
      : `Fixes ${from}. This pull request goes into the branch of #${o.prNumber}: merging it adds the fix there.`,
    "",
    "**Findings**",
    ...o.findings.flatMap((f) => findingLines(f, o.redact, { decision: false })),
    ...(decisions.length ? ["", "**Decisions**", ...decisions] : []),
    "",
    "**Checks**",
    ...checks,
    "",
    "_Made by polvo. Review it like any other change._",
    fixMarker(o.ledgerId),
  ].join("\n");
}

/** The reply on the reviewed PR that links its fix PR. */
export const buildFixReply = (o: { fixPrNumber: number | null; draft: boolean; ledgerId: string }) =>
  [
    o.fixPrNumber
      ? `polvo opened #${o.fixPrNumber}${o.draft ? " as a draft" : ""} with fixes for this review's findings.`
      : "polvo pushed fixes for this review's findings to a branch; the pull request could not be opened.",
    "",
    fixMarker(o.ledgerId),
  ].join("\n");

export const roundsMarker = (ledgerId: string) => `<!-- polvo:rounds run=${ledgerId} -->`;

/** The one comment when "Review and fix issues" used its fix rounds on a PR: what is left. */
export function buildRoundsUsed(o: {
  rounds: number;
  findings: GithubFinding[];
  ledgerId: string;
  redact: (s: string) => string;
}): string {
  const n = o.findings.length;
  return [
    "### Fix rounds used",
    "",
    `polvo made its ${o.rounds} fix round${o.rounds === 1 ? "" : "s"} on this pull request and stops here. ${n} finding${n === 1 ? " is" : "s are"} left for a person:`,
    "",
    ...o.findings.flatMap((f) => findingLines(f, o.redact)),
    "",
    roundsMarker(o.ledgerId),
  ].join("\n");
}

/** The escalation comment: the needs-human findings, escaped, with the review's marker. */
export function buildEscalation(o: {
  findings: GithubFinding[];
  reviewId: string;
  redact: (s: string) => string;
}): string {
  return [
    "### Needs a person",
    "",
    "polvo's review found things it should not decide alone. The owner has been asked.",
    "",
    ...o.findings.flatMap((f) => findingLines(f, o.redact)),
    "",
    escalateMarker(o.reviewId),
  ].join("\n");
}
