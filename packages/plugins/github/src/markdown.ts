// Everything polvo posts on GitHub is built here (contract §5). The host builds the structure
// (headings, the meta rows, separators, tables, `<details>`); agent-sourced text is redacted, then
// goes through one of two sanitizers. `agentMarkdown` (a finding's body, fix and decision, a
// review's summary) is an allowlist: it keeps emphasis, inline code, lists, tables, block quotes and
// fenced code in a plain language (`mermaid` too), and makes inert everything that acts on GitHub:
// no @mention or issue reference outside code, no link, image or autolink (a URL becomes inline
// code), no HTML, no `suggestion` fence, no heading above the host's, and no unclosed fence that
// would swallow what the host writes after it. `toGithubMarkdown` (and `inlineText`) escape every
// markdown character, for text that is never markdown: the owner's in-app answers, host messages.
// The visible text never names the product (#234): reviewing says `[auto-review]`, fixing, syncing
// and waiting on CI say `[auto-fix]`. Only the hidden `<!-- polvo:… -->` markers keep the name:
// they are how the plugin finds its own comments.
import type { GithubFinding, GithubFindings } from "@polvo/shared";

import type { CheckResult, CheckRow } from "./checks.js";
import { runTrailer } from "./mark.js";

const ZWSP = "​";
// No letter or digit before it: `\b` would miss `_https://…`, which GitHub autolinks. A `|` ends
// it: in a table GitHub splits cells on it before it reads code, so it stays text and is escaped there.
const URL_RE = /(?<![A-Za-z0-9])https?:\/\/[^\s<>"'`|]+/gi;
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

// ── agent markdown: the allowlist ───────────────────────────────────────────

/** A fence's info string GitHub renders as a language: a plain name. `suggestion` never is one. */
const FENCE_LANG = /^[a-z0-9][a-z0-9_+-]{0,30}$/i;
/** A fence line at any indentation (CommonMark allows 0 to 3; more is rewritten too): indent, run, rest. */
const FENCE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
/** An ATX heading, after any block quote or list markers: its text becomes bold. */
const HEADING = /^((?:[ \t]*(?:>|[-*+]|\d{1,9}[.)])(?=[ \t]|$))*[ \t]*)#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
/** A setext underline (`===`, `---`), which would make the line above it a heading. */
const SETEXT = /^((?:[ \t]*>)*[ \t]*)([=-][=\- \t]*)$/;
const WWW_RE = /(?<![A-Za-z0-9])www\.[^\s<>"'`|]+/gi;

/** A hidden marker starts `<!--`: agent text never carries one, in text or in code. */
const noMarker = (s: string) => s.replace(/<!--/g, `<!-${ZWSP}-`);

/**
 * `a` then `b`, with a zero-width space between them where a backtick ends `a` and one starts `b`:
 * touching runs would merge into one GitHub reads differently (a URL's code next to a code span),
 * leaving both unpartnered and what is between them live text.
 */
const glue = (a: string, b: string) => (a.endsWith("`") && b.startsWith("`") ? a + ZWSP + b : a + b);

/** A URL without the trailing punctuation GitHub leaves out of a link, and an unbalanced `)`. */
function urlEnd(url: string): string {
  let u = url.replace(/[.,:;!?*_~'"]+$/, "");
  while (u.endsWith(")") && u.split(")").length > u.split("(").length) u = u.slice(0, -1).replace(/[.,:;!?*_~'"]+$/, "");
  return u;
}

/**
 * Text outside code: a backslash is literal, and what would link, mention or open HTML is inert.
 * `pipes`: a table cell the host built, where a `|` would end the cell.
 */
function plainSegment(text: string, pipes = false): string {
  const esc = (s: string) =>
    s
      .replace(/\\/g, "\\\\")
      .replace(/&/g, "&amp;")
      .replace(/[<[\]]/g, (c) => `\\${c}`)
      .replace(/@/g, `@${ZWSP}`)
      .replace(/#(?=\d)/g, `#${ZWSP}`)
      .replace(/\b(GH)-(?=\d)/gi, `$1-${ZWSP}`)
      .replace(/\|/g, pipes ? "\\|" : "|")
      // A tilde run of 3 opens a fence after a quote or list marker too: escaped tilde by tilde (no `~~` left to strike through), like a lone backtick run.
      .replace(/~{3,}/g, (r) => r.replace(/~/g, "\\~"));
  const urls = [...text.matchAll(URL_RE), ...text.matchAll(WWW_RE)].sort((a, b) => a.index - b.index);
  let out = "";
  let at = 0;
  for (const m of urls) {
    if (m.index < at) continue; // inside a URL already taken
    const url = urlEnd(m[0]);
    out = glue(out + esc(text.slice(at, m.index)), codeUrl(url));
    at = m.index + url.length;
  }
  return out + esc(text.slice(at));
}

/** The length of the backtick run at `i`. */
function runAt(line: string, i: number): number {
  let n = 0;
  while (line[i + n] === "`") n++;
  return n;
}

/**
 * One line of inline markdown. Code spans are matched as CommonMark does (a run of n backticks to
 * the next run of exactly n), within the line; a run with no partner is escaped, so GitHub sees the
 * same spans and links nothing in them. A `|` inside code is always escaped: GitHub splits a table's
 * cells before it reads code spans, and a table can sit in a quote or a list. `cell`: a table cell
 * the host built, where every `|` is escaped.
 */
function inlineLine(line: string, cell = false): string {
  let out = "";
  let from = 0;
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      i++;
      continue;
    }
    const n = runAt(line, i);
    let close = -1;
    for (let j = i + n; j < line.length; ) {
      const k = runAt(line, j);
      if (k === n) {
        close = j;
        break;
      }
      j += k || 1;
    }
    out = glue(out, plainSegment(line.slice(from, i), cell));
    if (close < 0) out = glue(out, "\\`".repeat(n));
    else {
      const inner = noMarker(line.slice(i + n, close));
      // Always escaped: a table can sit in a quote or a list, and GitHub splits its cells first.
      out = glue(out, "`".repeat(n) + inner.replace(/\|/g, "\\|") + "`".repeat(n));
    }
    i = close < 0 ? i + n : close + n;
    from = i;
  }
  return glue(out, plainSegment(line.slice(from), cell));
}

/** One line outside a fence: a heading made bold, a setext underline made text, then inline. */
function blockLine(line: string): string {
  const h = HEADING.exec(line);
  if (h) return h[2]?.trim() ? `${h[1]}**${inlineLine(h[2].trim())}**` : h[1]!.trimEnd();
  const s = SETEXT.exec(line);
  if (s) return `${s[1]}\\${s[2]}`;
  return inlineLine(line);
}

/**
 * Agent text as safe GitHub markdown (contract §5): see the header. `max` caps the input's length.
 * Pass already-redacted text: this does not know the space's secrets. The result is a block: the
 * host puts a blank line before and after it.
 */
export function agentMarkdown(text: string, max = 4000): string {
  const lines = clean(text).slice(0, max).split("\n");
  const out: string[] = [];
  let fence: { run: string; indent: number } | null = null;
  let block: string[] = [];
  const flush = () => {
    out.push(...block.map(blockLine));
    block = [];
  };
  for (const line of lines) {
    if (fence) {
      const c = fence.run[0]!;
      const end = new RegExp(`^[ \\t]*\\${c}{${fence.run.length},}[ \\t]*$`);
      if (end.test(line)) {
        out.push(fence.run);
        fence = null;
      } else out.push(noMarker(line.replace(new RegExp(`^ {0,${fence.indent}}`), "")));
      continue;
    }
    const f = FENCE.exec(line);
    // A backtick fence's info string has no backtick, or it is inline code (CommonMark).
    if (f && !(f[2]![0] === "`" && f[3]!.includes("`"))) {
      flush();
      const lang = f[3]!.trim().split(/\s+/)[0] ?? "";
      const safe = !lang || (FENCE_LANG.test(lang) && lang.toLowerCase() !== "suggestion") ? lang : "text";
      fence = { run: f[2]!, indent: f[1]!.replace(/\t/g, "    ").length };
      out.push(`${f[2]}${safe}`);
      continue;
    }
    if (!line.trim()) {
      flush();
      out.push("");
    } else block.push(line);
  }
  flush();
  if (fence) out.push(fence.run);
  return noMarker(out.join("\n")).trim();
}

/**
 * One line of agent text as inline markdown, for a heading, a list item or a table cell (`table`).
 * What would open a block at the start of a list item (a heading, a quote) is escaped; a tilde fence
 * already is (`plainSegment`).
 */
export const agentInline = (text: string, max = 200, o: { table?: boolean } = {}): string =>
  noMarker(
    inlineLine(clean(text).replace(/\s+/g, " ").trim().slice(0, max), o.table ?? false).replace(
      /^(#{1,6}(?= |$)|>)/,
      "\\$1",
    ),
  );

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
const ICON = { minor: "🟡", major: "🟠", needs_human: "🔴" } as const;

/**
 * A host or owner value shown as inline code: no backticks inside, one line, and no hidden marker
 * (a finding's path is the agent's, and the schema lets `<!-- polvo:… -->` through).
 */
export const code = (text: string, max = 200) => `\`${noMarker(clean(text).replace(/[`\n]/g, " ").slice(0, max))}\``;

/** Where a finding points, `path:line` as inline code, or "". */
const where = (f: GithubFinding): string => (f.path ? code(`${f.path}${f.line ? `:${f.line}` : ""}`, 400) : "");

/** The meta row under a finding's heading: severity, category and where. */
const metaRow = (f: GithubFinding, o: { where?: boolean } = {}) =>
  [`**${SEVERITY[f.severity]}**`, f.category, ...(o.where === false || !f.path ? [] : [where(f)])].join(" · ");

/** A `major` finding's decision (version 2), or null. */
const decisionOf = (f: GithubFinding): string | null => ("decision" in f ? f.decision : null);

/** A question's options (version 2 `needs_human`), each one line, the recommended one marked. */
function optionLines(f: GithubFinding, redact: (s: string) => string): string[] {
  if (!("question" in f) || !f.question || !f.options) return [];
  return [
    `**${agentInline(redact(f.question), 300)}**`,
    "",
    ...f.options.map((o) => `- ${agentInline(redact(o), 200)}${o === f.recommended ? " · recommended" : ""}`),
  ];
}

/**
 * One finding as its own block: a heading with its severity's mark and title, the meta row, the
 * explanation, then the suggested fix, the decision and a question's options under labels of their
 * own. `where: false`: an inline comment, already on its line.
 */
function findingBlock(
  f: GithubFinding,
  redact: (s: string) => string,
  o: { decision?: boolean; where?: boolean } = {},
): string[] {
  const decision = o.decision === false ? null : decisionOf(f);
  const options = optionLines(f, redact);
  return [
    `#### ${ICON[f.severity]} ${agentInline(redact(f.title), 120)}`,
    "",
    metaRow(f, o),
    "",
    agentMarkdown(redact(f.body), 2000),
    ...(f.fix ? ["", "**Suggested fix**", "", agentMarkdown(redact(f.fix), 1000)] : []),
    ...(decision ? ["", "**Decision**", "", agentMarkdown(redact(decision), 500)] : []),
    ...(options.length ? ["", ...options] : []),
  ];
}

/** Findings one after the other, a rule between them. */
const findingBlocks = (list: GithubFinding[], redact: (s: string) => string, o: { decision?: boolean } = {}) =>
  list.flatMap((f, i) => [...(i ? ["", "---", ""] : []), ...findingBlock(f, redact, o)]);

export interface BuiltReview {
  body: string;
  comments: { path: string; line: number; side: "RIGHT"; body: string }[];
}

/**
 * One COMMENT review: inline comments for findings whose path and line are in the diff, the rest
 * in the body, which ends with the run's marker. The body opens with the summary and the counts,
 * then each finding in the body as its own block, the questions first. Version 2 adds `major`
 * findings, their count and each one's decision, and a question's options with the recommended
 * one marked. `questionsApart`: the questions get threads of their own (`buildQuestion`), so the
 * body only lists them.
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
    else if (f.path && f.line && diff.get(f.path)?.has(f.line))
      inline.push({ path: f.path, line: f.line, side: "RIGHT", body: findingBlock(f, redact, { where: false }).join("\n") });
    else rest.push(f);
  }
  const counts = (s: GithubFinding["severity"]) => `${ICON[s]} ${SEVERITY[s]}: ${findings.findings.filter((f) => f.severity === s).length}`;
  const total = findings.findings.length;
  const parts = [
    "### [auto-review]",
    "",
    findings.summary ? agentMarkdown(redact(findings.summary), 1500) : "No summary.",
    "",
    `**${total} finding${total === 1 ? "" : "s"}** · ${(findings.version === 2 ? (["major", "minor", "needs_human"] as const) : (["minor", "needs_human"] as const)).map(counts).join(" · ")}`,
    ...(inline.length && rest.length
      ? ["", `_${inline.length === 1 ? "One is a note" : `${inline.length} are notes`} on the changed lines; the rest are below._`]
      : []),
  ];
  const ordered = (["needs_human", "major", "minor"] as const).flatMap((sev) => rest.filter((f) => f.severity === sev));
  if (o.questionsApart && ordered.some((f) => f.severity === "needs_human"))
    parts.push("", `> Each question has its own thread on this pull request. ${HOW_TO_ANSWER}`);
  if (ordered.length) parts.push("", "---", "", ...findingBlocks(ordered, redact));
  parts.push("", "---", "", "_Posted by an automated reviewer. Its findings are an agent's reading, not a verdict._", reviewMarker(o.ledgerId));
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
    `#### ${ICON[f.severity]} Question for you: ${agentInline(o.redact(f.title), 120)}`,
    "",
    metaRow(f, { where: !o.wholePr }),
    "",
    agentMarkdown(o.redact(f.body), 2000),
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

/** The findings as a table, the word with the mark: the marks differ only by colour. */
const findingTable = (findings: GithubFinding[], redact: (s: string) => string) => [
  "| Severity | Finding | Where |",
  "| --- | --- | --- |",
  ...findings.map((f) => `| ${ICON[f.severity]} ${SEVERITY[f.severity]} | ${agentInline(redact(f.title), 120, { table: true })} | ${f.path ? where(f).replace(/\|/g, "\\|") : "the whole pull request"} |`),
];

/**
 * A fix PR into a head the loop may not push to (#226): its branch, and why in words
 * (`HOLD_WORDS`: "a version branch").
 */
export interface FixInto {
  branch: string;
  held: string;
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
  /** The PR's head is one the loop may not push to: this fix PR goes into it instead. */
  into?: FixInto;
  /** Files the fix changed that the pull request's own diff does not touch (#335): named, not held. */
  outside?: string[];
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
    return d ? [`- ${agentInline(o.redact(f.title), 120)}: ${agentInline(o.redact(d), 500)}`] : [];
  });
  const blocks = findingBlocks(o.findings, o.redact, { decision: false });
  return [
    "### [auto-fix]",
    "",
    o.landed
      ? `[auto-fix] added ${code(o.landed.sha.slice(0, 12))} to ${code(o.landed.branch)}${o.landed.opened ? ", a branch it opened," : ""} ${o.checks.kind === "ci" ? "for GitHub CI to check" : "after its checks passed"}. It fixes ${from}.`
      : o.stopped
        ? `[auto-fix] made a fix for ${from} and stopped. Stopped: ${toGithubMarkdown(o.stopped, 1500).replace(/\n/g, " ")} Nothing was pushed. Re-run it, or push a fix.`
        : o.into
          ? `Fixes ${from}. This pull request goes into ${code(o.into.branch)}, the branch of #${o.prNumber}, which is ${o.into.held}: [auto-fix] does not push to it. Merging this adds the fix there.`
          : `Fixes ${from}. This pull request goes into the branch of #${o.prNumber}: merging it adds the fix there.`,
    "",
    ...findingTable(o.findings, o.redact),
    "",
    // One finding reads in place; more fold away under the table, which already says what they are.
    ...(n > 1 ? ["<details>", "<summary>What each finding said, and the suggested fix</summary>", "", ...blocks, "", "</details>"] : blocks),
    ...(decisions.length ? ["", "**Decisions**", ...decisions] : []),
    ...(o.outside?.length ? ["", outsideSentence(o.outside, o.redact)] : []),
    "",
    "**Checks**",
    ...checks,
    "",
    o.stopped ? "_Made by an automated fixer._" : "_Made by an automated fixer. Review it like any other change._",
    o.stopped ? stoppedMarker(o.ledgerId) : fixMarker(o.ledgerId),
  ].join("\n");
}

