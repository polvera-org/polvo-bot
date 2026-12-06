// "Ready to merge" (github-autofix design §2.6): the review loop of "Review and fix issues" stops
// when a review of the PR's head finds nothing, no question is open or waiting for its fix, and the
// checks Polvo ran on that very head (`gh_checks`: a baseline, or the checks of the fix that landed
// it) are green, and GitHub CI on that head finished green or the head has no CI (github-loop
// design §3.3: never while CI is red, pending or unreadable; the trigger's CI watch asks again when
// it turns green). A check that fails only in Polvo's sandbox while CI on that head is green fails
// for the sandbox's sake (`env`, design §4.1) and does not hold it back; the comment says so. A
// head with no CI yet, in a repo whose PRs have CI, waits a few minutes for its workflows
// (`ciOfHead`). Checks of an older head never count (review m2); where none were ever declared the
// comment says they were not run, and where they were declared but none ran on this head it holds back (N2). Then the bot says so once on the PR, and `gh_prs` keeps the head
// (`ready_sha`), which the Review page reads. A new head leaves it behind, so the entry closes by
// itself. Polvo never merges. A CI source the token could not read (check runs, for a fine-grained
// token) does not hold it back when another source was read: the state is what that one says, and
// the comment and the Review page name what was not read (`gh_prs.ci_unread`).
import {
  getGhPr,
  latestGhChecksOfHead,
  listGhQuestions,
  listGhRuns,
  setGhPrCi,
  setGhPrReady,
  type GhRun,
} from "@polvo/db/github";
import { githubFindingsSchema } from "@polvo/shared";
import { z } from "zod";

import { ciLetsReady, ciOfHead, ciReadyLine, unreadToStore, type CiState } from "./ci.js";
import { NEEDS_HUMAN_LABEL } from "./labels.js";
import { buildReady, READY_MARKER_RE } from "./markdown.js";
import { botIdOrNull, withApi, type Scope } from "./scope.js";

/** One step of `gh_runs.checks`, as far as the Review page and the ready comment read it. */
export interface StoredCheck {
  command: string;
  install: boolean;
  verdict: string;
}

/**
 * Verdicts that end green: it passed with the fix (a flaky one on its second run), or it fails
 * only in Polvo's sandbox while GitHub's CI is green (`env`).
 */
const GREEN = new Set(["fine", "repaired", "flaky", "env"]);

/** `gh_runs.checks` read back; anything else is no checks. */
export function storedChecks(value: unknown): StoredCheck[] | null {
  if (!Array.isArray(value)) return null;
  const out: StoredCheck[] = [];
  for (const raw of value as unknown[]) {
    const r = raw as Partial<StoredCheck> | null;
    if (r && typeof r.command === "string" && typeof r.verdict === "string")
      out.push({ command: r.command, install: r.install === true, verdict: r.verdict });
  }
  return out.length ? out : null;
}

export const checkPassed = (c: StoredCheck) => GREEN.has(c.verdict);

/** A check as the ready comment and the Review page show it. */
export interface HeadCheck {
  command: string;
  install: boolean;
  passed: boolean;
  /** It failed in Polvo's sandbox while GitHub's CI on the head is green: the sandbox's failure. */
  env?: boolean;
}

const headResults = z.array(z.object({ command: z.string(), status: z.string() })).min(1);

/** The checks Polvo ran on `headSha` itself (step 0 is the install), or null: none on this head. */
export async function headChecks(s: Scope, fullName: string, headSha: string): Promise<HeadCheck[] | null> {
  const row = await latestGhChecksOfHead(s.space, fullName, headSha);
  const parsed = headResults.safeParse(row?.results);
  if (!parsed.success) return null;
  return parsed.data.map((r, i) => ({ command: r.command, install: i === 0, passed: r.status === "passed" }));
}

/** What the PR's delivered fixes acted on: findings, and the decisions among them. */
export function fixTally(runs: GhRun[]): { fixed: number; decisions: number } {
  let fixed = 0;
  let decisions = 0;
  for (const r of runs) {
    if (r.kind !== "fix" || r.state !== "fixed") continue;
    const parsed = githubFindingsSchema.safeParse(r.findings);
    if (!parsed.success) continue;
    fixed += parsed.data.findings.length;
    decisions += parsed.data.findings.filter((f) => "decision" in f && f.decision).length;
  }
  return { fixed, decisions };
}

/**
 * The latest review of `headSha` when it was clean under the autonomous rubric (findings version
 * 2, posted, nothing kept): the review `sayReady` acts on. Null otherwise.
 */
