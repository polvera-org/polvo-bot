import type { AgentAvatarState, StatusTone } from "@polvo/ui";
import {
  GITHUB_MAX_ANSWERERS,
  GITHUB_MAX_CAPS,
  githubCheckCommand,
  githubLogin,
  githubOnlyLabel,
  githubRepoSettingsDefaults,
  type GithubChecksMode,
  type GithubConnectionDto,
  type GithubFixMode,
  type GithubRepoDto,
  type GithubRepoSettings,
  type GithubRepoUsage,
  type GithubRunDto,
} from "@polvo/shared";

/**
 * The GitHub screen's words and the rules behind its controls, kept apart from the view so the
 * tests can read them. Everything GitHub sent (titles, logins) is shown as plain text.
 */

/** Above this many repos the list gets a search box. */
export const SEARCH_FROM = 8;

/** The token's state in words and the one tone that goes with it. */
export function tokenState(
  c: GithubConnectionDto,
  now = Date.now(),
): {
  tone: StatusTone;
  label: string;
} {
  switch (c.status) {
    case "ok":
      return { tone: "done", label: "Connected" };
    case "expiring": {
      const days = daysUntil(c.expiresAt, now);
      return {
        tone: "needs",
        label:
          days === null
            ? "Expires soon"
            : days <= 0
              ? "Expires today"
              : days === 1
                ? "Expires tomorrow"
                : `Expires in ${days} days`,
      };
    }
    case "insufficient_scopes":
      return { tone: "needs", label: "Missing a permission" };
    case "expired":
      return { tone: "failed", label: "Expired" };
    case "invalid":
      return { tone: "failed", label: "Not accepted" };
    default:
      return { tone: "quiet", label: "Not connected" };
  }
}

/** Whole days from now until `iso`, rounded up; null when there is no date. */
export function daysUntil(iso: string | null, now = Date.now()): number | null {
  if (!iso) return null;
  return Math.ceil((Date.parse(iso) - now) / 86_400_000);
}

/** The token can be used to list repos and run (the API answers 409 otherwise). */
export const tokenWorks = (c: GithubConnectionDto): boolean =>
  c.status === "ok" || c.status === "expiring" || c.status === "insufficient_scopes";

/** The paste field shows by itself when there is no working token. */
export const needsNewToken = (c: GithubConnectionDto): boolean =>
  c.status === "missing" || c.status === "expired" || c.status === "invalid";

/** Said while the token is known to lack Actions: Read (`loopMissing`): the token works, the loop waits. */
export const LOOP_WAITS =
  "The review loop is waiting: polvo can't see whether CI ran until the token has Actions: Read.";

/** What the review loop waits for on the token, or null when nothing is known to be missing. */
export const loopWaits = (c: Pick<GithubConnectionDto, "loopMissing">): string | null =>
  c.loopMissing.some((m) => m.permission === "actions") ? LOOP_WAITS : null;

/** How the Reviewer looks for a run: the expression grammar (contract §9, UI notes). */
export function runFace(state: GithubRunDto["state"]): AgentAvatarState {
  switch (state) {
    case "queued":
    case "running":
      return "working";
    case "posted":
    case "fixed":
      return "done";
    case "escalated":
      return "needs-you";
    case "failed":
      return "failed";
    default:
      return "idle";
  }
}

export function runTone(state: GithubRunDto["state"]): StatusTone {
  switch (state) {
    case "queued":
    case "running":
      return "working";
    case "posted":
    case "fixed":
      return "done";
    case "escalated":
      return "needs";
    case "failed":
      return "failed";
    default:
      return "quiet";
  }
}

/** The state of a run in a few words. */
export function runLabel(r: Pick<GithubRunDto, "kind" | "state">): string {
  const review = r.kind === "review";
  switch (r.state) {
    case "queued":
      return "Waiting to start";
    case "running":
      return review ? "Reviewing" : "Fixing";
    case "posted":
      return "Review posted";
    case "fixed":
      return "Fix PR opened";
    case "escalated":
      return "Waiting for you";
    case "skipped":
      return review ? "Review skipped" : "Fix skipped";
    default:
      return "Didn't work";
  }
}