/** The fix touched files the pull request's own diff does not (#335): paths only, for the owner to look at. */
const outsideSentence = (files: string[], redact: (s: string) => string) =>
  `**Also changed outside this PR:** ${files.slice(0, 20).map((f) => code(redact(f), 300)).join(", ")}${files.length > 20 ? ` and ${files.length - 20} more` : ""}. These files are not in this pull request's own diff (for example, they belong to another open pull request this branch is stacked on).`;

/**
 * The reply on the reviewed PR that links its fix PR. `into` (#226): the PR's head is one the loop
 * may not push to, so the reply says so and lists the findings the fix PR takes.
 */
export const buildFixReply = (o: {
  fixPrNumber: number | null;
  draft: boolean;
  ledgerId: string;
  into?: FixInto & { findings: GithubFinding[]; redact: (s: string) => string };
}) =>
  (o.into
    ? [
        "### [auto-fix]",
        "",
        `[auto-fix] does not push to ${code(o.into.branch)}, this pull request's branch: it is ${o.into.held}. ${
          o.fixPrNumber
            ? `It opened #${o.fixPrNumber}${o.draft ? " as a draft" : ""} into ${code(o.into.branch)} with the fixes for this review's findings. Merging it adds them to this pull request.`
            : `It pushed the fixes for this review's findings to a branch, but the pull request into ${code(o.into.branch)} could not be opened.`
        }`,
        "",
        ...findingTable(o.into.findings, o.into.redact),
        "",
      ]
    : [
        o.fixPrNumber
          ? `[auto-fix] opened #${o.fixPrNumber}${o.draft ? " as a draft" : ""} with fixes for this review's findings.`
          : "[auto-fix] pushed fixes for this review's findings to a branch; the pull request could not be opened.",
        "",
      ]
  )
    .concat(fixMarker(o.ledgerId))
    .join("\n");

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
    ...findingBlocks(o.findings, o.redact),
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
    ...findingBlocks(o.findings, o.redact),
    "",
    escalateMarker(o.reviewId),
  ].join("\n");
}
