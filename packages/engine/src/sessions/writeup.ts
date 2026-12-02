// Writeups (office plan, decisions 11-15): the commit message, branch name and pull request text of
// a chat's work. The chat's own agent writes the prose in one short resumed run that answers in
// JSON (`runs.ask`, the same path as `runs.summarize`), because it knows what it changed and why:
// on a fork of its conversation where the harness can fork, else in the conversation itself.
// The host keeps the structure: it validates every field, composes the PR body's sections itself
// and falls back to a plain writeup built from the changed files. The chat reply is never used:
// polvo-bot#1 was committed with "Quill's part is done, but Scout's part was refused…".
//
// Everything here is data from a model. It never reaches a shell: git gets it as arguments,
// GitHub as a JSON body. It is redacted before it is stored or sent.
import { z } from "zod";

import type { Logger, SpaceRef } from "@polvo/kernel";
import { slugify } from "@polvo/workspaces";

import { EngineError } from "../core/errors.js";
import type { SecretRedactor } from "../redact/index.js";

/** What the writer is told about the work. File paths only, no contents. */
export interface WriteupFacts {
  /** `commit`: "Keep" is saving uncommitted files. `pr`: the branch is going out for review. */
  kind: "commit" | "pr";
  files: string[];
  baseBranch: string | null;
  chatTitle: string;
  agentName: string;
}

export interface Writeup {
  commit: { subject: string; body: string };
  /** A kebab slug, without the `polvo/` prefix. */
  branch: string;
  prTitle: string;
  /** What the change is and what it is for, two or three sentences. */
  summary: string;
  /** Technical context for a reviewer. May be "". */
  context: string;
  /** Commands the agent says it ran. Its own account, not checked by polvo. */
  testsRun: string[];
  /** False: the plain fallback from the changed files. */
  fromAgent: boolean;
  /**
   * Set (to the harness's name) when the ask changed files in the folder and polvo could not put
   * them back (`AskFolderLeft`): the owner's Keep or pull request refuses (`folderLeftRefusal`).
   */
  folderLeft?: string;
}

/**
 * What a guarded ask (`guard: "folder-unchanged"`) gives when it changed files in its folder and
 * polvo could not put them back or could not tell: the restore failed, too many paths, a nested
 * repository, or the ask did not stop. The folder is left as it is; the guard's copy of the files
 * before is kept, and a server warning names it.
 */
export interface AskFolderLeft {
  folderLeft: true;
  /** The harness's name, for the owner's line. */
  harness: string;
}

/** `EngineError.detail.reason` of a Keep or pull request refused after an `AskFolderLeft`. */
export const FOLDER_LEFT_REFUSAL = "folder_left";

/**
 * The refusal of the Keep (`commit`) or the owner's pull request (`pr`) whose writeup ask changed
 * files polvo could not put back: nothing is committed or sent on that attempt. The next attempt
 * asks again behind a fresh guard, so it goes ahead once the owner has looked.
 */
export function folderLeftRefusal(harness: string, kind: "commit" | "pr"): EngineError {
  return new EngineError(
    "refused",
    `${harness} changed files while writing the description and polvo could not put them back. Look at the changes before ${kind === "commit" ? "keeping them" : "opening the pull request"}.`,
    { reason: FOLDER_LEFT_REFUSAL },
  );
}

/** The audit action of a recorded check result; its target is the session id. */
export const CHECKS_AUDIT_ACTION = "session.checks";

/** The folder check the PR's tip had (`run_checks`), from the audit log. */
export interface ChecksNote {
  result: "passed" | "failed" | "not_run";
  sha: string | null;
  /** The check ran with uncommitted changes on top of `sha`. */
  dirty: boolean;
  detail: string;
}

export const SUBJECT_MAX = 72;
export const BRANCH_SLUG_MAX = 40;
const TITLE_MAX = 100;
const COMMIT_BODY_MAX = 2_000;
const SUMMARY_MAX = 800;
const CONTEXT_MAX = 2_000;
const TESTS_MAX = 8;
const TEST_LINE_MAX = 160;
const FILES_IN_PROMPT = 60;
const FILES_IN_BODY = 30;
/** The PR body GitHub gets is far below its own limit; a writeup is a summary, not a log. */
export const PR_BODY_MAX = 12_000;

