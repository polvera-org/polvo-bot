import type { GithubConnectionDto, GithubRepoDto } from "@polvo/shared";
import type { StatusTone } from "@polvo/ui";

/**
 * The GitHub place's words and the rules behind them, kept apart from the view so the tests can
 * read them. Everything GitHub sent (names, logins) is shown as plain text.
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

/** "Branch main · Can push": what a repository's row says under its name. */
export function repoLine(repo: Pick<GithubRepoDto, "defaultBranch" | "canPush">): string {
  return `Branch ${repo.defaultBranch} · ${repo.canPush ? "Can push" : "Read only"}`;
}

/** The repository's page on GitHub. */
export const repoHref = (fullName: string): string => `https://github.com/${fullName}`;

/** The repos whose name has every word of the search. */
export function filterRepos<T extends { fullName: string }>(list: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return list;
  return list.filter((r) => words.every((w) => r.fullName.toLowerCase().includes(w)));
}
