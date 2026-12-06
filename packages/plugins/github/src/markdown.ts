// Everything polvo posts on GitHub is built here (contract §5). Agent-sourced text goes through
// `toGithubMarkdown` after redaction, so it cannot mention anyone, link an issue, autolink a URL,
// open a code fence (no `suggestion` block) or carry HTML. Structure (headings, lists, markers) is
// added by the host after escaping. The visible text never names the product (#234): reviewing
// says `[auto-review]`, fixing, syncing and waiting on CI say `[auto-fix]`. Only the hidden
// `<!-- polvo:… -->` markers keep the name: they are how the plugin finds its own comments.
import type { GithubFinding, GithubFindings } from "@polvo/shared";

import type { CheckResult, CheckRow } from "./checks.js";
import { runTrailer } from "./mark.js";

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
/** The bot's question thread (github-autofix design §2.4): found again by the bot's id and this. */
export const questionMarker = (questionId: string) => `<!-- polvo:question id=${questionId} -->`;
/** Any polvo marker: comments and reviews carrying one are polvo's own and are never fed back. */
export const POLVO_MARKER_RE = /<!-- polvo:[a-z]+ [a-z]+=[0-9a-f-]{36} -->/;

const SEVERITY = { minor: "Minor", major: "Major", needs_human: "Needs a person" } as const;

function where(f: GithubFinding): string {
  if (!f.path) return "";
  return ` (${inlineText(f.path, 400)}${f.line ? `, line ${f.line}` : ""})`;
}

/** A `major` finding's decision (version 2), or null. */
const decisionOf = (f: GithubFinding): string | null => ("decision" in f ? f.decision : null);

/** A question's options (version 2 `needs_human`), each one line, the recommended one marked. */
function optionLines(f: GithubFinding, redact: (s: string) => string): string[] {
  if (!("question" in f) || !f.question || !f.options) return [];
  return [
    `**${inlineText(redact(f.question), 300)}**`,
    "",
    ...f.options.map((o) => `- ${inlineText(redact(o), 200)}${o === f.recommended ? " · recommended" : ""}`),
  ];
}

function findingLines(f: GithubFinding, redact: (s: string) => string, o: { decision?: boolean } = {}): string[] {
  const lines = [`- **${inlineText(redact(f.title), 120)}**${where(f)} · ${f.category}`];
  lines.push(`  ${toGithubMarkdown(redact(f.body), 2000).replace(/\n/g, "\n  ")}`);
  if (f.fix) lines.push(`  Fix: ${toGithubMarkdown(redact(f.fix), 1000).replace(/\n/g, "\n  ")}`);
  const decision = o.decision === false ? null : decisionOf(f);
  if (decision) lines.push(`  Decision: ${toGithubMarkdown(redact(decision), 500).replace(/\n/g, "\n  ")}`);
  const options = optionLines(f, redact);
  if (options.length) lines.push("", ...options.map((l) => (l ? `  ${l}` : l)));
  return lines;
}

export interface BuiltReview {
  body: string;
  comments: { path: string; line: number; side: "RIGHT"; body: string }[];
}

/**
 * One COMMENT review: inline comments for findings whose path and line are in the diff, the rest
 * in the body, which ends with the run's marker. Version 2 adds `major` findings, their count and
 * each one's decision, and a question's options with the recommended one marked; a version 1 review
 * reads as it always did. `questionsApart`: the questions get threads of their own
 * (`buildQuestion`), so the body only lists them.
 */