const COMMIT_TYPES = [
  "feat",
  "fix",
  "docs",
  "style",
  "refactor",
  "perf",
  "test",
  "build",
  "ci",
  "chore",
  "revert",
];
/** `type(scope)!: description`, Conventional Commits 1.0, lowercase type, a non-empty description. */
const CONVENTIONAL_RE = new RegExp(
  `^(${COMMIT_TYPES.join("|")})(\\([a-z0-9][a-z0-9._/-]*\\))?!?: \\S.*$`,
);

// --- cleaning ------------------------------------------------------------------------------------

/**
 * C0 and C1 controls, zero-width marks and joiners, bidi embeddings and isolates, the byte order
 * mark, and the other characters that draw nothing: the soft hyphen, the word joiner and the
 * invisible operators, the Hangul fillers, the Mongolian vowel separator, variation selectors and
 * tag characters. Any of them can split a secret so a redactor misses it, or hide text.
 */
const isInvisible = (c: number) =>
  c < 0x20 ||
  (c >= 0x7f && c <= 0x9f) ||
  c === 0xad ||
  c === 0x34f ||
  c === 0x61c ||
  c === 0x115f ||
  c === 0x1160 ||
  c === 0x17b4 ||
  c === 0x17b5 ||
  (c >= 0x180b && c <= 0x180f) ||
  (c >= 0x200b && c <= 0x200f) ||
  (c >= 0x202a && c <= 0x202e) ||
  (c >= 0x2060 && c <= 0x206f) ||
  c === 0x3164 ||
  (c >= 0xfe00 && c <= 0xfe0f) ||
  c === 0xfeff ||
  c === 0xffa0 ||
  (c >= 0xfff0 && c <= 0xfffb) ||
  (c >= 0xe0000 && c <= 0xe0fff);

/** Removes control and invisible characters; a tab becomes a space, a newline stays only when `lines`. */
export function stripControl(text: string, lines = false): string {
  let out = "";
  for (const ch of text.replace(/\r\n?/g, "\n")) {
    if (ch === "\n") out += lines ? "\n" : " ";
    else if (ch === "\t") out += " ";
    else if (!isInvisible(ch.codePointAt(0)!)) out += ch;
  }
  return out;
}

const oneLine = (s: string) => stripControl(s).replace(/\s+/g, " ").trim();
const paragraph = (s: string) =>
  stripControl(s, true)
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** Cuts at a word boundary when one is near, with an ellipsis. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max - 1);
  const space = head.lastIndexOf(" ");
  return `${space > max * 0.6 ? head.slice(0, space) : head}…`;
}

/**
 * An answer opener at the very start: "Sure,", "Done!", "OK.", "Here's", "I've", "I'll", "Let me",
 * "You can". A bare word ("Done", "No", "Sure") counts only when punctuation or the end follows
 * it, so "Done button now saves drafts" and "No-op when the cache is cold" are not openers.
 */
