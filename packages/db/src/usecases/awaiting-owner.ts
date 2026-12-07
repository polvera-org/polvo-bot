// What waits on the owner, for `work_status` (issue 221): open review items, approvals still
// pending, pull request proposals waiting on an approval, and every open pull request the space's
// agents opened, each counted once however many records hold it.
//
// A pull request is known from up to four records, none of them complete alone: a child in
// `pr_open` (its link), the work watcher's row of a chat folder (`session_work`, which drops the
// link once the head is no longer in the chat's history, e.g. after a review loop fix commit), a
// proposal Polvo published, and the GitHub plugin's poll of the repository (`gh_prs`, which has
// every open pull request with its author). So the records are read, not GitHub: each becomes a
// thing with the keys it is known by (`child:`, `proposal:`, `url:`), and a thing counts only when
// none of its keys was counted before. A pull request a record knows is merged, closed or a draft
// (it waits on its author then) does not count.
import type { Db } from "../db.js";
import { flag, num, stamp, strN } from "../repos/rows.js";
import { sql } from "../sql.js";
import { WAITING_PROPOSAL_STATES } from "../types.js";

type Row = Record<string, unknown>;

const urlKey = (v: unknown): string | null => {
  const url = strN(v);
  return url ? `url:${url.toLowerCase()}` : null;
};
const childKey = (v: unknown): string | null => (strN(v) ? `child:${strN(v)}` : null);

/** Counts things once: `add` is true when none of the thing's keys was seen before. */
function onceCounter() {
  const seen = new Set<string>();
  let n = 0;
  return {
    add(...keys: (string | null)[]): void {
      const known = keys.filter((k): k is string => k !== null);
      if (!known.some((k) => seen.has(k))) n++;
      for (const k of known) seen.add(k);
    },
    get count() {
      return n;
    },
  };
}

/** Pull requests some record knows are not waiting on the owner: ended, or a draft. */
async function settledPulls(db: Db): Promise<Set<string>> {
  const out = new Set<string>();
  const work = await db.all<Row>(sql`
    SELECT pr_url, pr_state, pr_draft FROM session_work WHERE pr_url IS NOT NULL`);
  for (const r of work) if (r.pr_state !== "open" || flag(r.pr_draft)) out.add(urlKey(r.pr_url)!);
  const tracked = await db.all<Row>(sql`SELECT url, draft, closed_at FROM gh_prs`);
  for (const r of tracked) if (r.closed_at !== null || flag(r.draft)) out.add(urlKey(r.url)!);
  return out;
}

/** An open pull request as one record holds it: its link, and every key it is known by. */
interface Pull {
  url: string | null;
  keys: (string | null)[];
}
const pull = (url: string | null, ...others: (string | null)[]): Pull => ({
  url,
  keys: [...others, url],
});

/** Open pull requests as the records hold them. */
async function openPulls(db: Db): Promise<Pull[]> {
  const children = await db.all<Row>(sql`
    SELECT id, pr_url FROM children WHERE state = 'pr_open' AND closed_at IS NULL`);
  const work = await db.all<Row>(sql`
    SELECT w.pr_url, c.id AS child_id FROM session_work w
      JOIN sessions s ON s.id = w.session_id
      LEFT JOIN children c ON c.child_thread_id = s.thread_id
    WHERE w.pr_state = 'open' AND w.pr_url IS NOT NULL`);
  const published = await db.all<Row>(sql`
    SELECT id, child_id, pr_url FROM pr_proposals WHERE state = 'open' AND pr_url IS NOT NULL`);
  // The pull requests the GitHub plugin's own account opened: the account agents' `gh` uses.
  const tracked = await db.all<Row>(sql`
    SELECT p.url FROM gh_prs p JOIN gh_identity i ON i.login = p.author_login
    WHERE p.closed_at IS NULL`);
  return [
    ...children.map((r) => pull(urlKey(r.pr_url), childKey(r.id))),
    ...work.map((r) => pull(urlKey(r.pr_url), childKey(r.child_id))),
    ...published.map((r) =>
      pull(urlKey(r.pr_url), `proposal:${String(r.id)}`, childKey(r.child_id)),
    ),
    ...tracked.map((r) => pull(urlKey(r.url))),
  ];
}

/** How many things wait on the owner now. A pure read. */
export async function countAwaitingOwner(db: Db): Promise<number> {
  const once = onceCounter();
  // The app clock, as approvals are stamped and expired with (`decideApproval`, the sweeper).
  const approvals = await db.one<{ n: unknown }>(sql`
    SELECT count(*) AS n FROM approvals WHERE status = 'pending' AND expires_at > ${stamp(db.kind)}`);
  const review = await db.all<Row>(sql`
    SELECT r.id, r.child_id, c.pr_url FROM review_items r
      LEFT JOIN children c ON c.id = r.child_id
    WHERE r.state = 'open'`);
  for (const r of review)
    once.add(`review:${String(r.id)}`, childKey(r.child_id), urlKey(r.pr_url));
  // Proposals the owner has to approve: to publish, to try again, or to push new commits.
  const waiting = await db.all<Row>(sql`
    SELECT id, child_id, pr_url FROM pr_proposals
    WHERE state IN ${sql.in([...WAITING_PROPOSAL_STATES])}
      OR (state = 'open' AND pushed_sha IS NOT NULL AND pushed_sha <> tip_sha)`);
  for (const r of waiting)
    once.add(`proposal:${String(r.id)}`, childKey(r.child_id), urlKey(r.pr_url));
  const settled = await settledPulls(db);
  for (const p of await openPulls(db)) if (!(p.url && settled.has(p.url))) once.add(...p.keys);
  return num(approvals?.n ?? 0) + once.count;
}
