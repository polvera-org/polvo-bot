// What a review or fix run is given of a pull request's context (polvo-bot#259), besides the code:
// the repository's own rules for a change and the issue the pull request works on. Agent files are
// hidden from the checkout (`@polvo/workspaces` `pinned.ts`) so a harness never loads the pull
// request's version as its own instructions; the rules come instead from the base branch, the
// version already merged, read over the API and handed to the run as marked data. The linked
// issues come from the pull request's body: GitHub's own link (`closingIssuesReferences`) is empty
// for a pull request whose base is not the default branch. Only the words of people inside the
// repository (and of the bot's account) are read; every read that fails leaves its part empty.
import type { GithubAnswerer } from "@polvo/shared";

import type { GhComment } from "./api.js";
import { isInsider } from "./common.js";
import { POLVO_MARKER_RE } from "./markdown.js";
import { unreadableAs } from "./reads.js";
import { withApi, type Scope } from "./scope.js";

export interface PrContext {
  /** `AGENTS.md` at the root of the base branch. Null: there is none, or it could not be read. */
  rules: { path: "AGENTS.md"; ref: string; text: string; cut: boolean } | null;
  /** The linked issues written by someone inside the repository or by the bot, in the order linked. */
  issues: {
    number: number;
    title: string;
    body: string;
    comments: { author: string; body: string }[];
  }[];
  /** Linked issues written by someone outside the repository: their numbers only, nothing read. */
  hiddenIssues: number[];
}

export const RULES_PATH = "AGENTS.md";
/** About 4,000 tokens. */
export const RULES_MAX_CHARS = 16_000;
/** The most linked issues read, in the order the body names them. */
export const MAX_LINKED_ISSUES = 2;
const ISSUE_LIMITS = { title: 300, body: 8000, comment: 2000, comments: 5 };

/**
 * GitHub's closing keywords, and "part of", before `#n` or `<this repo>#n`. A keyword inside a
 * word (`hotfix #5`) or a number glued to more text (`#6abc`) is not a link.
 */
const LINK_RE =
  /(?<![\w-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|part\s+of)\s*:?\s+(?:([\w.-]+\/[\w.-]+))?#(\d+)(?![\w-])/gi;

/** The issue numbers `body` links in this repository, in the order written, each once, at most `MAX_LINKED_ISSUES`. */
export function linkedIssues(body: string, repo: string): number[] {
  const found: number[] = [];
  for (const m of body.matchAll(LINK_RE)) {
    if (m[1] !== undefined && m[1].toLowerCase() !== repo.toLowerCase()) continue;
    const n = Number(m[2]);
    if (!Number.isSafeInteger(n) || n <= 0 || found.includes(n)) continue;
    found.push(n);
    if (found.length === MAX_LINKED_ISSUES) break;
  }
  return found;
}

/**
 * The comments of a PR or an issue a run reads. polvo's own (the bot's id AND a marker, R-05) are
 * never fed back. Of the rest, only the words of the PR's author (`author`; null for an issue), of
 * the token's own account (polvo's unmarked comments, or an owner token's), of the accounts in "Who
 * may answer" (`listed`, by id), and of people inside the repository (`isInsider`): on a public
 * repository anyone can comment, and an outsider's comment must not steer a finding a fix then acts
 * on. GitHub gives `author_association` as the token sees it, so a member whose organisation
 * membership is private reads as CONTRIBUTOR; the list is how their words still reach the run. A
 * marker posted by anyone else is discussion like any other, under the same rule.
 */
export function discussionOf(
  comments: GhComment[],
  o: {
    bot: number | null;
    author: { login: string; id?: number | undefined } | null;
    listed?: GithubAnswerer[] | undefined;
  },
): { author: string; body: string }[] {
  const byAuthor = (k: GhComment) =>
    o.author !== null &&
    k.user !== null &&
    (o.author.id !== undefined ? k.user.id === o.author.id : k.user.login === o.author.login);
  const byBot = (k: GhComment) => o.bot !== null && k.user?.id === o.bot;
  const listed = new Set((o.listed ?? []).map((a) => a.id));
  const byListed = (k: GhComment) => k.user !== null && listed.has(k.user.id);
  return comments
    .filter((k) => !(byBot(k) && POLVO_MARKER_RE.test(k.body ?? "")))
    .filter((k) => byBot(k) || byAuthor(k) || byListed(k) || isInsider(k.author_association))
    .map((k) => ({ author: k.user?.login ?? "", body: k.body ?? "" }));
}

interface ContextRequest {
  /** `owner/name`. */
  repo: string;
  /** The pull request's base branch: its `AGENTS.md` is the one already merged. */
  baseRef: string;
  /** The pull request's description, where the linked issues are named. */
  body: string;
  /** The token's account id; null when it could not be read. */
  bot: number | null;
  /** "Who may answer": their comments on a shown issue are read too. */
  listed?: GithubAnswerer[] | undefined;
}

async function rulesOf(s: Scope, o: ContextRequest): Promise<PrContext["rules"]> {
  const text = await withApi(s, (api) => api.fileText(o.repo, RULES_PATH, o.baseRef)).catch(
    unreadableAs(s, { source: "agent rules", repo: o.repo, ref: o.baseRef }, null),
  );
  if (!text) return null;
  const cut = text.length > RULES_MAX_CHARS;
  return {
    path: RULES_PATH,
    ref: o.baseRef,
    text: cut ? text.slice(0, RULES_MAX_CHARS) : text,
    cut,
  };
}

type Linked = { shown: PrContext["issues"][number] } | { hidden: number } | null;

/** One linked issue: shown, hidden (an outsider wrote it), or null (a pull request, or unreadable). */
async function issueOf(s: Scope, o: ContextRequest, n: number): Promise<Linked> {
  const issue = await withApi(s, (api) => api.issue(o.repo, n)).catch(
    unreadableAs(s, { source: "issues", repo: o.repo, issue: n }, null),
  );
  if (!issue || issue.pull_request) return null;
  const byBot = o.bot !== null && issue.user?.id === o.bot;
  if (!byBot && !isInsider(issue.author_association)) return { hidden: n };
  // The newest comments: on a long tracking issue the oldest pages hold none of the last five.
  const comments = await withApi(s, (api) => api.latestComments(o.repo, n)).catch(
    unreadableAs(s, { source: "comments", repo: o.repo, issue: n }, []),
  );
  return {
    shown: {
      number: n,
      title: issue.title.slice(0, ISSUE_LIMITS.title),
      body: (issue.body ?? "").slice(0, ISSUE_LIMITS.body),
      comments: discussionOf(comments, { bot: o.bot, author: null, listed: o.listed })
        .slice(-ISSUE_LIMITS.comments)
        .map((c) => ({ author: c.author, body: c.body.slice(0, ISSUE_LIMITS.comment) })),
    },
  };
}

/** The base branch's rules and the linked issues of a pull request, read in parallel. Never throws on a GitHub read. */
export async function contextOf(s: Scope, o: ContextRequest): Promise<PrContext> {
  const [rules, linked] = await Promise.all([
    rulesOf(s, o),
    Promise.all(linkedIssues(o.body, o.repo).map((n) => issueOf(s, o, n))),
  ]);
  return {
    rules,
    issues: linked.flatMap((l) => (l && "shown" in l ? [l.shown] : [])),
    hiddenIssues: linked.flatMap((l) => (l && "hidden" in l ? [l.hidden] : [])),
  };
}