const OPENER_RE =
  /^(?:(?:sure|ok(?:ay)?|done|all set|great|yes|no|thanks|got it)(?:\s*[.!,:;]|\s*$)|(?:here(?:'s| is| are)|i(?:'ve|'m|'ll|'d| have| am| will| did)|let me|you can)(?![A-Za-z]))/i;

/**
 * The first person as a word: "I'm", "I've", "I'll", "I'd" anywhere, and "I" followed by a
 * lowercase word at the start, after punctuation, or after a lowercase word ("so I added"). Not
 * "I/O", "I18N", "Part I of the guide".
 */
const FIRST_PERSON_I_RE =
  /(?:(?<![A-Za-z0-9'/.-])I'(?:m|ve|ll|d)(?![A-Za-z]))|(?:(?:^|[.!?:;,]\s+|\b[a-z]+\s+)I\s+[a-z])/;

/** "me", "my", "mine" as whole words: not "remember-me", "/me", "my-lib", "me.json". */
const ME_RE = /(?<![\w/.-])(?:me|my|mine)(?![\w/.-])/i;
/** The second person and "we", for the commit subject only (a summary may say "lets you filter"). */
const YOU_RE = /(?<![\w/.-])(?:you|your|you're|you've|we've|we're)(?![\w/.-])/i;

/**
 * Text that talks to someone instead of describing a change: an answer opener at the start, or the
 * first person ("I changed", "my", "me"). Used on the PR title, summary, context and commit body.
 * "you" is fine there: it is the user of the software ("lets you filter runs by agent").
 */
export function looksLikeReply(text: string): boolean {
  const t = text.trim();
  return OPENER_RE.test(t) || FIRST_PERSON_I_RE.test(t) || ME_RE.test(t);
}

/**
 * The strict check, for the commit subject: the description after `type(scope):` is checked like
 * `looksLikeReply`, and the second person is refused too. A subject never talks to anyone.
 */
export function subjectLooksLikeReply(subject: string): boolean {
  const description = subject.replace(/^[a-z]+(\([^)]*\))?!?:\s*/, "");
  return looksLikeReply(description) || looksLikeReply(subject) || YOU_RE.test(description);
}

/** True for `type(scope): description` within the subject limit, and not a reply. */
export function isCommitSubject(s: string): boolean {
  return s.length <= SUBJECT_MAX && CONVENTIONAL_RE.test(s) && !subjectLooksLikeReply(s);
}

// --- defusing what goes to GitHub and git ----------------------------------------------------------
//
// The writeup is the agent's words, and the agent may have read hostile text earlier in the chat.
// On GitHub, Markdown can ping people (`@name`, `@org/team`), close issues when the PR merges
// (`Fixes #12`, `Closes org/repo#3`; from a commit body too, on the default branch), add
// co-authors (`Co-authored-by:` trailers, also in a squash commit made from the PR body), hide
// text (`<!-- -->`, raw HTML) and load images from anywhere (a beacon fetched by every viewer).
// None of that is ever what a writeup is for, so it is taken out or made inert. Code spans and
// fenced code blocks are left alone: GitHub neither pings nor links inside them.

/** Trailers that credit or sign for someone. Dropped on any line, in a commit and in a PR body. */
const CREDIT_TRAILER_RE =
  /^[ \t]*(?:co-authored-by|signed-off-by|reviewed-by|acked-by|tested-by|reported-by|helped-by|suggested-by|on-behalf-of)[ \t]*:.*$/gim;
/** An issue reference GitHub links: `#12`, `GH-12`, `owner/repo#12`, or an issue or PR URL. */
const ISSUE_REF =
  "(?:[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+#\\d+|#\\d+|GH-\\d+|https?:\\/\\/github\\.com\\/[^\\s/]+\\/[^\\s/]+\\/(?:issues|pull)\\/\\d+)";
/** A closing keyword, then one reference or a list of them ("Fixes #1, #2 and #3"). */
const CLOSING_RE = new RegExp(
  `\\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)(\\s*:?\\s+)(${ISSUE_REF}(?:\\s*(?:,|and|&)\\s*${ISSUE_REF})*)`,
  "gi",
);
const ONE_REF_RE = new RegExp(ISSUE_REF, "gi");
/** `@user` or `@org/team`, not an e-mail address (`a@b.c`) or a scoped package in code. */
const MENTION_RE =
  /(^|[^A-Za-z0-9_`/.@-])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\/[A-Za-z0-9_.-]+)?)/g;

/** Applies `fn` to the prose only: fenced code blocks and inline code spans are kept as they are. */
function inProse(text: string, fn: (prose: string) => string): string {
  const out: string[] = [];
  let prose: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (prose.length) out.push(inlineProse(prose.join("\n"), fn));
    prose = [];
  };
  for (const line of text.split("\n")) {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out.push(line);
      if (open && open[1]!.startsWith(fence)) fence = null;
    } else if (open) {
      flush();
      fence = open[1]!;
      out.push(line);
    } else prose.push(line);
  }
  flush();
  return out.join("\n");
}

function inlineProse(text: string, fn: (prose: string) => string): string {
  const code = /(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
  let out = "";
  let at = 0;
  for (const m of text.matchAll(code)) {
    out += fn(text.slice(at, m.index)) + m[0];
    at = m.index + m[0].length;
  }
  return out + fn(text.slice(at));
}

/**
 * A `<` that GitHub's Markdown would read as the start of raw HTML (a tag, a closing tag, a
 * declaration or a processing instruction), with the backslashes before it. An odd number of
 * backslashes already escapes it.
 */
const HTML_OPEN_RE = /(\\*)<(?=[A-Za-z/!?])/g;

/** `<` escaped where it would open raw HTML: `<agent name>` stays text, `\<agent name>`. Idempotent. */
const escapeHtml = (text: string) =>
  text.replace(HTML_OPEN_RE, (m, slashes: string) => (slashes.length % 2 ? m : `${slashes}\\<`));

function defuseProse(text: string, plain: boolean): string {
  const out = text
    // Images become their alt text; links become their text (no external target, no beacon).
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/!?\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/^ {0,3}\[[^\]]+\]:[ \t]*\S.*$/gm, "")
    .replace(/<((?:https?|mailto):[^>\s]+)>/gi, "$1")
    .replace(
      CLOSING_RE,
      (_m, word: string, gap: string, refs: string) =>
        `${word}${gap}${refs.replace(ONE_REF_RE, (r) => `\`${r}\``)}`,
    )
    .replace(MENTION_RE, (_m, before: string, name: string) => `${before}\`@${name}\``);
  // Raw HTML is escaped, never dropped: the words in angle brackets are the writer's text
  // ("named <agent name>"). Plain text (a title, a commit message) renders no HTML.
  return plain ? out : escapeHtml(out);
}

/**
 * Model text made safe for GitHub and git: no mentions that ping, no closing keywords that close,
 * no credit trailers, no HTML comments, no images or link targets, and raw HTML escaped so it
 * shows as text. `plain`: the text is shown as plain text (a pull request title, a commit
 * message), never as Markdown, so angle brackets are left as written. Idempotent.
 */
export function defuse(text: string, o: { plain?: boolean } = {}): string {
  const noComments = text.replace(/<!--[\s\S]*?(?:-->|$)/g, "").replace(CREDIT_TRAILER_RE, "");
  return inProse(noComments, (prose) => defuseProse(prose, o.plain ?? false))
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A `Key: value` line, the shape git reads as a trailer at the end of a commit message. */
const TRAILER_LINE_RE = /^[A-Za-z][A-Za-z0-9-]*:[ \t]+\S/;

/** The commit body, defused, without a trailing block of trailer-shaped lines (repeatedly). */
export function defuseCommitBody(body: string): string {
  const paragraphs = defuse(body, { plain: true }).split(/\n{2,}/);
  while (paragraphs.length) {
    const lines = paragraphs[paragraphs.length - 1]!.split("\n").filter((l) => l.trim());
    if (lines.length && lines.every((l) => TRAILER_LINE_RE.test(l))) paragraphs.pop();
    else break;
  }
  return paragraphs.join("\n\n").trim();
}

// --- the agent's answer ---------------------------------------------------------------------------

const answerSchema = z.object({
  commit: z.object({
    subject: z.string(),
    body: z.string().optional().nullable(),
  }),
  branch: z.string(),
  prTitle: z.string(),
  summary: z.string(),
  context: z.string().optional().nullable(),
  testsRun: z.array(z.string()).optional().nullable(),
});

/** The first `{` to the last `}`: tolerates a code fence or a stray sentence around the JSON. */
function jsonOf(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    // ignore: the model's answer is not JSON; the caller falls back to the plain writeup
    return null;
  }
}

/** The branch slug: kebab `[a-z0-9-]`, at most 40 characters, any `polvo/` or `agent/` prefix dropped. */
export function branchSlug(raw: string): string | null {
  const bare = raw.trim().replace(/^(refs\/heads\/)?(polvo|agent)\//i, "");
  const slug = slugify(bare, BRANCH_SLUG_MAX);
  return slug === "task" && !/task/i.test(bare) ? null : slug;
}

/**
 * The agent's JSON answer as a writeup, or null when anything that matters is off: not JSON, a
 * subject that is not a Conventional Commit (or reads as a reply), an empty or reply-like title or
 * summary. Optional parts that read as a reply are dropped instead.
 */
export function parseWriteup(
  text: string | null,
  redact: (s: string) => string = (s) => s,
): Writeup | null {
  if (!text) return null;
  const parsed = answerSchema.safeParse(jsonOf(text));
  if (!parsed.success) return null;
  // The branch name is slugged here, so it is redacted first: a masked secret slugs to nothing.
  const a = { ...parsed.data, branch: redact(parsed.data.branch) };
  const subject = oneLine(a.commit.subject);
  if (!isCommitSubject(subject)) return null;
  // Each text redacted whole before its cut: a cut first can split a secret past matching
  // (`cleaned` redacts again, after).
  const prTitle = cut(oneLine(redact(a.prTitle)), TITLE_MAX);
  if (!prTitle || looksLikeReply(prTitle)) return null;
  const summary = cut(paragraph(redact(a.summary)), SUMMARY_MAX);
  if (!summary || looksLikeReply(summary)) return null;
  const body = cut(paragraph(redact(a.commit.body ?? "")), COMMIT_BODY_MAX);
  const context = cut(paragraph(redact(a.context ?? "")), CONTEXT_MAX);
  const testsRun = (a.testsRun ?? [])
    .map((t) => cut(oneLine(redact(t)), TEST_LINE_MAX))
    .filter(Boolean)
    .slice(0, TESTS_MAX);
  const branch = branchSlug(a.branch) ?? branchSlug(subject.replace(/^[^:]*:\s*/, "")) ?? "changes";
  return {
    commit: { subject, body: looksLikeReply(body) ? "" : body },
    branch,
    prTitle,
    summary,
    context: looksLikeReply(context) ? "" : context,
    testsRun,
    fromAgent: true,
  };
}

// --- the prompt -----------------------------------------------------------------------------------

export function writeupPrompt(f: WriteupFacts): string {
  const files = f.files.slice(0, FILES_IN_PROMPT);
  const more = f.files.length - files.length;
  return [
    f.kind === "commit"
      ? "The owner is saving the files you changed as a git commit."
      : `The owner is sending this branch for review as a pull request${f.baseBranch ? ` into ${f.baseBranch}` : ""}.`,
    "Write the commit message and the pull request text. They are read by reviewers in git and on GitHub, not by the owner in this chat:",
    "do not reply to the owner, do not say what you will do next, no first person, no greetings.",
    '"you" is fine when it means the user of the software ("lets you filter runs by agent").',
    "Plain text: no @mentions, no issue-closing keywords, no images, no HTML.",
    "",
    "Changed files:",
    ...(files.length ? files.map((p) => `- ${p}`) : ["- (none listed)"]),
    ...(more > 0 ? [`- and ${more} more`] : []),
    "",
    "Answer with one JSON object and nothing else:",
    "{",
    `  "commit": { "subject": "type(scope): what changed", "body": "why, wrapped at 72 columns (optional)" },`,
    `  "branch": "short-kebab-case-name",`,
    `  "prTitle": "a plain title of the change",`,
    `  "summary": "two or three sentences: what the change is and what it is for",`,
    `  "context": "what a reviewer should know: approach, trade-offs, risky spots (optional)",`,
    `  "testsRun": ["each command you ran to check the change, exactly as run"]`,
    "}",
    "",
    `Rules: subject is a Conventional Commit (${COMMIT_TYPES.join(", ")}), imperative, at most ${SUBJECT_MAX} characters.`,
    `branch: lowercase letters, digits and dashes, at most ${BRANCH_SLUG_MAX} characters.`,
    "testsRun: only commands you actually ran in this conversation; [] if none.",
    "Do not call tools. Do not change files.",
  ].join("\n");
}

// --- the fallback ---------------------------------------------------------------------------------

/** The fallback summary's last sentence when polvo got no answer: not asked, failed or too slow. */
export const FALLBACK_NO_ANSWER =
  "polvo got no description of this change from the agent, so it lists what changed.";
/** The fallback summary's last sentence when the agent's answer could not be used. */
export const FALLBACK_UNUSABLE =
  "The agent's description of this change could not be used, so polvo lists what changed.";

/** The deepest folder every path shares, "" when they share none. */
export function commonDir(files: string[]): string {
  if (files.length === 0) return "";
  const dirs = files.map((f) => f.split("/").slice(0, -1));
  const first = dirs[0]!;
  let n = 0;
  while (n < first.length && dirs.every((d) => d[n] === first[n])) n++;
  return first.slice(0, n).join("/");
}

/**
 * A plain writeup from the changed files only, for when the agent cannot be asked or its answer
 * failed validation. It says what changed where, never why: polvo does not guess. `unusable`: the
 * agent answered and the answer could not be used; otherwise polvo got no answer (not asked, or
 * the ask failed or timed out), and the summary does not blame the agent.
 */
export function fallbackWriteup(
  f: Pick<WriteupFacts, "files" | "chatTitle" | "agentName">,
  o: { unusable?: boolean } = {},
): Writeup {
  const files = f.files.map((p) => oneLine(p)).filter(Boolean);
  const n = files.length;
  const dir = commonDir(files);
  const what =
    n === 1
      ? `update ${files[0]!}`
      : n === 0
        ? "update files"
        : dir
          ? `update ${n} files in ${dir}`
          : `update ${n} files`;
  let subject = `chore: ${what}`;
  if (subject.length > SUBJECT_MAX) {
    const short = n === 1 ? `update ${files[0]!.split("/").pop()}` : `update ${n} files`;
    subject = cut(`chore: ${short}`, SUBJECT_MAX);
  }
  const listed = files.slice(0, FILES_IN_BODY);
  const list = [
    ...listed.map((p) => `- ${p}`),
    ...(n > listed.length ? [`- and ${n - listed.length} more`] : []),
  ].join("\n");
  const title = oneLine(f.chatTitle);
  const branch =
    (title ? branchSlug(title) : null) ??
    branchSlug(`update-${dir.split("/").pop() || "files"}`) ??
    "changes";
  const prTitle = cut(what.charAt(0).toUpperCase() + what.slice(1), TITLE_MAX);
  const from = title ? `the chat "${cut(title, 80)}"` : "a chat";
  return {
    commit: { subject, body: list ? `Files:\n${list}` : "" },
    branch,
    prTitle,
    summary: `Work from ${from} with ${f.agentName || "an agent"}: ${n === 1 ? "1 file" : `${n} files`} changed${dir ? ` in ${dir}` : ""}. ${o.unusable ? FALLBACK_UNUSABLE : FALLBACK_NO_ANSWER}`,
    context: list ? `Changed files:\n${list}` : "",
    testsRun: [],
    fromAgent: false,
  };
}

// --- the commit message and the PR body -----------------------------------------------------------

/** The commit message: subject and body defused (no mentions, closing keywords or trailers). */
export function commitMessageOf(w: Writeup): string {
  const subject = oneLine(defuse(w.commit.subject, { plain: true }));
  const body = defuseCommitBody(w.commit.body);
  return body ? `${subject}\n\n${body}` : subject;
}

function checksLine(checks: ChecksNote | null, tipSha: string): string {
  if (!checks || checks.result === "not_run") return "- Folder check: not run on this branch.";
  const at = checks.sha ? checks.sha.slice(0, 12) : "an unknown commit";
  const which =
    checks.sha !== tipSha
      ? `on an earlier commit (${at}), not on this one`
      : checks.dirty
        ? `on this commit (${at}) with uncommitted changes on top, so not exactly on what is pushed`
        : `on this commit (${at})`;
  return `- Folder check: ${checks.result} ${which}.${checks.detail ? ` ${oneLine(checks.detail)}` : ""}`;
}

/**
 * The PR body, in four parts the host lays out (decision 12): what and why, checks done (the
 * recorded folder check, and the agent's own account of what it ran, labelled as such), technical
 * context, and a footer naming the chat and agent. The agent's parts are defused; the headings
 * and the footer are the host's. `chatTitle` must come redacted.
 */
export function composePrBody(
  w: Writeup,
  o: { checks: ChecksNote | null; tipSha: string; chatTitle: string; agentName: string },
): string {
  const ran = w.testsRun.length
    ? [
        "- The agent reports running (its own account, not checked by polvo):",
        ...w.testsRun.map((t) => `  - \`${oneLine(t).replace(/`/g, "'")}\``),
      ]
    : w.fromAgent
      ? ["- The agent reports no commands of its own."]
      : // The plain fallback holds no account from the agent: nothing reported, not "none run".
        ["- Commands the agent ran: not reported."];
  const title = oneLine(defuse(o.chatTitle));
  const context = defuse(w.context);
  const body = [
    "## What and why",
    "",
    defuse(w.summary),
    "",
    "## Checks done",
    "",
    checksLine(o.checks, o.tipSha),
    ...ran,
    ...(context ? ["", "## Technical context", "", context] : []),
    "",
    "---",
    `Opened by polvo from the chat ${title ? `"${cut(title, 80)}"` : "(untitled)"} with ${oneLine(defuse(o.agentName)) || "an agent"}.${w.fromAgent ? "" : " The description was built from the file list."}`,
  ].join("\n");
  return cut(body, PR_BODY_MAX);
}

// --- the writer -----------------------------------------------------------------------------------

/** The writeup ask's cap, on a fork of the conversation or on the conversation itself. */
export const WRITEUP_ASK_TIMEOUT_MS = 90_000;

export interface WriteupDeps {
  /** Where a failed ask is logged. Absent: it is not. */
  log?: Logger;
  /**
   * `runs.ask`: one short run of the session's agent. `fork: "prefer"`: on a copy of its
   * conversation where the harness can fork, else in the conversation itself, and null (no run)
   * while a run holds the folder. `guard: "folder-unchanged"`: a harness that cannot run
   * read-only (Antigravity) is asked too, its folder compared before and after; `AskFolderLeft`
   * when it changed files polvo could not put back. Absent in setups without runs.
   */
  ask?: (
    space: SpaceRef,
    sessionId: string,
    o: {
      prompt: string;
      ref: string;
      fork?: boolean | "prefer";
      timeoutMs?: number;
      guard?: "folder-unchanged";
    },
  ) => Promise<string | null | AskFolderLeft>;
  redactor: SecretRedactor;
}

/**
 * Every text field redacted (a writeup is stored on an approval and sent to GitHub), then the
 * model's text defused for GitHub and git.
 */
function cleaned(w: Writeup, r: SecretRedactor): Writeup {
  return {
    ...w,
    commit: {
      subject: oneLine(defuse(r.redact(w.commit.subject), { plain: true })),
      body: defuseCommitBody(r.redact(w.commit.body)),
    },
    prTitle: oneLine(defuse(r.redact(w.prTitle), { plain: true })),
    summary: defuse(r.redact(w.summary)),
    context: defuse(r.redact(w.context)),
    testsRun: w.testsRun.map((t) => r.redact(t)),
  };
}

export function createWriteups(d: WriteupDeps) {
  const redact = (s: string) => d.redactor.redact(s);
  /** The chat title goes into the fallback branch name and the footer: redacted first. */
  const safeFacts = (facts: WriteupFacts): WriteupFacts => ({
    ...facts,
    chatTitle: redact(facts.chatTitle),
  });
  /**
   * The writeup of a session's work: the agent's answer when it can be asked and passes validation,
   * else the plain fallback. Never throws for a failed ask. An ask that changed files polvo could
   * not put back gives the plain writeup with `folderLeft` set.
   */
  async function writeup(space: SpaceRef, sessionId: string, raw: WriteupFacts): Promise<Writeup> {
    const facts = safeFacts(raw);
    let asked: string | null | AskFolderLeft = null;
    if (d.ask)
      asked = await d
        .ask(space, sessionId, {
          prompt: writeupPrompt(facts),
          ref: `writeup:${sessionId}`,
          // The conversation itself where the harness cannot fork (Codex, Cursor with resume): the
          // ask then stays in it as a turn, which the prompt is true for as well.
          fork: "prefer",
          // Antigravity, which cannot run read-only: asked with edit permission, every request
          // refused; an ask that changed the folder gives no answer and its files are put back.
          guard: "folder-unchanged",
          timeoutMs: WRITEUP_ASK_TIMEOUT_MS,
        })
        .catch((err: unknown) => {
          d.log?.warn({ err, sessionId }, "the writeup ask failed: the plain writeup is used");
          return null;
        });
    if (asked !== null && typeof asked === "object")
      return { ...plain(raw), folderLeft: asked.harness };
    const answer = asked;
    const w = parseWriteup(answer, redact) ?? fallbackWriteup(facts, { unusable: answer !== null });
    const clean = cleaned(w, d.redactor);
    // A redaction or a defused mention can break the subject's shape: the fallback then.
    return isCommitSubject(clean.commit.subject) && clean.prTitle && clean.summary
      ? clean
      : plain(raw, { unusable: answer !== null });
  }
  /** The plain writeup, redacted, without asking anyone. */
  const plain = (raw: WriteupFacts, o: { unusable?: boolean } = {}): Writeup =>
    cleaned(fallbackWriteup(safeFacts(raw), o), d.redactor);
  return { writeup, plain };
}

export type Writeups = ReturnType<typeof createWriteups>;