export function cleanReviewOf(runs: GhRun[], headSha: string): GhRun | null {
  const latest = runs
    .filter((r) => r.kind === "review" && r.headSha === headSha && r.state !== "skipped" && r.state !== "failed" && r.state !== "queued" && r.state !== "running")
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!latest || latest.state !== "posted") return null;
  const parsed = githubFindingsSchema.safeParse(latest.findings);
  return parsed.success && parsed.data.version === 2 && parsed.data.findings.length === 0 ? latest : null;
}

/** The ready body with the CI line before its marker (the marker stays last). */
function withCiLine(body: string, ci: CiState): string {
  const lines = body.split("\n");
  const marker = lines.pop() ?? "";
  return [...lines, ciReadyLine(ci), "", marker].join("\n");
}

/**
 * After a clean review of `review.headSha` under the autonomous rubric: when nothing is open and
 * the head's own checks are green (or none were ever declared, which the comment says), the one ready
 * comment and `ready_sha`. Answers whether the head is
 * ready. Never twice for one head: `ready_sha` is read first, and a comment of the bot's with the
 * marker and the head's sha already there is not posted again (a retry after a crash). `o.ci`: CI
 * on the head as the caller just read it (the CI watch); absent, it is read here.
 */
export async function sayReady(s: Scope, review: GhRun, o: { ci?: CiState } = {}): Promise<boolean> {
  if (review.fromFork) return false;
  const { fullName, prNumber, headSha } = review;
  const { pr, runs, waiting } = {
    pr: await getGhPr(s.space, fullName, prNumber),
    runs: await listGhRuns(s.space, { fullName, prNumber, limit: 100 }),
    waiting: await listGhQuestions(s.space, { fullName, prNumber, states: ["asked", "answered"] }),
  };
  if (!pr || pr.closedAt || pr.headSha !== headSha) return false;
  if (pr.readySha === headSha) return true;
  if (waiting.length) return false;
  const ran = await headChecks(s, fullName, headSha);
  // GitHub CI on this very head is the gate (github-loop §3.3). The trigger's CI watch keeps its
  // state in `gh_prs` and passes what it read; anyone else reads it here.
  const ci = o.ci ?? (await ciOfHead(s, fullName, headSha, pr.firstSeenHeadAt, prNumber));
  // Red in the sandbox, green on GitHub: the sandbox's failure (`env`), not the head's.
  const checks = ran && ci.state === "green" ? ran.map((c) => (c.passed ? c : { ...c, env: true })) : ran;
  if (checks && !checks.every((c) => c.passed || c.env)) return false;
  // Checks were declared for this repo (a fix of this PR recorded them) but none ran on this head,
  // for example after the owner merged a draft whose checks stayed red: not ready until they do (review N2).
  // With CI green on the head, CI is the gate (`checksMode: "ci"` runs no sandbox checks at all).
  if (!checks && ci.state !== "green" && runs.some((r) => r.kind === "fix" && storedChecks(r.checks))) {
    s.ctx.log.info({ repo: fullName, pr: prNumber, sha: headSha }, "github: not ready, the repo's checks have not run on this head");
    return false;
  }
  if (!ciLetsReady(ci)) {
    s.ctx.log.info(
      { repo: fullName, pr: prNumber, sha: headSha, ci: ci.state, ...(ci.unreadable ? { unreadable: ci.unreadable } : {}) },
      "github: not ready, CI on this head is not green",
    );
    return false;
  }
  const bot = await botIdOrNull(s);
  const said = await withApi(s, (api) => api.comments(fullName, prNumber));
  const sha12 = headSha.slice(0, 12);
  const already = said.some((k) => k.user?.id === bot && READY_MARKER_RE.test(k.body ?? "") && (k.body ?? "").includes(sha12));
  if (!already) {
    const body = withCiLine(
      buildReady({
        ...fixTally(runs),
        checks,
        ciGreen: ci.state === "green",
        headSha,
        ledgerId: review.id,
      }),
      ci,
    );
    await withApi(s, (api) => api.comment(fullName, prNumber, body));
  }
  // CI read here, not by the CI watch: kept as the watch keeps it, so the Review page's entry says
  // what was read and what was not. Green or none is the watch's last word on a head too.
  if (!o.ci)
    await setGhPrCi(s.space, fullName, prNumber, headSha, {
      ciSha: headSha,
      ciState: ci.state,
      ciCheckedAt: s.deps.now(),
      ciNextAt: null,
      ciUnread: unreadToStore(ci),
    });
  const ready = await setGhPrReady(s.space, fullName, prNumber, headSha);
  // A stop, an escalation or a question put the label on; a head that is ready no longer needs a
  // person. `removeLabel` answers `[]` when it was not there. A failure is only logged.
  if (ready)
    await withApi(s, (api) => api.removeLabel(fullName, prNumber, NEEDS_HUMAN_LABEL)).catch((err: unknown) =>
      s.ctx.log.warn({ err, repo: fullName, pr: prNumber }, "github: could not take the needs-human label off"),
    );
  return ready;
}
