// Writeups (office plan, decisions 11-15): the commit message, branch name and pull request text of
// a chat's work. The chat's own agent writes the prose in one short resumed run that answers in
// JSON (`runs.ask`, the same path as `runs.summarize`), because it knows what it changed and why.
// The host keeps the structure: it validates every field, composes the PR body's sections itself
// and falls back to a plain writeup built from the changed files. The chat reply is never used:
// polvo-bot#1 was committed with "Quill's part is done, but Scout's part was refused…".
//
// Everything here is data from a model. It never reaches a shell: git gets it as arguments,
// GitHub as a JSON body. It is redacted before it is stored or sent.
import { z } from "zod";

import type { SpaceRef } from "@polvo/kernel";
import { slugify } from "@polvo/workspaces";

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
}

/** The folder check the PR's tip had (`run_checks`), from the audit log. */
export interface ChecksNote {
  result: "passed" | "failed" | "not_run";
  sha: string | null;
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
/** How much of the PR body the approval card shows. */
export const CARD_BODY_CHARS = 300;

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

/** C0 and C1 controls, zero-width marks, bidi embeddings and isolates, the byte order mark. */
const isInvisible = (c: number) =>
  c < 0x20 ||
  (c >= 0x7f && c <= 0x9f) ||
  (c >= 0x200b && c <= 0x200f) ||
  (c >= 0x202a && c <= 0x202e) ||
  (c >= 0x2066 && c <= 0x2069) ||
  c === 0xfeff;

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
 * Text that talks to someone instead of describing a change: an answer opener ("Sure", "Done",
 * "Here's"), or the first or second person ("I", "me", "you"). A commit subject or a PR title like
 * that is a chat reply, not a writeup.
 */
export function looksLikeReply(text: string): boolean {
  const t = text.trim();
  if (/^(sure|ok(ay)?|done|all set|great|yes|no|here('s| is| are)|thanks|got it)\b/i.test(t))
    return true;
  if (/(^|[^A-Za-z'])I('m|'ve|'ll|'d)?(?![A-Za-z'])/.test(t)) return true;
  return /\b(me|my|mine|you|your|you're|you've|let me|we've|we're)\b/i.test(t);
}

/** True for `type(scope): description` within the subject limit, and not a reply. */
export function isCommitSubject(s: string): boolean {
  return s.length <= SUBJECT_MAX && CONVENTIONAL_RE.test(s) && !looksLikeReply(s);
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
export function parseWriteup(text: string | null): Writeup | null {
  if (!text) return null;
  const parsed = answerSchema.safeParse(jsonOf(text));
  if (!parsed.success) return null;
  const a = parsed.data;
  const subject = oneLine(a.commit.subject);
  if (!isCommitSubject(subject)) return null;
  const prTitle = cut(oneLine(a.prTitle), TITLE_MAX);
  if (!prTitle || looksLikeReply(prTitle)) return null;
  const summary = cut(paragraph(a.summary), SUMMARY_MAX);
  if (!summary || looksLikeReply(summary)) return null;
  const body = cut(paragraph(a.commit.body ?? ""), COMMIT_BODY_MAX);
  const context = cut(paragraph(a.context ?? ""), CONTEXT_MAX);
  const testsRun = (a.testsRun ?? [])
    .map((t) => cut(oneLine(t), TEST_LINE_MAX))
    .filter(Boolean)
    .slice(0, TESTS_MAX);
  const branch =
    branchSlug(a.branch) ?? branchSlug(subject.replace(/^[^:]*:\s*/, "")) ?? "changes";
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
 * failed validation. It says what changed where, never why: polvo does not guess.
 */
export function fallbackWriteup(f: Pick<WriteupFacts, "files" | "chatTitle" | "agentName">): Writeup {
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
    summary: `Work from ${from} with ${f.agentName || "an agent"}: ${n === 1 ? "1 file" : `${n} files`} changed${dir ? ` in ${dir}` : ""}. The agent did not describe this change, so polvo listed what changed instead.`,
    context: list ? `Changed files:\n${list}` : "",
    testsRun: [],
    fromAgent: false,
  };
}

// --- the commit message and the PR body -----------------------------------------------------------

export function commitMessageOf(w: Writeup): string {
  return w.commit.body ? `${w.commit.subject}\n\n${w.commit.body}` : w.commit.subject;
}

function checksLine(checks: ChecksNote | null, tipSha: string): string {
  if (!checks || checks.result === "not_run")
    return "- Folder check: not run on this branch.";
  const at = checks.sha ? checks.sha.slice(0, 12) : "an unknown commit";
  const which = checks.sha === tipSha ? `on this commit (${at})` : `on an earlier commit (${at}), not on this one`;
  return `- Folder check: ${checks.result} ${which}.${checks.detail ? ` ${oneLine(checks.detail)}` : ""}`;
}

/**
 * The PR body, in four parts the host lays out (decision 12): what and why, checks done (the
 * recorded folder check, and the agent's own account of what it ran, labelled as such), technical
 * context, and a footer naming the chat and agent.
 */
export function composePrBody(
  w: Writeup,
  o: { checks: ChecksNote | null; tipSha: string; chatTitle: string; agentName: string },
): string {
  const ran = w.testsRun.length
    ? [
        "- The agent reports running (its own account, not checked by polvo):",
        ...w.testsRun.map((t) => `  - \`${t.replace(/`/g, "'")}\``),
      ]
    : ["- The agent reports no commands of its own."];
  const title = oneLine(o.chatTitle);
  const body = [
    "## What and why",
    "",
    w.summary,
    "",
    "## Checks done",
    "",
    checksLine(o.checks, o.tipSha),
    ...ran,
    ...(w.context ? ["", "## Technical context", "", w.context] : []),
    "",
    "---",
    `Opened by polvo from the chat ${title ? `"${cut(title, 80)}"` : "(untitled)"} with ${o.agentName || "an agent"}.${w.fromAgent ? "" : " The description was built from the file list."}`,
  ].join("\n");
  return cut(body, PR_BODY_MAX);
}

/** The start of the PR body for the approval card. */
export const bodyPreview = (body: string) => cut(body.replace(/\s+/g, " ").trim(), CARD_BODY_CHARS);

// --- the writer -----------------------------------------------------------------------------------

export interface WriteupDeps {
  /** `runs.ask`: one short resumed run of the session's agent. Absent in setups without runs. */
  ask?: (space: SpaceRef, sessionId: string, o: { prompt: string; ref: string }) => Promise<string | null>;
  redactor: SecretRedactor;
}

/** Every text field redacted: a writeup is stored on an approval and sent to GitHub. */
function redacted(w: Writeup, r: SecretRedactor): Writeup {
  return {
    ...w,
    commit: { subject: r.redact(w.commit.subject), body: r.redact(w.commit.body) },
    prTitle: r.redact(w.prTitle),
    summary: r.redact(w.summary),
    context: r.redact(w.context),
    testsRun: w.testsRun.map((t) => r.redact(t)),
  };
}

export function createWriteups(d: WriteupDeps) {
  /**
   * The writeup of a session's work: the agent's answer when it can be asked and passes validation,
   * else the plain fallback. Never throws for a failed ask.
   */
  async function writeup(space: SpaceRef, sessionId: string, facts: WriteupFacts): Promise<Writeup> {
    let answer: string | null = null;
    if (d.ask)
      answer = await d
        .ask(space, sessionId, { prompt: writeupPrompt(facts), ref: `writeup:${sessionId}` })
        .catch(() => null);
    const w = parseWriteup(answer) ?? fallbackWriteup(facts);
    const clean = redacted(w, d.redactor);
    // A redaction can break the subject's shape (a masked secret in it): the fallback then.
    return isCommitSubject(clean.commit.subject) ? clean : plain(facts);
  }
  /** The plain writeup, redacted, without asking anyone. */
  const plain = (facts: WriteupFacts): Writeup => redacted(fallbackWriteup(facts), d.redactor);
  return { writeup, plain };
}

export type Writeups = ReturnType<typeof createWriteups>;