/** "2 small things, 1 for you", or nothing when there are none. */
export function findingsText(f: GithubRunDto["findings"]): string | null {
  const parts: string[] = [];
  if (f.minor > 0) parts.push(f.minor === 1 ? "1 small thing" : `${f.minor} small things`);
  if (f.needsHuman > 0) parts.push(`${f.needsHuman} for you`);
  return parts.length > 0 ? parts.join(", ") : null;
}

/** Where to say yes or no to an escalated run, when the run has a place for it. */
export function approvalHref(r: GithubRunDto): string | null {
  if (r.state !== "escalated") return null;
  const { automationId, automationRunId } = r.links;
  return automationId && automationRunId
    ? `/automations/${automationId}/runs/${automationRunId}`
    : null;
}

/** "Reviewed #45" / "Fixed #45": what the newest run on a repo did. */
export function lastActivity(r: GithubRunDto | undefined, now = Date.now()): string {
  if (!r) return "Nothing yet";
  const what = `${runLabel(r)} on #${r.prNumber}`;
  return `${what}, ${timeAgo(r.finishedAt ?? r.startedAt ?? r.createdAt, now)}`;
}

/** "just now", "4 minutes ago", "3 hours ago", "yesterday", "5 days ago". */
export function timeAgo(iso: string, now = Date.now()): string {
  const mins = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  const ago = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  if (mins < 1) return "just now";
  if (mins < 60) return ago(mins, "minute");
  if (mins < 60 * 24) return ago(Math.round(mins / 60), "hour");
  const days = Math.round(mins / 60 / 24);
  return days === 1 ? "yesterday" : ago(days, "day");
}

/**
 * Why no fix mode can be chosen, or null when one can. The order is what the owner has to do
 * first: review must be on before fix, and the bot must be able to push.
 */
export function autoFixBlocked(
  repo: Pick<GithubRepoDto, "settings" | "canPush" | "archived">,
  c?: Pick<GithubConnectionDto, "missing">,
): string | null {
  if (repo.archived) return "This repository is archived on GitHub.";
  if (!repo.settings.autoReview) return "Turn on Auto review first.";
  if (!repo.canPush) return "polvo-bot can only read this repository, so it can't open fix PRs.";
  if (c?.missing.some((m) => m.permission === "contents"))
    return "The token can only read code. Give it Contents: Read and write to open fix PRs.";
  return null;
}

/** The fix select's choices, in order. */
export const FIX_MODES: { value: GithubFixMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "small", label: "Small things" },
  { value: "all", label: "Everything it can" },
];

/**
 * Where a green fix of Everything it can goes. Stored `never` shows as the preset's own (polvo's
 * pull requests): only `same_repo` changes what lands.
 */
export const LAND_FIXES: { value: "own_prs" | "same_repo"; label: string }[] = [
  { value: "own_prs", label: "Pull requests polvo opened" },
  { value: "same_repo", label: "Any PR in this repo (commits fixes to the PR branch)" },
];

export const LAND_FIXES_TEXT: Record<"own_prs" | "same_repo", string> = {
  own_prs: "A fix that passes its checks goes onto the branch of pull requests polvo opened. Everywhere else it opens a small pull request into the branch.",
  same_repo:
    "A fix that passes its checks is committed straight onto the branch of any pull request from this repository, yours too. Pull before you push again. Default and protected branches, forks and dependency changes still get a pull request.",
};

export const CHECKS_MODES: { value: GithubChecksMode; label: string }[] = [
  { value: "ci", label: "GitHub CI" },
  { value: "sandbox", label: "Polvo sandbox" },
];

export const CHECKS_MODE_TEXT: Record<GithubChecksMode, string> = {
  ci: "A fix goes onto the branch without polvo running anything, and GitHub CI on the pull request decides. If CI fails, polvo fixes that next. On a repository where CI never ran, polvo runs your checks instead.",
  sandbox: "polvo runs your checks in its own sandbox, with no network and no secrets, before a fix goes onto the branch.",
};

/** What each fix mode does, in a sentence or three. Everything it can: see `fixModeText`. */
export const FIX_MODE_TEXT: Record<Exclude<GithubFixMode, "all">, string> = {
  off: "Reviews only. What needs a person comes to you.",
  small:
    "Opens a small pull request with fixes for the small things, and asks you about the rest. Pull requests from forks get a review only.",
};

