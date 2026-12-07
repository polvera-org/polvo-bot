// How a fix is delivered (github-autofix design §2.2, §2.4 loop limits): whether a checked fix lands
// on the pull request's own branch or stays a stacked PR, what a fix row records of the findings it
// acted on, and the one comment when "Review and fix issues" used its fix rounds. `fix.ts` drives.
import { isProposalPr, isSessionPr } from "@polvo/db";
import { getGhIdentity, ghRepoHasCi, isGhFixPr, listGhRuns, type GhRun } from "@polvo/db/github";
import type { NodeRunContext } from "@polvo/kernel";
import {
  githubFindingsSchema,
  type GithubRunReason,
  type GithubChecksMode,
  type GithubFinding,
  type GithubFindings,
  type GithubFixNodeConfig,
  type GithubLandFixes,
} from "@polvo/shared";

import type { GhPull } from "./api.js";
import type { CheckRow } from "./checks.js";
import { isFork } from "./common.js";
import { NEEDS_HUMAN_LABEL } from "./labels.js";
import { storedScopes } from "./connection.js";
import { buildFixStopped, buildRoundsUsed, roundsMarker, stoppedMarker } from "./markdown.js";
import { unreadableAs } from "./reads.js";
import { botIdOrNull, redactorOf, withApi, type Scope } from "./scope.js";

/** What delivery reads of a fix in progress (`fix.ts`'s `Fix`). */
export interface FixScope {
  s: Scope;
  ctx: NodeRunContext<GithubFixNodeConfig>;
  review: GhRun;
  findings: GithubFinding[];
}

/**
 * The "Review and fix issues" scopes: a check that was already failing is the fixer's to fix too,
 * and a fix that still breaks a check after its last try opens as a draft instead of nothing. `ci`
 * (github-loop design §4.1) lands like `all`.
 */
export const resolves = (cfg: Pick<GithubFixNodeConfig, "findings">) =>
  cfg.findings === "all" || cfg.findings === "answered" || cfg.findings === "ci";

/**
 * What a fix row keeps in `findings`: the review's findings it acted on, in the review's version.
 * The PR's history (`ledgerOf`) marks these, and only these, as fixed once the fix goes out.
 */
export function actedOn(review: GhRun, findings: GithubFinding[]): GithubFindings | null {
  const parsed = githubFindingsSchema.safeParse(review.findings);
  if (!parsed.success) return null;
  return { ...parsed.data, summary: "", findings } as GithubFindings;
}

/** What the token is known to lack for a push here. Unknown is not lacking: the push says. */
export async function cannotPush(s: Scope, repo: { permissions?: { push?: boolean } | undefined }): Promise<boolean> {
  if (repo.permissions?.push === false) return true;
  const identity = await getGhIdentity(s.space);
  const contents = storedScopes(identity?.scopes).find((x) => x.permission === "contents")?.access;
  return contents === "none" || contents === "read";
}

/** A branch Polvo's server named: `agent/<slug>`, or `polvo/<slug>` of at most 60 characters. */
const OWN_BRANCH_RE = /^(agent|polvo)\/[a-z0-9]+(-[a-z0-9]+)*$/;
export const isOwnBranch = (ref: string) => OWN_BRANCH_RE.test(ref) && (ref.startsWith("agent/") || ref.length <= 60);

/**
 * The pull request was opened by Polvo's own flow, as recorded here (review m5): a proposal that
 * published it, a chat's publish that opened it (any of the chat's folders), or a fix of this
 * plugin that opened it. The bot account's id alone is not enough: with a person's token, every
 * pull request that person opens has it.
 */
export async function openedByPolvo(s: Scope, fullName: string, pull: Pick<GhPull, "html_url">): Promise<boolean> {
  return (await isGhFixPr(s.space, fullName, pull.html_url)) || (await isProposalPr(s.space, pull.html_url)) || (await isSessionPr(s.space, pull.html_url));
}

/**
 * Every step passed with the fix (a flaky one on its second run), or fails only in Polvo's
 * sandbox (`env`: already failing there, nothing new failing, GitHub's CI green). Nothing else lands.
 */
export const isGreen = (rows: CheckRow[]) =>
  rows.every((r) => r.verdict === "fine" || r.verdict === "repaired" || r.verdict === "flaky" || r.verdict === "env");

/**
 * Whether a fix that does not land may go out as a side PR (github-loop design §2.6). Not under
 * `same_repo`: there the owner asked for fixes on the pull request itself, and a side PR into it
 * (which gets no CI of its own) only stalled the loop.
 */
export const sidePrAllowed = (cfg: Pick<GithubFixNodeConfig, "landFixes">) => cfg.landFixes !== "same_repo";

/** `opened`: Polvo opened the pull request (its comment may say "a branch it opened"). */
export type Landing =
  | { kind: "stacked" }
  | { kind: "land"; defaultBranch: string; anyBranch: boolean; opened: boolean }
  | { kind: "refuse"; message: string };