export function buildReview(o: {
  findings: GithubFindings;
  diff: Map<string, Set<number>>;
  ledgerId: string;
  redact: (s: string) => string;
  questionsApart?: boolean;
}): BuiltReview {
  const { findings, diff, redact } = o;
  const inline: BuiltReview["comments"] = [];
  const rest: GithubFinding[] = [];
  for (const f of findings.findings) {
    if (o.questionsApart && f.severity === "needs_human") rest.push(f);
    else if (f.path && f.line && diff.get(f.path)?.has(f.line)) {
      const decision = decisionOf(f);
      const body = [
        `**${SEVERITY[f.severity]} · ${f.category}:** ${inlineText(redact(f.title), 120)}`,
        "",
        toGithubMarkdown(redact(f.body), 2000),
        ...(f.fix ? ["", `Fix: ${toGithubMarkdown(redact(f.fix), 1000)}`] : []),
        ...(decision ? ["", `Decision: ${toGithubMarkdown(redact(decision), 500)}`] : []),
        ...(optionLines(f, redact).length ? ["", ...optionLines(f, redact)] : []),
      ].join("\n");
      inline.push({ path: f.path, line: f.line, side: "RIGHT", body });
    } else rest.push(f);
  }
  const counts = (s: GithubFinding["severity"]) => findings.findings.filter((f) => f.severity === s).length;
  const parts = [
    "### [auto-review]",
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
    const apart = o.questionsApart && sev === "needs_human";
    parts.push(
      "",
      `**${SEVERITY[sev]}**`,
      ...(apart ? ["", `Each question has its own thread on this pull request. ${HOW_TO_ANSWER}`, ""] : []),
      ...list.flatMap((f) => findingLines(f, redact)),
    );
  }
  parts.push("", "_Posted by an automated reviewer. Its findings are an agent's reading, not a verdict._", reviewMarker(o.ledgerId));
  return { body: parts.join("\n"), comments: inline };
}

/** How the owner answers a question thread, said the same way everywhere. */
export const HOW_TO_ANSWER =
  "To answer, reply in the thread with what you decided, then resolve it. Resolving it with no reply drops the question and nothing is changed for it. A reply without resolving does nothing.";

/**
 * One question as its own review comment (github-autofix design §2.4): the finding, the question,
 * its options with the recommended one marked, how to answer, and the question's marker. `wholePr`:
 * posted on a file only because the question is about the pull request as a whole.
 */
export function buildQuestion(o: {
  finding: GithubFinding;
  questionId: string;
  redact: (s: string) => string;
  wholePr?: boolean;
}): string {
  const f = o.finding;
  return [
    ...(o.wholePr ? ["About this pull request as a whole.", ""] : []),
    `**Question for you · ${f.category}:** ${inlineText(o.redact(f.title), 120)}${o.wholePr ? "" : where(f)}`,
    "",
    toGithubMarkdown(o.redact(f.body), 2000),
    "",
    ...optionLines(f, o.redact),
    "",
    `_${HOW_TO_ANSWER}_`,
    questionMarker(o.questionId),
  ].join("\n");
}

export const reviewsMarker = (ledgerId: string) => `<!-- polvo:reviews run=${ledgerId} -->`;
export const REVIEWS_MARKER_RE = /<!-- polvo:reviews run=[0-9a-f-]{36} -->/;

/** The one comment when the per-PR review cap stopped "Review and fix issues" on a PR. */
export const buildReviewsUsed = (o: { reviews: number; ledgerId: string }) =>
  [
    "### Review rounds used",
    "",
    `[auto-review] made its ${o.reviews} review${o.reviews === 1 ? "" : "s"} on this pull request and stops reviewing it here. New commits are not reviewed again.`,
    "",
    reviewsMarker(o.ledgerId),
  ].join("\n");

export const largeMarker = (ledgerId: string) => `<!-- polvo:large run=${ledgerId} -->`;
export const LARGE_MARKER_RE = /<!-- polvo:large run=([0-9a-f-]{36}) -->/;

/** The one comment when a head was not reviewed for its size (`too_large`). */
export const buildTooLarge = (o: { lines: string; limit: string; ledgerId: string }) =>
  [
    "### Not reviewed: too large",
    "",
    `${o.lines} changed lines, over the ${o.limit} limit, so [auto-review] did not review this commit. Raise the limit in the automation's settings, or split the pull request.`,
    "",
    largeMarker(o.ledgerId),
  ].join("\n");

export const fixMarker = (ledgerId: string) => `<!-- polvo:fix run=${ledgerId} -->`;
/** On the comment of a fix that stopped without a PR (`landFixes: "same_repo"`). */
export const stoppedMarker = (ledgerId: string) => `<!-- polvo:stopped run=${ledgerId} -->`;

/**
 * The one comment on a pull request when a fix stopped short (escalated or failed) and nothing
 * else said why (soak1 re-run defect 3). Host words only: `why` is the host's own text, never output.
 */