const ALL_GATES: Record<GithubChecksMode, string> = {
  ci: "Each fix is judged by GitHub CI, and polvo fixes what CI fails.",
  sandbox: "Each fix passes your checks in polvo's sandbox before it lands.",
};

/**
 * What the fix mode does, in words that agree with the settings under Advanced: what gates a fix
 * (`checksMode`) and where it lands (`landFixes`), so the visible hint never says otherwise.
 */
export function fixModeText(
  s: Pick<GithubRepoSettings, "fixMode" | "landFixes" | "checksMode">,
): string {
  if (s.fixMode !== "all") return FIX_MODE_TEXT[s.fixMode];
  const lands =
    s.landFixes === "same_repo"
      ? "A fix goes straight onto the branch of any pull request in this repository, yours too."
      : "On pull requests polvo opened, a fix goes straight onto the branch; elsewhere it opens a small pull request.";
  return `Fixes every problem the review finds, with tests. It asks you only about architecture and product, in a thread on the pull request: answer there and resolve the thread, and the work goes on. ${ALL_GATES[s.checksMode]} ${lands} Pull requests from forks get a review only.`;
}

/** Said on a repo's row, outside Advanced, while fixes are committed onto anyone's PR branch. */
export const SAME_REPO_LINE = "Commits fixes onto any pull request's branch, yours too";

/** Whether fixes land on any PR's branch: only Everything it can lands (`paramsOf`). */
export const landsOnAnyPr = (s: Pick<GithubRepoSettings, "fixMode" | "landFixes">) =>
  s.fixMode === "all" && s.landFixes === "same_repo";

/**
 * How many settings under a repo's Advanced differ from their default (`githubRepoSettingsDefaults`):
 * where fixes land and what gates them (Everything it can only), and the two daily limits. Stored
 * `never` and `own_prs` land the same, so only `same_repo` counts. A label filter counts under
 * any fix mode. The checks and who may answer have no default worth counting: Everything it can
 * needs a check.
 */
export function repoAdvancedChanged(
  s: Pick<
    GithubRepoSettings,
    "fixMode" | "landFixes" | "checksMode" | "reviewsPerDay" | "fixesPerDay" | "onlyLabel"
  >,
): number {
  const d = githubRepoSettingsDefaults;
  return [
    s.onlyLabel !== d.onlyLabel,
    landsOnAnyPr(s),
    s.fixMode === "all" && s.checksMode !== d.checksMode,
    s.reviewsPerDay !== d.reviewsPerDay,
    s.fixesPerDay !== d.fixesPerDay,
  ].filter(Boolean).length;
}

/** Why `Everything it can` cannot be chosen yet, past what stops any fix. */
export const NEEDS_CHECKS =
  "Add at least one check first, under Advanced: polvo runs them before a fix goes out.";

/**
 * Why each fix mode is greyed out, or null when it can be chosen. Off always can; the others need
 * what any fix needs (`autoFixBlocked`), and Everything it can also needs a check.
 */
export function fixModesBlocked(
  repo: Pick<GithubRepoDto, "settings" | "canPush" | "archived">,
  c?: Pick<GithubConnectionDto, "missing">,
): Record<GithubFixMode, string | null> {
  const any = autoFixBlocked(repo, c);
  return {
    off: null,
    small: any,
    all: any ?? (repo.settings.checks.length === 0 ? NEEDS_CHECKS : null),
  };
}

/** The Checks field shows once a fix mode can be chosen, or while one is on. */
export const showsFixSettings = (
  s: Pick<GithubRepoDto["settings"], "fixMode">,
  blocked: Record<GithubFixMode, string | null>,
): boolean => blocked.small === null || s.fixMode !== "off";

/** Said next to an empty answerers field (design §2.4, narrowed by #116). */
export const INSIDERS_ANSWER =
  "Whoever resolves the thread answers. Their comments, the pull request author's and those of the repository's owners, members and collaborators are read; nobody else's.";
export const STRICTER_ANSWERERS =
  "For a stricter rule, list the GitHub accounts whose answers count. Then only they can answer, and only their comments are read.";