/**
 * Whether this fix lands on the PR's own branch (design §2.2). All must hold: the "Review and fix
 * issues" scopes with `landFixes: "own_prs"`, every check green, the PR opened by the bot's account
 * (by id) through Polvo's own flow (`openedByPolvo`), from this repository, on an `agent/*` or
 * `polvo/*` branch that is neither the default nor protected now. With `landFixes: "same_repo"`
 * the bot, branch-name and `openedByPolvo` rules drop: any pull request from this repository
 * whose branch is neither the default nor protected. A branch that became the default or protected since the gate refuses, as the
 * gate does; any other miss is a stacked PR. The engine checks the branch, the one commit and the
 * head again when it pushes.
 */
export async function landing(f: FixScope, pull: GhPull, green: boolean): Promise<Landing> {
  const { s, ctx, review } = f;
  const mode = ctx.config.landFixes;
  if (mode === "never" || !resolves(ctx.config) || !green) return { kind: "stacked" };
  if (isFork(pull)) return { kind: "stacked" };
  // Who opened it, from the pull request (soak1 re-run defect 5): not `gh_prs.head_own`, which says
  // whose the head commit is and turns true once polvo pushed a merge onto a person's branch.
  const bot = await botIdOrNull(s);
  const opened =
    bot !== null && pull.user?.id === bot && isOwnBranch(pull.head.ref) && (await openedByPolvo(s, review.fullName, pull));
  if (mode === "own_prs" && !opened) return { kind: "stacked" };
  try {
    const repo = await withApi(s, (api) => api.repo(review.fullName));
    const branch = await withApi(s, (api) => api.branch(review.fullName, pull.head.ref));
    if (pull.head.ref === repo.default_branch || branch.protected)
      return {
        kind: "refuse",
        message: `[auto-fix] adds fixes only to a pull request's own working branch, and ${pull.head.ref} is ${pull.head.ref === repo.default_branch ? "the default" : "a protected"} branch now. Nothing was pushed.`,
      };
    return { kind: "land", defaultBranch: repo.default_branch, anyBranch: mode === "same_repo", opened };
  } catch (err) {
    ctx.log.warn({ err, repo: review.fullName, pr: review.prNumber }, "github: could not read the branch before landing; opening a stacked PR");
    return { kind: "stacked" };
  }
}

/** Why a fix that could have landed went out as a PR instead (review M3). */
export const NOT_LANDED_DEPENDENCIES =
  "It changes dependencies or a lockfile, so it was not added to the branch: an install could run code nobody checked. Merge the fix PR yourself if it is right.";
/** The same under `landFixes: "same_repo"`, where no fix PR opens (design §2.6). */
export const NOT_LANDED_SAME_REPO =
  "The fix changes dependencies or a lockfile, so it was not added to the branch: an install could run code nobody checked.";

/** The ledger's words for a landed fix. `repaired`: the checks it made pass, named, or "". */
export const landedText = (sha: string, branch: string, repaired: string, ci = false) =>
  ci
    ? `Added fix commit ${sha.slice(0, 12)} to ${branch}. GitHub CI on the pull request checks it.`
    : `Added fix commit ${sha.slice(0, 12)} to ${branch}. Its checks passed${repaired ? `, ${repaired} for the first time` : ""}.`;

/**
 * Whether GitHub CI, not Polvo's sandbox, gates what lands (`checksMode: "ci"`). Only where the
 * change may land (`landFixes` not `never`), and only on a repo whose CI was seen on a pull request
 * (`ghRepoHasCi`, CI GitHub did not start included); anything else runs the sandbox checks as before.
 */
export async function ciGated(s: Scope, cfg: { checksMode?: GithubChecksMode | undefined; landFixes: GithubLandFixes }, fullName: string): Promise<boolean> {
  if ((cfg.checksMode ?? "ci") !== "ci" || cfg.landFixes === "never") return false;
  return ghRepoHasCi(s.space, fullName);
}

/** The label a stop puts on the pull request: the escalate node's default (`githubEscalateNodeConfig`). */
export const STOP_LABEL = NEEDS_HUMAN_LABEL;

/**
 * A fix or sync that stopped short (soak1 re-run defect 3): one marked comment with the reason,
 * unless one with `marker` is there already (a stop that said why itself, or a retry), and the
 * needs-human label. Failures are only logged.
 */
export async function sayStop(
  s: Scope,
  ctx: Pick<NodeRunContext<unknown>, "log">,
  pr: { fullName: string; prNumber: number },
  o: { marker: string; body: string | null },
): Promise<void> {
  const at = { repo: pr.fullName, pr: pr.prNumber };
  if (o.body) {
    const said = await withApi(s, (api) => api.comments(pr.fullName, pr.prNumber)).catch(unreadableAs(s, { ...at, source: "comments" }, null));
    if (said && !said.some((k) => (k.body ?? "").includes(o.marker)))
      await withApi(s, (api) => api.comment(pr.fullName, pr.prNumber, o.body!)).catch((err: unknown) =>
        ctx.log.warn({ err, ...at }, "github: could not say why the run stopped"),
      );
  }
  await withApi(s, (api) => api.addLabels(pr.fullName, pr.prNumber, [STOP_LABEL])).catch((err: unknown) =>
    ctx.log.warn({ err, ...at }, "github: could not label the stopped pull request"),
  );
}