export const buildFixStopped = (o: { why: string; ledgerId: string; label: string }) =>
  [
    "### [auto-fix] stopped",
    "",
    `[auto-fix] stopped: ${o.why}`,
    "",
    `It is labelled \`${o.label}\`. Re-run it, or push a fix.`,
    "",
    stoppedMarker(o.ledgerId),
  ].join("\n");

/** The fix PR's title and its commit's subject: host text only. Nothing parses it. */
export const fixTitle = (prNumber: number) => `[auto-fix] findings in #${prNumber}`;

/**
 * The fix commit's message: host text only, ending with the trailer the loop guard looks for. The
 * trailer counts only with this install's `mark` (`mark.ts`) and the bot's account as author.
 */
export const fixCommitMessage = (prNumber: number, ledgerId: string, mark: string | null = null) =>
  `${fixTitle(prNumber)}\n\n${runTrailer(ledgerId, mark)}`;

export const DEV_MODE_CHECKS =
  "Checks were not run: this install runs in development mode, where repository code would run as your own user.";
export const NO_CHECKS = "No checks were declared for this repo, so no checks ran on this fix.";
/** The host's guard stopped the fix before its checks (`fix-guard.ts`). */
export const GUARD_STOPPED_CHECKS = "No checks ran: the fix was stopped before them.";
/** `checksMode: "ci"`: Polvo ran no checks of its own; GitHub CI on the pull request is the gate. */
export const CI_CHECKS = "[auto-fix] ran no checks of its own: GitHub CI on the pull request decides.";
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
    return null; // ignore: not a URL, so not linked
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
  const worse = already.filter((r) => (r.diff?.newlyFailing.length ?? 0) > 0);
  const repaired = by("repaired");
  const flaky = by("flaky");
  const env = by("env");
  const tries = `${o.tries} ${o.tries === 1 ? "try" : "tries"}`;
  if (broken.length && o.brokenAfterTries)
    lines.push(
      "",
      `**This fix did not pass its checks.** Passed before this fix and fail with it, after ${tries}: ${list(broken)}. Nothing red lands.`,
    );
  if (worse.length)
    lines.push(
      "",
      `**Newly failing with this fix**, in commands that already failed, after ${tries}: ${worse
        .map((r) => `${list([r])} (${r.diff!.newlyFailing.length} more)`)
        .join(", ")}.`,
    );
  const better = already.filter((r) => (r.diff?.fixed.length ?? 0) > 0 && !worse.includes(r));
  if (better.length)
    lines.push("", `Still failing, but less with this fix: ${better.map((r) => `${list([r])} (${r.diff!.fixed.length} fewer)`).join(", ")}.`);
  if (already.length) lines.push("", `Already failing before this fix: ${list(already)}.`);
  if (env.length)
    lines.push("", `Failing only in the fixer's sandbox (GitHub's CI is green on this head), so not held against the fix: ${list(env)}.`);
  if (repaired.length) lines.push("", `Failing before this fix and passing with it: ${list(repaired)}.`);
  if (flaky.length) lines.push("", `Passed on a second run: ${list(flaky)}.`);
  return lines;
}

