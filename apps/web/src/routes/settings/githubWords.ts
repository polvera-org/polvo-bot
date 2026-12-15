import type { AgentAvatarState, StatusTone } from "@polvo/ui";
import type {
  GithubConnectionDto,
  GithubRepoDto,
  GithubRepoUsage,
  GithubRunDto,
} from "@polvo/shared";

/**
 * The GitHub screen's words and the rules behind them, kept apart from the view so the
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
 * What a repo's row says first, when it is not the latest run: paused, or that no automation
 * watches it (connecting GitHub installs none, #622). Null: the latest run says it.
 */
export function repoLine(repo: Pick<GithubRepoDto, "paused" | "automations">): string | null {
  if (repo.paused) return "Paused. Nothing runs here, your own automations included.";
  if (repo.automations.length === 0)
    return "No automation watches it. Make one in Automations with a GitHub trigger.";
  return null;
}

/** The repos whose name has every word of the search. */
export function filterRepos<T extends { fullName: string }>(list: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return list;
  return list.filter((r) => words.every((w) => r.fullName.toLowerCase().includes(w)));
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
