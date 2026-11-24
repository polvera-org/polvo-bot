import { and, desc, eq, inArray, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm";

import type { TenantDb } from "../pg/pool.js";
import { ghChecks, ghDaily, ghIdentity, ghPrs, ghQuestions, ghRepos, ghRuns } from "../schema/github.js";
import { defined, one } from "./util.js";

/**
 * Base repositories for the GitHub plugin's tables (contract G7). `packages/plugins/github` calls
 * these inside `withSpaceDb` / `withSpaceTx`; a handle is never held across a network call.
 */

export type GhRepo = typeof ghRepos.$inferSelect;
export type GhPr = typeof ghPrs.$inferSelect;
export type GhRun = typeof ghRuns.$inferSelect;
export type GhNewRun = typeof ghRuns.$inferInsert;
export type GhDaily = typeof ghDaily.$inferSelect;
export type GhIdentity = typeof ghIdentity.$inferSelect;
export type GhChecks = typeof ghChecks.$inferSelect;
export type GhQuestion = typeof ghQuestions.$inferSelect;
export type GhNewQuestion = typeof ghQuestions.$inferInsert;

const TERMINAL = ["posted", "fixed", "escalated", "skipped", "failed"];

// ── identity ────────────────────────────────────────────────────────────────

export async function getGhIdentity(db: TenantDb): Promise<GhIdentity | null> {
  const [row] = await db.select().from(ghIdentity).where(eq(ghIdentity.id, 1));
  return row ?? null;
}

export async function saveGhIdentity(
  db: TenantDb,
  v: Omit<typeof ghIdentity.$inferInsert, "id">,
): Promise<GhIdentity> {
  return one(
    await db
      .insert(ghIdentity)
      .values({ ...v, id: 1 })
      .onConflictDoUpdate({ target: ghIdentity.id, set: v })
      .returning(),
    "upsert gh_identity",
  );
}

export async function clearGhIdentity(db: TenantDb): Promise<void> {
  await db.delete(ghIdentity).where(eq(ghIdentity.id, 1));
}

// ── repos ───────────────────────────────────────────────────────────────────

export async function getGhRepo(db: TenantDb, fullName: string): Promise<GhRepo | null> {
  const [row] = await db.select().from(ghRepos).where(eq(ghRepos.fullName, fullName));
  return row ?? null;
}

export function listGhRepos(db: TenantDb): Promise<GhRepo[]> {
  return db.select().from(ghRepos).orderBy(ghRepos.fullName);
}

/** Creates the row if missing, then applies the patch (`undefined` fields untouched). */
export async function upsertGhRepo(
  db: TenantDb,
  fullName: string,
  patch: Partial<Omit<GhRepo, "fullName" | "updatedAt">> = {},
): Promise<GhRepo> {
  const set = { ...defined(patch), updatedAt: new Date() };
  return one(
    await db
      .insert(ghRepos)
      .values({ fullName, ...set })
      .onConflictDoUpdate({ target: ghRepos.fullName, set })
      .returning(),
    "upsert gh_repos",
  );
}

// ── pull requests ───────────────────────────────────────────────────────────

export async function getGhPr(db: TenantDb, fullName: string, number: number): Promise<GhPr | null> {
  const [row] = await db
    .select()
    .from(ghPrs)
    .where(and(eq(ghPrs.fullName, fullName), eq(ghPrs.number, number)));
  return row ?? null;
}

/** Open PRs of a repo, newest head first. */
export function listOpenGhPrs(db: TenantDb, fullName: string): Promise<GhPr[]> {
  return db
    .select()
    .from(ghPrs)
    .where(and(eq(ghPrs.fullName, fullName), isNull(ghPrs.closedAt)))
    .orderBy(desc(ghPrs.firstSeenHeadAt), desc(ghPrs.number));
}

/**
 * Every open PR the plugin knows, across repos, for the Review page: those whose questions wait,
 * whose head a review found ready, or that a fix or the loop's caps left something on.
 */
export function listOpenGhPrsAll(db: TenantDb): Promise<GhPr[]> {
  return db
    .select()
    .from(ghPrs)
    .where(isNull(ghPrs.closedAt))
    .orderBy(ghPrs.fullName, ghPrs.number);
}

export interface GhPrSeen {
  fullName: string;
  number: number;
  headSha: string;
  headRef: string;
  baseRef: string;
  fromFork: boolean;
  draft: boolean;
  title: string;
  url: string;
  authorLogin: string;
}

/**
 * Records a PR as seen at `at`. A new PR is `opened`; a new head is `new_commit` and restarts the
 * debounce; a draft that became ready is `ready_for_review`. Anything else keeps the row's event
 * and first-seen time. Reopened PRs count as seen again.
 */
export async function seeGhPr(db: TenantDb, pr: GhPrSeen, at: Date): Promise<GhPr> {
  const prev = await getGhPr(db, pr.fullName, pr.number);
  if (!prev) {
    return one(
      await db
        .insert(ghPrs)
        .values({ ...pr, event: "opened", firstSeenHeadAt: at, updatedAt: at })
        .onConflictDoNothing()
        .returning(),
      "insert gh_prs",
    );
  }
  const newHead = prev.headSha !== pr.headSha;
  const ready = !newHead && prev.draft && !pr.draft;
  const event = newHead ? "new_commit" : ready ? "ready_for_review" : prev.event;
  return one(
    await db
      .update(ghPrs)
      .set({
        ...pr,
        event,
        closedAt: null,
        updatedAt: at,
        ...(newHead || prev.closedAt ? { firstSeenHeadAt: at, headOwn: null } : {}),
      })
      .where(and(eq(ghPrs.fullName, pr.fullName), eq(ghPrs.number, pr.number)))
      .returning(),
    "update gh_prs",
  );
}

/** Marks the repo's PRs that are no longer open as closed. */
export async function closeGhPrsExcept(
  db: TenantDb,
  fullName: string,
  open: number[],
  at: Date,
): Promise<void> {
  await db
    .update(ghPrs)
    .set({ closedAt: at })
    .where(
      and(
        eq(ghPrs.fullName, fullName),
        isNull(ghPrs.closedAt),
        ...(open.length ? [notInArray(ghPrs.number, open)] : []),
      ),
    );
}

export async function setGhPrHeadOwn(
  db: TenantDb,
  fullName: string,
  number: number,
  headSha: string,
  own: boolean,
): Promise<void> {
  await db
    .update(ghPrs)
    .set({ headOwn: own })
    .where(and(eq(ghPrs.fullName, fullName), eq(ghPrs.number, number), eq(ghPrs.headSha, headSha)));
}

/**
 * Records that a review found `headSha` ready to merge (github-autofix design §2.6), only while the
 * PR is still at that head. A later head leaves it behind, so the Review entry closes by itself.
 */
export async function setGhPrReady(db: TenantDb, fullName: string, number: number, headSha: string): Promise<boolean> {
  const rows = await db
    .update(ghPrs)
    .set({ readySha: headSha })
    .where(and(eq(ghPrs.fullName, fullName), eq(ghPrs.number, number), eq(ghPrs.headSha, headSha)))
    .returning({ number: ghPrs.number });
  return rows.length > 0;
}

/** What `setGhPrCi` may change: the CI watch's columns (github-loop design §3.2). */
export type GhPrCiPatch = Partial<
  Pick<GhPr, "ciSha" | "ciState" | "ciCheckedAt" | "ciNextAt" | "ciReranSha" | "ciFiredSha">
>;

/**
 * Takes one base sync of a PR (github-loop design §4.3): `gh_prs.syncs` under `perPr` and, for a
 * sync that runs an agent (`daily`), one of the day's fix runs under `perDay`. Both or neither, in
 * the caller's transaction. A PR the trigger never saw has no row and is under its cap.
 */
export async function takeGhSync(
  db: TenantDb,
  q: { fullName: string; prNumber: number; perPr: number; daily?: { day: string; perDay: number } },
): Promise<"daily_cap" | "sync_cap" | null> {
  if (q.perPr <= 0) return "sync_cap";
  if (q.daily) {
    if (q.daily.perDay <= 0) return "daily_cap";
    const daily = await db.execute<{ n: number }>(sql`
      insert into gh_daily (full_name, day, fixes) values (${q.fullName}, ${q.daily.day}, 1)
      on conflict (full_name, day) do update set fixes = gh_daily.fixes + 1
        where gh_daily.fixes < ${q.daily.perDay}
      returning fixes as n`);
    if (daily.rows.length === 0) return "daily_cap";
  }
  const pr = await db.execute<{ n: number }>(sql`
    update gh_prs set syncs = syncs + 1
     where full_name = ${q.fullName} and number = ${q.prNumber} and syncs < ${q.perPr}
    returning syncs as n`);
  if (pr.rows.length === 0 && (await getGhPr(db, q.fullName, q.prNumber))) return "sync_cap";
  return null;
}

/**
 * Records what the CI watch learned of a PR's head. Only while the PR is still at `headSha`: a
 * newer head is the next tick's business, so a slow read never lands on it.
 */
export async function setGhPrCi(
  db: TenantDb,
  fullName: string,
  number: number,
  headSha: string,
  patch: GhPrCiPatch,
): Promise<boolean> {
  const rows = await db
    .update(ghPrs)
    .set(patch)
    .where(and(eq(ghPrs.fullName, fullName), eq(ghPrs.number, number), eq(ghPrs.headSha, headSha)))
    .returning({ number: ghPrs.number });
  return rows.length > 0;
}

/**
 * Open PRs whose CI is due a look at `now`, oldest look first: a head never read, or one whose
 * `ci_next_at` has come (the watch sets it while CI is pending, and while a red head waits to fire;
 * null when it is done with the head). Forks too: the caller decides what a fork gets.
 */
export function listGhPrsCiDue(db: TenantDb, fullName: string, now: Date): Promise<GhPr[]> {
  return db
    .select()
    .from(ghPrs)
    .where(
      and(
        eq(ghPrs.fullName, fullName),
        isNull(ghPrs.closedAt),
        or(isNull(ghPrs.ciSha), sql`${ghPrs.ciSha} <> ${ghPrs.headSha}`, lte(ghPrs.ciNextAt, now)),
      ),
    )
    .orderBy(sql`${ghPrs.ciCheckedAt} asc nulls first`, desc(ghPrs.number));
}

/**
 * Whether some pull request of the repo, open or closed, had GitHub CI on its head (a state the CI
 * watch read that was neither `none` nor `unknown`): the repo has workflows that run on PRs.
 */
export async function ghRepoHasCi(db: TenantDb, fullName: string): Promise<boolean> {
  const rows = await db
    .select({ n: ghPrs.number })
    .from(ghPrs)
    .where(and(eq(ghPrs.fullName, fullName), inArray(ghPrs.ciState, ["pending", "green", "red"])))
    .limit(1);
  return rows.length > 0;
}

export async function setGhPrRerun(
  db: TenantDb,
  fullName: string,
  number: number,
  sha: string | null,
): Promise<void> {
  await db
    .update(ghPrs)
    .set({ rerunSha: sha })
    .where(and(eq(ghPrs.fullName, fullName), eq(ghPrs.number, number)));
}

// ── runs (the ledger) ───────────────────────────────────────────────────────

export async function getGhRun(db: TenantDb, id: string): Promise<GhRun | null> {
  const [row] = await db.select().from(ghRuns).where(eq(ghRuns.id, id));
  return row ?? null;
}

/** The row a node already wrote in this automation run, if any. */
export async function findGhRunOfNode(
  db: TenantDb,
  q: { automationRunId: string; nodeId: string; kind: string },
): Promise<GhRun | null> {
  const [row] = await db
    .select()
    .from(ghRuns)
    .where(
      and(
        eq(ghRuns.automationRunId, q.automationRunId),
        eq(ghRuns.nodeId, q.nodeId),
        eq(ghRuns.kind, q.kind),
      ),
    );
  return row ?? null;
}

/** A non-skipped automation row for this head: the duplicate rule (contract §2.2, gate 4). */
export async function findGhRunForHead(
  db: TenantDb,
  q: { automationId: string; fullName: string; prNumber: number; headSha: string; kind: string },
): Promise<GhRun | null> {
  const [row] = await db
    .select()
    .from(ghRuns)
    .where(
      and(
        eq(ghRuns.automationId, q.automationId),
        eq(ghRuns.fullName, q.fullName),
        eq(ghRuns.prNumber, q.prNumber),
        eq(ghRuns.headSha, q.headSha),
        eq(ghRuns.kind, q.kind),
        eq(ghRuns.source, "automation"),
        sql`${ghRuns.state} not in ('skipped', 'failed')`,
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function insertGhRun(db: TenantDb, row: GhNewRun): Promise<GhRun> {
  return one(await db.insert(ghRuns).values(row).returning(), "insert gh_runs");
}

/** Updates a row that is not terminal yet. Null: it was terminal (or gone), nothing changed. */
export async function updateGhRun(
  db: TenantDb,
  id: string,
  patch: Partial<Omit<GhRun, "id" | "createdAt">>,
): Promise<GhRun | null> {
  const [row] = await db
    .update(ghRuns)
    .set(defined(patch))
    .where(and(eq(ghRuns.id, id), notInArray(ghRuns.state, TERMINAL)))
    .returning();
  return row ?? null;
}

/** Sets fields that may change after a row is terminal: the approval of an escalated review. */
export async function setGhRunApproval(
  db: TenantDb,
  id: string,
  approvalId: string,
): Promise<void> {
  await db.update(ghRuns).set({ approvalId }).where(eq(ghRuns.id, id));
}

/** Newest first. `cursor` is `<createdAt ISO>|<id>` of the last row of the previous page. */
export async function listGhRuns(
  db: TenantDb,
  q: { fullName?: string; prNumber?: number; limit: number; cursor?: { at: Date; id: string } },
): Promise<GhRun[]> {
  return db
    .select()
    .from(ghRuns)
    .where(
      and(
        q.fullName ? eq(ghRuns.fullName, q.fullName) : undefined,
        q.prNumber ? eq(ghRuns.prNumber, q.prNumber) : undefined,
        q.cursor
          ? or(
              lt(ghRuns.createdAt, q.cursor.at),
              and(eq(ghRuns.createdAt, q.cursor.at), lt(ghRuns.id, q.cursor.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(ghRuns.createdAt), desc(ghRuns.id))
    .limit(q.limit);
}

export async function countGhRunsByState(
  db: TenantDb,
  states: string[],
): Promise<Record<string, number>> {
  const rows = await db
    .select({ state: ghRuns.state, n: sql<number>`count(*)::int` })
    .from(ghRuns)
    .where(inArray(ghRuns.state, states))
    .groupBy(ghRuns.state);
  return Object.fromEntries(rows.map((r) => [r.state, r.n]));
}

/** True when a fix of this plugin opened the pull request at `prUrl` (a stacked fix PR). */
export async function isGhFixPr(db: TenantDb, fullName: string, prUrl: string): Promise<boolean> {
  const [row] = await db
    .select({ id: ghRuns.id })
    .from(ghRuns)
    .where(and(eq(ghRuns.fullName, fullName), eq(ghRuns.kind, "fix"), sql`lower(${ghRuns.fixPrUrl}) = ${prUrl.toLowerCase()}`))
    .limit(1);
  return row !== undefined;
}

// ── check results ───────────────────────────────────────────────────────────

/** The cached check results of a head for one command list, or null. */
export async function getGhChecks(
  db: TenantDb,
  q: { fullName: string; headSha: string; commandsHash: string },
): Promise<GhChecks | null> {
  const [row] = await db
    .select()
    .from(ghChecks)
    .where(
      and(
        eq(ghChecks.fullName, q.fullName),
        eq(ghChecks.headSha, q.headSha),
        eq(ghChecks.commandsHash, q.commandsHash),
      ),
    );
  return row ?? null;
}

/** The newest check results recorded for a head, for any command list, or null. */
export async function latestGhChecksOfHead(db: TenantDb, fullName: string, headSha: string): Promise<GhChecks | null> {
  const [row] = await db
    .select()
    .from(ghChecks)
    .where(and(eq(ghChecks.fullName, fullName), eq(ghChecks.headSha, headSha)))
    .orderBy(desc(ghChecks.ranAt))
    .limit(1);
  return row ?? null;
}

/** Records a head's check results; a later run of the same head and commands replaces them. */
export async function saveGhChecks(
  db: TenantDb,
  v: { fullName: string; headSha: string; commandsHash: string; results: unknown; ranAt?: Date },
): Promise<GhChecks> {
  const set = { results: v.results, ranAt: v.ranAt ?? new Date() };
  return one(
    await db
      .insert(ghChecks)
      .values({ ...v, ...set })
      .onConflictDoUpdate({
        target: [ghChecks.fullName, ghChecks.headSha, ghChecks.commandsHash],
        set,
      })
      .returning(),
    "upsert gh_checks",
  );
}

// ── questions ───────────────────────────────────────────────────────────────

/**
 * Records a review's questions, one per finding; a finding already asked keeps its row. Answers
 * every row of those findings, new or not, by finding index.
 */
export async function insertGhQuestions(db: TenantDb, rows: GhNewQuestion[]): Promise<GhQuestion[]> {
  if (!rows.length) return [];
  await db.insert(ghQuestions).values(rows).onConflictDoNothing();
  const reviews = [...new Set(rows.map((r) => r.reviewRunId))];
  return db
    .select()
    .from(ghQuestions)
    .where(inArray(ghQuestions.reviewRunId, reviews))
    .orderBy(ghQuestions.reviewRunId, ghQuestions.findingIndex);
}

/** A PR's questions, oldest first; `states` narrows them. */
export function listGhQuestions(
  db: TenantDb,
  q: { fullName: string; prNumber: number; states?: string[] },
): Promise<GhQuestion[]> {
  return db
    .select()
    .from(ghQuestions)
    .where(
      and(
        eq(ghQuestions.fullName, q.fullName),
        eq(ghQuestions.prNumber, q.prNumber),
        q.states ? inArray(ghQuestions.state, q.states) : undefined,
      ),
    )
    .orderBy(ghQuestions.askedAt, ghQuestions.findingIndex);
}

export function getGhQuestions(db: TenantDb, ids: string[]): Promise<GhQuestion[]> {
  if (!ids.length) return Promise.resolve([]);
  return db
    .select()
    .from(ghQuestions)
    .where(inArray(ghQuestions.id, ids))
    .orderBy(ghQuestions.askedAt, ghQuestions.findingIndex);
}

/**
 * Updates a question. With `from`, only while its state is one of them (a state change happens
 * once). Null: nothing changed.
 */
export async function updateGhQuestion(
  db: TenantDb,
  id: string,
  patch: Partial<Omit<GhQuestion, "id" | "fullName" | "prNumber" | "reviewRunId" | "findingIndex">>,
  from?: string[],
): Promise<GhQuestion | null> {
  const [row] = await db
    .update(ghQuestions)
    .set(defined(patch))
    .where(and(eq(ghQuestions.id, id), from ? inArray(ghQuestions.state, from) : undefined))
    .returning();
  return row ?? null;
}

/**
 * Records that an answer fired a fix (review m1): `at` is the answer's time as the trigger read
 * it (`answered_at`, else `asked_at`). Only a newer answer, or a deferred one, fires again.
 */
export async function markGhQuestionsFired(db: TenantDb, fired: { id: string; at: Date }[]): Promise<void> {
  for (const f of fired)
    await db.update(ghQuestions).set({ firedAnswerAt: f.at }).where(eq(ghQuestions.id, f.id));
}

/** Sets the PR's `open_questions` to its questions still `asked`, and answers that count. */
export async function syncGhPrOpenQuestions(db: TenantDb, fullName: string, prNumber: number): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(ghQuestions)
    .where(and(eq(ghQuestions.fullName, fullName), eq(ghQuestions.prNumber, prNumber), eq(ghQuestions.state, "asked")));
  const n = row?.n ?? 0;
  await db
    .update(ghPrs)
    .set({ openQuestions: n })
    .where(and(eq(ghPrs.fullName, fullName), eq(ghPrs.number, prNumber)));
  return n;
}

// ── counters ────────────────────────────────────────────────────────────────

export function listGhDaily(db: TenantDb, day: string): Promise<GhDaily[]> {
  return db.select().from(ghDaily).where(eq(ghDaily.day, day)).orderBy(ghDaily.fullName);
}

export async function getGhDaily(db: TenantDb, fullName: string, day: string): Promise<GhDaily> {
  const [row] = await db
    .select()
    .from(ghDaily)
    .where(and(eq(ghDaily.fullName, fullName), eq(ghDaily.day, day)));
  return row ?? { fullName, day, reviews: 0, fixes: 0 };
}

/**
 * Takes one review (or fix) from the repo's daily counter and the PR's counter, each under its
 * cap. Returns which cap refused, or null when both were taken. Run it in a transaction and roll
 * back when it answers a cap: the daily count may already have gone up. Both rows are locked by
 * the writes, so two takers serialize.
 */
export async function takeGhQuota(
  db: TenantDb,
  q: {
    fullName: string;
    prNumber: number;
    day: string;
    kind: "review" | "fix";
    perDay: number;
    perPr: number;
  },
): Promise<"daily_cap" | "pr_cap" | null> {
  const col = q.kind === "review" ? "reviews" : "fixes";
  const prCol = q.kind === "review" ? "reviews" : "fix_prs";
  if (q.perDay <= 0) return "daily_cap";
  if (q.perPr <= 0) return "pr_cap";
  const daily = await db.execute<{ n: number }>(sql`
    insert into gh_daily (full_name, day, ${sql.raw(col)}) values (${q.fullName}, ${q.day}, 1)
    on conflict (full_name, day) do update set ${sql.raw(col)} = gh_daily.${sql.raw(col)} + 1
      where gh_daily.${sql.raw(col)} < ${q.perDay}
    returning ${sql.raw(col)} as n`);
  if (daily.rows.length === 0) return "daily_cap";
  const pr = await db.execute<{ n: number }>(sql`
    update gh_prs set ${sql.raw(prCol)} = ${sql.raw(prCol)} + 1
     where full_name = ${q.fullName} and number = ${q.prNumber} and ${sql.raw(prCol)} < ${q.perPr}
    returning ${sql.raw(prCol)} as n`);
  if (pr.rows.length === 0) {
    // A PR the trigger never saw (a tool call): it has no row yet, so it is under its cap.
    const exists = await getGhPr(db, q.fullName, q.prNumber);
    if (exists) return "pr_cap";
  }
  return null;
}
