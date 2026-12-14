// What waits on the owner, for the automations' "Waiting on you" step (issues 221, 643): open
// review items, approvals still pending, pull request proposals waiting on an approval, and every
// open pull request the space's agents opened, each counted once however many records hold it.
//
// A pull request is known from up to four records, none of them complete alone: a child in
// `pr_open` (its link), the work watcher's row of a chat folder (`session_work`, which drops the
// link once the head is no longer in the chat's history, e.g. after a review loop fix commit), a
// proposal Polvo published, and the GitHub plugin's poll of the repository (`gh_prs`, which has
// every open pull request with its author). So the records are read, not GitHub: each record has
// the keys it is known by (`child:`, `proposal:`, `url:`), and records that share a key, also
// through a third record, are one thing (issue 313). A thing counts once when one of its records
// still waits. A pull request a record knows is merged, closed or a draft (it waits on its author
// then) does not wait; a record of an open pull request with no link of its own does not wait when
// every pull request its thing links is one of those. An approval card that asks to open a
// proposal's pull request carries the proposal's id in its binding, and is that proposal.
//
// Records nothing updates any more are not trusted to say a pull request is open, or that it is a
// draft (issue 344): the poll's rows of a repository no longer polled (paused, its poll failing or
// stopped), and a watcher row of a folder its chat no longer has (moved to the next segment, or
// removed) or not read for a day. Merged and closed are final, whoever says it.
import { bool, ts } from "../codec.js";
import type { Db } from "../db.js";
import { workFolderKept } from "../repos/work.js";
import { flag, now, parsed, stamp, strN } from "../repos/rows.js";
import { sql } from "../sql.js";
import type { Sql } from "../sql.js";
import { WAITING_PROPOSAL_STATES } from "../types.js";

type Row = Record<string, unknown>;

/**
 * How recent a record's last update must be to be read: a repository's last poll for its
 * `gh_prs` rows, the work watcher's last read for its `session_work` row (it reads one about once
 * a minute).
 */
export const POLL_FRESH_MS = 24 * 60 * 60_000;

const freshSince = (db: Db): unknown => ts.enc(new Date(now().getTime() - POLL_FRESH_MS), db.kind);

/**
 * `gh_prs p` rows of a repository the plugin still polls: not paused, its last poll recent and not
 * an error (a rate-limited poll keeps going, and the rows stay as the last good poll left them).
 */
const polled = (db: Db): Sql => sql`EXISTS (
  SELECT 1 FROM gh_repos r WHERE r.full_name = p.full_name
    AND r.paused = ${bool.enc(false, db.kind)}
    AND r.last_poll_outcome IN ('ok', 'not_modified', 'rate_limited')
    AND r.last_poll_at > ${freshSince(db)})`;

/** `session_work w` rows the watcher still reads: of a folder the chat has, read lately. */
const watched = (db: Db): Sql => sql`(w.seen_at > ${freshSince(db)} AND ${workFolderKept})`;

const urlKey = (v: unknown): string | null => {
  const url = strN(v);
  return url ? `url:${url.toLowerCase()}` : null;
};
const childKey = (v: unknown): string | null => (strN(v) ? `child:${strN(v)}` : null);

/**
 * One record. `waits`: waits on the owner as it is (a card, a review item, a proposal to
 * approve). `open`: says the pull request at `url` is open (null: it has no link of its own).
 * `known`: only ties its keys together.
 */
interface Rec {
  kind: "waits" | "open" | "known";
  url: string | null;
  keys: string[];
}
const rec = (kind: Rec["kind"], url: string | null, ...others: (string | null)[]): Rec => ({
  kind,
  url,
  keys: [...others, url].filter((k): k is string => k !== null),
});

/** Sets of keys joined by the records that hold them (union-find). */
function keyGroups() {
  const parent = new Map<string, string>();
  const root = (k: string): string => {
    if (!parent.has(k)) parent.set(k, k);
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    for (let c = k; c !== r;) {
      const next = parent.get(c)!;
      parent.set(c, r);
      c = next;
    }
    return r;
  };
  return {
    join(keys: string[]): void {
      const [first, ...rest] = keys.map(root);
      for (const r of rest) if (first !== undefined && r !== first) parent.set(r, first);
    },
    root,
  };
}

