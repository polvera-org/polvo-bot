// The daily caps on a pull request (#451): a review or fix that today's cap for the repo refused
// says so on the PR, in one comment per PR, with when it is tried again in the space's time zone.
// The same day says nothing more (a re-poll, a new head, a second refusal); another day, or
// another kind (`CapKind`), rewrites that comment rather than adding one. A fork's review stays quiet (#116):
// an outsider's pull request is not told the owner's limits.
import { listGhRuns, type GhRun } from "@polvo/db/github";

import { unreadableAs } from "./reads.js";
import { botIdOrNull, withApi, type Scope } from "./scope.js";
import { dayOf, nextMidnight, skippedAt, zoneOf } from "./store.js";

/** What the cap held back: a review (tried again after midnight), or a fix, tried again or not. */
export type CapKind = "review" | "fix" | "fix_again";

/**
 * The day and kind a cap comment speaks for: one per PR, rewritten when either changes. The kind
 * is the `CapKind`, so a fix of findings and a fix of answers capped the same day, which say
 * different things, each rewrite it.
 */
export const capDayMarker = (kind: CapKind, day: string) => `<!-- polvo:cap-day kind=${kind} day=${day} -->`;
export const CAP_DAY_MARKER_RE = /<!-- polvo:cap-day kind=(review|fix|fix_again) day=(\d{4}-\d{2}-\d{2}) -->/;
/** Matches `POLVO_MARKER_RE`, so the comment never reaches a prompt as someone's words. */
export const capMarker = (ledgerId: string) => `<!-- polvo:cap run=${ledgerId} -->`;

/** `2026-11-11 00:00 (America/Maceio)`: the next local midnight after `at`. */
export function midnightWords(at: Date, timezone: string): string {
  const zone = zoneOf(timezone);
  return `${dayOf(nextMidnight(at, zone), zone)} 00:00 (${zone})`;
}

/** The comment's heading, like the other posts' (`### Review rounds used`). */
export function capHeading(kind: CapKind): string {
  switch (kind) {
    case "review":
      return "### Review waits for tomorrow";
    case "fix_again":
      return "### Fix waits for tomorrow";
    case "fix":
      return "### Fix did not run";
  }
}

/**
 * The comment's text. `perDay` the cap that was reached; `at` when it was. Reviewing says
 * `[auto-review]`, fixing `[auto-fix]`, like every other post (`markdown.ts`).
 */
export function capText(o: { kind: CapKind; perDay: number; at: Date; timezone: string }): string {
  const after = midnightWords(o.at, o.timezone);
  const where = "in the review bot's settings for this repo";
  switch (o.kind) {
    case "review":
      return `[auto-review] waits for tomorrow: today's ${o.perDay} reviews for this repo are used. It is tried again after midnight, ${after}. To review more pull requests a day, raise Reviews a day ${where}.`;
    case "fix_again":
      return `[auto-fix] waits for tomorrow: today's ${o.perDay} fix runs for this repo are used. It is tried again after midnight, ${after}. To fix more pull requests a day, raise Fixes a day ${where}.`;
    case "fix":
      return `[auto-fix] did not run: today's ${o.perDay} fix runs for this repo are used. It is tried again by itself after midnight, ${after}; no new commit is needed. To fix more pull requests a day, raise Fixes a day ${where}.`;
  }
}

export const buildCapComment = (o: { kind: CapKind; perDay: number; at: Date; timezone: string; ledgerId: string; day: string }) =>
  [capHeading(o.kind), "", capText(o), "", capMarker(o.ledgerId), capDayMarker(o.kind, o.day)].join("\n");

/**
 * An earlier `daily_cap` review row that said so on the PR, or would have: an automation's (a
 * tool's or the owner's says nothing, `sayCapped`), never a fork's. Fix rows are not counted: the
 * ledger does not tell a fix of findings (`fix`) from one of answers (`fix_again`), which say
 * different things, so a capped fix always reads the comment's own day marker.
 */
const saidBefore = (r: GhRun, row: GhRun): boolean =>
  r.id !== row.id && r.kind === "review" && row.kind === "review" && r.reason === "daily_cap" && r.automationId !== null && !r.fromFork;

/**
 * Says on the PR that today's cap held back `row` (a `daily_cap` skip). Nothing when an earlier
 * `daily_cap` review of the same PR from the same local day already said so (`saidBefore`: a
 * ledger read, GitHub is not asked), or the bot's cap comment already speaks for this day and
 * kind. Never fails the run; a failure is logged.
 */
export async function sayDailyCap(
  s: Scope,
  o: { repo: string; prNumber: number; row: GhRun; kind: CapKind; perDay: number },
): Promise<void> {
  const at = { repo: o.repo, pr: o.prNumber };
  try {
    const zone = zoneOf(s.space.timezone);
    const when = skippedAt(o.row);
    const day = dayOf(when, zone);
    const runs = await listGhRuns(s.space, { fullName: o.repo, prNumber: o.prNumber, limit: 100 });
    const before = (r: GhRun) =>
      r.createdAt < o.row.createdAt || (r.createdAt.getTime() === o.row.createdAt.getTime() && r.id < o.row.id);
    if (runs.some((r) => saidBefore(r, o.row) && before(r) && dayOf(skippedAt(r), zone) === day)) return;
    const bot = await botIdOrNull(s);
    const said = await withApi(s, (api) => api.comments(o.repo, o.prNumber)).catch(unreadableAs(s, { ...at, source: "comments" }, null));
    if (!said) return;
    const mine = said.filter((k) => k.user?.id === bot && CAP_DAY_MARKER_RE.test(k.body ?? ""));
    if (mine.some((k) => (k.body ?? "").includes(capDayMarker(o.kind, day)))) return;
    const body = buildCapComment({ kind: o.kind, perDay: o.perDay, at: when, timezone: zone, ledgerId: o.row.id, day });
    const last = mine[mine.length - 1];
    if (last) await withApi(s, (api) => api.editComment(o.repo, last.id, body));
    else await withApi(s, (api) => api.comment(o.repo, o.prNumber, body));
  } catch (err) {
    s.ctx.log.warn({ err, ...at, sha: o.row.headSha }, "github: could not say the daily cap held the pull request back");
  }
}