/** The comment on the PR a fix landed on (`buildFixPr` with `landed`). A failure is only logged. */
export async function sayLanded(f: FixScope, body: string): Promise<void> {
  await withApi(f.s, (api) => api.comment(f.review.fullName, f.review.prNumber, body)).catch((err: unknown) =>
    f.ctx.log.warn({ err, repo: f.review.fullName, pr: f.review.prNumber }, "github: could not say where the fix landed"),
  );
}

/**
 * The one comment on the pull request when a fix stopped without a PR (`same_repo`): what the fix
 * was and why it stopped (`buildFixPr` with `stopped`). A retry of the node finds its marker and
 * posts nothing. A failure is only logged.
 */
export async function sayStopped(f: FixScope, ledgerId: string, body: string): Promise<void> {
  const { s, ctx, review } = f;
  const at = { repo: review.fullName, pr: review.prNumber };
  const said = await withApi(s, (api) => api.comments(review.fullName, review.prNumber)).catch(unreadableAs(s, { ...at, source: "comments" }, []));
  if (said.some((k) => (k.body ?? "").includes(stoppedMarker(ledgerId)))) return;
  await withApi(s, (api) => api.comment(review.fullName, review.prNumber, body)).catch((err: unknown) =>
    ctx.log.warn({ err, ...at }, "github: could not say why the fix stopped"),
  );
}

export const roundsText = (f: FixScope) => {
  const n = f.findings.length;
  const rounds = f.ctx.config.fixPrsPerPr;
  return `This pull request used its ${rounds} fix round${rounds === 1 ? "" : "s"} with ${n} finding${n === 1 ? "" : "s"} left.`;
};

/** One comment per PR saying what the rounds left; never a second one. */
export async function sayRoundsUsed(f: FixScope, ledgerId: string): Promise<void> {
  const { s, ctx, review } = f;
  const runs = await listGhRuns(s.space, { fullName: review.fullName, prNumber: review.prNumber, limit: 100 });
  if (runs.some((r) => r.kind === "fix" && r.reason === "rounds_used" && r.id !== ledgerId)) return;
  // A retry of the same node: the comment may be there already.
  const at = { repo: review.fullName, pr: review.prNumber };
  const said = await withApi(s, (api) => api.comments(review.fullName, review.prNumber)).catch(unreadableAs(s, { ...at, source: "comments" }, []));
  if (said.some((k) => (k.body ?? "").includes(roundsMarker(ledgerId)))) return;
  const body = buildRoundsUsed({ rounds: ctx.config.fixPrsPerPr, findings: f.findings, ledgerId, redact: redactorOf(ctx.services) });
  await withApi(s, (api) => api.comment(review.fullName, review.prNumber, body)).catch((err: unknown) =>
    ctx.log.warn({ err, ...at }, "github: could not say the fix rounds are used"),
  );
}

/**
 * A fix that stopped short needs a person (soak1 re-run defect 3): its row counts at least one
 * thing for the owner, whatever its scope. `needsHuman`: the row's count from its scope.
 */
export const stopPatch = (needsHuman: number, state: string): { needsHuman?: number } =>
  state === "escalated" ? { needsHuman: Math.max(1, needsHuman) } : {};

/** Host words for why a fix stopped, by reason: never the ledger's message, which may quote output. */
const STOP_WORDS: Partial<Record<GithubRunReason, string>> = {
  checks_failed: "the checks could not run, so nothing was pushed.",
  attempts_used: "the fix still broke a check after its last try, so nothing was pushed.",
  checks_baseline_red: "checks that were already failing still fail after the fix.",
  fix_refused: "the fix could not be added to this pull request.",
  harness_error: "the fix run did not finish.",
  checkout_failed: "the repository could not be prepared for the fix.",
  push_failed: "the fix could not be pushed.",
  token_problem: "the GitHub token could not do what the fix needed.",
};

/**
 * The one comment and the label when a fix stopped short; only the label when a comment said why
 * already, or a draft fix PR went out (its reply on the PR says so).
 */
export async function sayFixStop(f: Pick<FixScope, "s" | "ctx" | "review">, row: Pick<GhRun, "id" | "reason" | "fixPrUrl">): Promise<void> {
  const why = (row.reason && STOP_WORDS[row.reason as GithubRunReason]) ?? "it could not finish the fix.";
  await sayStop(f.s, f.ctx, f.review, {
    marker: stoppedMarker(row.id),
    // A draft fix PR went out: the reply linking it says so already.
    body: row.fixPrUrl ? null : buildFixStopped({ why, ledgerId: row.id, label: STOP_LABEL }),
  });
}