export type FixPrChecks =
  | { kind: "ran"; rows: CheckRow[]; tries: number; brokenAfterTries: boolean }
  | { kind: "none" }
  | { kind: "dev_mode" }
  | { kind: "ci" }
  | { kind: "stopped" };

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
  /**
   * The fix commit landed on the PR's own branch (no fix PR). `opened`: polvo opened that pull
   * request (`landing`), so the comment may call it "a branch it opened".
   */
  landed?: { sha: string; branch: string; opened: boolean };
  /** The fix stopped without a PR (`landFixes: "same_repo"`): why, host text. A comment, not a PR body. */
  stopped?: string;
}): string {
  const review = webUrl(o.reviewUrl);
  const n = o.findings.length;
  const checks =
    o.checks.kind === "dev_mode"
      ? [`**${DEV_MODE_CHECKS}**`]
      : o.checks.kind === "none"
        ? [`**${NO_CHECKS}**`]
        : o.checks.kind === "ci"
          ? [CI_CHECKS]
          : o.checks.kind === "stopped"
            ? [GUARD_STOPPED_CHECKS]
            : buildChecksTable(o.checks);
  const from = `${n} finding${n === 1 ? "" : "s"} from the ${review ? `[review](${review})` : "review"} of #${o.prNumber}`;
  const decisions = o.findings.flatMap((f) => {
    const d = decisionOf(f);
    return d ? [`- ${inlineText(o.redact(f.title), 120)}: ${toGithubMarkdown(o.redact(d), 500).replace(/\n/g, " ")}`] : [];
  });
  return [
    "### [auto-fix]",
    "",
    o.landed
      ? `[auto-fix] added ${code(o.landed.sha.slice(0, 12))} to ${code(o.landed.branch)}${o.landed.opened ? ", a branch it opened," : ""} ${o.checks.kind === "ci" ? "for GitHub CI to check" : "after its checks passed"}. It fixes ${from}.`
      : o.stopped
        ? `[auto-fix] made a fix for ${from} and stopped. Stopped: ${toGithubMarkdown(o.stopped, 1500).replace(/\n/g, " ")} Nothing was pushed. Re-run it, or push a fix.`
        : `Fixes ${from}. This pull request goes into the branch of #${o.prNumber}: merging it adds the fix there.`,
    "",
    "**Findings**",
    ...o.findings.flatMap((f) => findingLines(f, o.redact, { decision: false })),
    ...(decisions.length ? ["", "**Decisions**", ...decisions] : []),
    "",
    "**Checks**",
    ...checks,
    "",
    o.stopped ? "_Made by an automated fixer._" : "_Made by an automated fixer. Review it like any other change._",
    o.stopped ? stoppedMarker(o.ledgerId) : fixMarker(o.ledgerId),
  ].join("\n");
}

/** The reply on the reviewed PR that links its fix PR. */
export const buildFixReply = (o: { fixPrNumber: number | null; draft: boolean; ledgerId: string }) =>
  [
    o.fixPrNumber
      ? `[auto-fix] opened #${o.fixPrNumber}${o.draft ? " as a draft" : ""} with fixes for this review's findings.`
      : "[auto-fix] pushed fixes for this review's findings to a branch; the pull request could not be opened.",
    "",
    fixMarker(o.ledgerId),
  ].join("\n");

export const readyMarker = (ledgerId: string) => `<!-- polvo:ready run=${ledgerId} -->`;
export const READY_MARKER_RE = /<!-- polvo:ready run=[0-9a-f-]{36} -->/;

/**
 * The one "ready" comment (github-autofix design §2.6): what the loop fixed and decided, what the
 * last checks said, and that the merge is the owner's. `checks` null: none ran on this PR. Host
 * text only: counts, the owner's own commands and the head's sha.
 */
export function buildReady(o: {
  fixed: number;
  decisions: number;
  /** `env`: failed only in the fixer's sandbox, with GitHub's CI green on the head. */
  checks: { command: string; install: boolean; passed: boolean; env?: boolean }[] | null;
  /** GitHub CI is green on the head: with no sandbox check run, CI was the check (`checksMode: "ci"`). */
  ciGreen?: boolean;
  headSha: string;
  ledgerId: string;
}): string {
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const ran = (o.checks ?? []).filter((c) => !c.install);
  const said = (c: { passed: boolean; env?: boolean }) =>
    c.passed ? "passed" : c.env ? "failed only in the fixer's sandbox (GitHub CI is green)" : "failed";
  const checks = ran.length
    ? ran.map((c) => `${code(c.command, 120)} ${said(c)}`).join(", ")
    : o.ciGreen
      ? "GitHub CI"
      : "not run on this head";
  return [
    "### Ready to merge",
    "",
    `${o.fixed ? "Reviewed and fixed" : "Reviewed"}. ${plural(o.fixed, "finding")} fixed, ${plural(o.decisions, "decision")}, checks: ${checks}.`,
    "",
    `[auto-review] found nothing more to fix on ${code(o.headSha.slice(0, 12))} and no question is open. It never merges: that is yours.`,
    "",
    readyMarker(o.ledgerId),
  ].join("\n");
}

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
    `[auto-fix] made its ${o.rounds} fix round${o.rounds === 1 ? "" : "s"} on this pull request and stops here. ${n} finding${n === 1 ? " is" : "s are"} left for a person:`,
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
    "[auto-review] found things it should not decide alone. The owner has been asked.",
    "",
    ...o.findings.flatMap((f) => findingLines(f, o.redact)),
    "",
    escalateMarker(o.reviewId),
  ].join("\n");
}