/** What waits on the owner as it is: cards, review items, proposals to approve. */
async function waitingRecords(db: Db): Promise<Rec[]> {
  // The app clock, as approvals are stamped and expired with (`decideApproval`, the sweeper). A
  // card that asks to open a proposal's pull request is that proposal (`binding.proposalId`).
  const changes = await db.all<Row>(sql`SELECT id FROM change_proposals WHERE state = 'open'`);
  const approvals = await db.all<Row>(sql`
    SELECT id, binding FROM approvals WHERE status = 'pending' AND expires_at > ${stamp(db.kind)}`);
  const review = await db.all<Row>(sql`
    SELECT r.id, r.child_id, c.pr_url FROM review_items r
      LEFT JOIN children c ON c.id = r.child_id
    WHERE r.state = 'open'`);
  // Proposals the owner has to approve: to publish, to try again, or to push new commits.
  const proposals = await db.all<Row>(sql`
    SELECT id, child_id, pr_url FROM pr_proposals
    WHERE state IN ${sql.in([...WAITING_PROPOSAL_STATES])}
      OR (state = 'open' AND pushed_sha IS NOT NULL AND pushed_sha <> tip_sha)`);
  return [
    ...changes.map((r) => rec("waits", null, `change:${String(r.id)}`)),
    ...approvals.map((r) => {
      const binding = parsed<unknown>(r.binding, db.kind);
      const proposalId =
        binding && typeof binding === "object" ? strN((binding as Row).proposalId) : null;
      const proposal = proposalId ? `proposal:${proposalId}` : null;
      return rec("waits", null, `approval:${String(r.id)}`, proposal);
    }),
    ...review.map((r) =>
      rec("waits", urlKey(r.pr_url), `review:${String(r.id)}`, childKey(r.child_id)),
    ),
    ...proposals.map((r) =>
      rec("waits", urlKey(r.pr_url), `proposal:${String(r.id)}`, childKey(r.child_id)),
    ),
  ];
}

/**
 * Pull requests as the records hold them, and the links of those some record knows do not wait:
 * merged or closed (final, whoever says it), or a draft (only as a record still updated says it).
 */
async function pullRecords(db: Db): Promise<{ recs: Rec[]; settled: Set<string> }> {
  const settled = new Set<string>();
  const recs: Rec[] = [];
  const children = await db.all<Row>(sql`
    SELECT id, pr_url FROM children WHERE state = 'pr_open' AND closed_at IS NULL`);
  for (const r of children) recs.push(rec("open", urlKey(r.pr_url), childKey(r.id)));

  const work = await db.all<Row>(sql`
    SELECT w.pr_url, w.pr_state, w.pr_draft, c.id AS child_id, ${watched(db)} AS watched
    FROM session_work w
      JOIN sessions s ON s.id = w.session_id
      LEFT JOIN children c ON c.child_thread_id = s.thread_id
    WHERE w.pr_url IS NOT NULL`);
  for (const r of work) {
    const url = urlKey(r.pr_url)!;
    const open = r.pr_state === "open";
    if (!open || (flag(r.watched) && flag(r.pr_draft))) settled.add(url);
    recs.push(rec(open && flag(r.watched) ? "open" : "known", url, childKey(r.child_id)));
  }

  const published = await db.all<Row>(sql`
    SELECT id, child_id, pr_url FROM pr_proposals WHERE state = 'open' AND pr_url IS NOT NULL`);
  for (const r of published)
    recs.push(rec("open", urlKey(r.pr_url), `proposal:${String(r.id)}`, childKey(r.child_id)));

  // The pull requests the GitHub plugin's own account opened (the account agents' `gh` uses) from a
  // branch Polvo named: with a person's token the account is that person, and their own pull
  // requests are not an agent's (the prefixes of the plugin's `isOwnBranch`). Only of a repository
  // still polled: nothing closes the rows of one that is not.
  const tracked = await db.all<Row>(sql`
    SELECT p.url, p.draft, p.closed_at, ${polled(db)} AS polled,
      (p.head_ref LIKE 'agent/%' OR p.head_ref LIKE 'polvo/%')
        AND EXISTS (SELECT 1 FROM gh_identity i WHERE i.login = p.author_login) AS ours
    FROM gh_prs p`);
  for (const r of tracked) {
    const url = urlKey(r.url)!;
    if (r.closed_at !== null || (flag(r.polled) && flag(r.draft))) settled.add(url);
    else if (flag(r.polled) && flag(r.ours)) recs.push(rec("open", url));
  }
  return { recs, settled };
}

/** How many things wait on the owner now. A pure read. */
export async function countAwaitingOwner(db: Db): Promise<number> {
  const pulls = await pullRecords(db);
  const recs = [...(await waitingRecords(db)), ...pulls.recs];
  const groups = keyGroups();
  for (const r of recs) groups.join(r.keys);
  // Per thing: the links of its pull requests, and whether one of them may still be open.
  const linksOf = new Map<string, { any: boolean; unsettled: boolean }>();
  for (const r of recs) {
    if (!r.url || r.keys.length === 0) continue;
    const g = groups.root(r.url);
    const links = linksOf.get(g) ?? { any: false, unsettled: false };
    links.any = true;
    if (!pulls.settled.has(r.url)) links.unsettled = true;
    linksOf.set(g, links);
  }
  const waiting = new Set<string>();
  for (const r of recs) {
    if (r.kind === "known" || r.keys.length === 0) continue;
    const g = groups.root(r.keys[0]!);
    const links = linksOf.get(g);
    const waits =
      r.kind === "waits" || (r.url ? !pulls.settled.has(r.url) : !links?.any || links.unsettled);
    if (waits) waiting.add(g);
  }
  return waiting.size;
}