/**
 * GitHub gives a comment's tie to the repository as the token sees it: a member whose organisation
 * membership is private can read as an outside contributor (#116).
 */
export const PRIVATE_MEMBERS =
  "A member whose organisation membership is private may look like an outsider to polvo. To have their comments count, in answers and in reviews, list them here with everyone else whose answers should count.";
/** Said next to a filled answerers field. */
export const LISTED_ANSWERERS =
  "GitHub logins, separated by commas. Only they can answer polvo's questions, and only their comments are read. The reviewer reads their comments on the pull request too.";

/** Lines typed into a list field: trimmed, blank lines dropped. */
const linesOf = (raw: string) =>
  raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

/** The Checks field as typed: one command per line, at most 5, else what is wrong. */
export function parseChecks(raw: string): { value: string[] } | { error: string } {
  const lines = linesOf(raw);
  if (lines.length > 5) return { error: "At most 5 commands." };
  const bad = lines.find((l) => !githubCheckCommand.safeParse(l).success);
  if (bad !== undefined) return { error: "A command is one line of at most 200 characters." };
  return { value: lines };
}

/** The answerers field as typed: GitHub logins, by line, comma or space; an @ is dropped. */
export function parseLogins(raw: string): { value: string[] } | { error: string } {
  const logins = raw
    .split(/[\s,]+/)
    .map((l) => l.replace(/^@/, ""))
    .filter(Boolean);
  if (logins.length > GITHUB_MAX_ANSWERERS) return { error: `At most ${GITHUB_MAX_ANSWERERS} people.` };
  const bad = logins.find((l) => !githubLogin.safeParse(l).success);
  if (bad !== undefined) return { error: `“${bad}” isn't a GitHub login.` };
  return { value: logins };
}

/** The repos whose name has every word of the search. */
export function filterRepos<T extends { fullName: string }>(list: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return list;
  return list.filter((r) => words.every((w) => r.fullName.toLowerCase().includes(w)));
}

/** The hint under "Only pull requests labelled" (#235). */
export const ONLY_LABEL_HINT = "Leave empty to review every pull request.";

/** The row's line while a label filter is on, so it shows with Advanced closed; null without one. */
export function onlyLabelLine(s: Pick<GithubRepoSettings, "autoReview" | "onlyLabel">): string | null {
  return s.autoReview && s.onlyLabel ? `Reviews only pull requests labelled “${s.onlyLabel}”.` : null;
}

/** The label as typed: trimmed, one line, at most 50 characters (`githubOnlyLabel`); "" for none. */
export function checkOnlyLabel(raw: string): { value: string } | { error: string } {
  const parsed = githubOnlyLabel.safeParse(raw);
  if (parsed.success) return { value: parsed.data };
  return { error: raw.trim().length > 50 ? "A label is at most 50 characters." : "A label is one line of text." };
}

/** A daily limit as typed: a whole number from 0 to the hard ceiling, else what is wrong. */
export function checkLimit(
  raw: string,
  which: "reviewsPerDay" | "fixesPerDay",
): { value: number } | { error: string } {
  const max = GITHUB_MAX_CAPS[which];
  const n = Number(raw.trim());
  if (raw.trim() === "" || !Number.isInteger(n) || n < 0 || n > max)
    return { error: `A whole number from 0 to ${max}.` };
  return { value: n };
}

/** "6 of 20 reviews, 2 of 5 fixes today", and whether a limit is reached. */
export function usageText(u: GithubRepoUsage | undefined): { text: string; full: boolean } | null {
  if (!u) return null;
  const full = u.reviews >= u.reviewsPerDay || u.fixes >= u.fixesPerDay;
  if (u.reviews >= u.reviewsPerDay)
    return {
      text: `Today's ${u.reviewsPerDay} reviews are used. More tomorrow.`,
      full,
    };
  if (u.fixes >= u.fixesPerDay)
    return { text: `Today's ${u.fixesPerDay} fixes are used. Reviews go on.`, full };
  return {
    text: `Today: ${u.reviews} of ${u.reviewsPerDay} reviews, ${u.fixes} of ${u.fixesPerDay} fixes`,
    full,
  };
}
