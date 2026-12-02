import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { schemaNameForSpace } from "../src/index.js";
import {
  dropSpaceSchema,
  migrateLandlord,
  migrateTenant,
  TENANT_MIGRATIONS,
} from "../src/pg/migrate.js";
import type { Db } from "../src/db.js";
import { pgDb } from "../src/pg/db.js";
import { BASE_URL, postgresReachable, SKIP_MESSAGE, pgOnly } from "./helpers.js";
import {
  getGhChecks,
  getGhPr,
  getGhQuestions,
  getGhRun,
  insertGhQuestions,
  insertGhRun,
  listGhPrsCiDue,
  listGhQuestions,
  saveGhChecks,
  setGhPrCi,
  syncGhPrOpenQuestions,
  updateGhQuestion,
} from "../src/repos/github.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

const SHA = "a".repeat(40);
const V1_FINDINGS = {
  version: 1,
  summary: "One thing.",
  findings: [
    {
      severity: "needs_human",
      category: "design",
      path: null,
      line: null,
      title: "T",
      body: "B",
      fix: null,
    },
  ],
};

/**
 * Tenant 0016 (github-autofix design §3): a space at 0015 with a PR and its runs is migrated;
 * the rows keep their data and read the new columns' defaults. Then the new tables, reasons and
 * checks.
 */
describe.skipIf(!reachable || pgOnly)("tenant 0016: github autofix", () => {
  const schemaName = schemaNameForSpace(randomUUID());
  const client = new pg.Client({ connectionString: BASE_URL });
  let db: Db;
  let tmp: string;
  let reviewId: string;
  let fixId: string;

  const upTo0015 = (): string => {
    tmp = mkdtempSync(join(tmpdir(), "polvo-0016-"));
    mkdirSync(join(tmp, "meta"));
    const journal = JSON.parse(
      readFileSync(join(TENANT_MIGRATIONS, "meta/_journal.json"), "utf8"),
    ) as { entries: { idx: number; tag: string }[] };
    journal.entries = journal.entries.filter((e) => e.idx <= 15);
    expect(journal.entries.map((e) => e.tag).at(-1)).toBe("0015_agent_autonomy");
    writeFileSync(join(tmp, "meta/_journal.json"), JSON.stringify(journal));
    for (const e of journal.entries)
      copyFileSync(join(TENANT_MIGRATIONS, `${e.tag}.sql`), join(tmp, `${e.tag}.sql`));
    return tmp;
  };

  const run = `insert into gh_runs (kind, state, reason, source, harness, full_name, pr_number, pr_title,
      pr_url, head_sha, from_fork, needs_human, findings, review_run_id)
    values ($1, $2, $3, 'automation', 'claude', 'acme/app', 7, 'Add a thing',
      'https://github.com/acme/app/pull/7', $4, false, $5, $6, $7) returning id`;

  const question = (o: { findingIndex?: number; state?: string } = {}) =>
    client.query<{ id: string; state: string }>(
      `insert into gh_questions (full_name, pr_number, review_run_id, finding_index, state)
       values ('acme/app', 7, $1, $2, $3) returning id, state`,
      [reviewId, o.findingIndex ?? 0, o.state ?? "asked"],
    );

  beforeAll(async () => {
    await migrateLandlord(BASE_URL);
    await client.connect();
    await client.query(`CREATE SCHEMA "${schemaName}"`);
    await client.query(`SET search_path TO "${schemaName}", public`);
    await migrate(drizzle(client), { migrationsFolder: upTo0015(), migrationsSchema: schemaName });
    await client.query(
      `insert into gh_prs (full_name, number, head_sha, head_ref, base_ref, from_fork, draft, title, url,
         author_login, event, first_seen_head_at, reviews, fix_prs)
       values ('acme/app', 7, $1, 'feature', 'main', false, false, 'Add a thing',
         'https://github.com/acme/app/pull/7', 'dev', 'opened', now(), 1, 1)`,
      [SHA],
    );
    reviewId = (
      await client.query<{ id: string }>(run, [
        "review",
        "escalated",
        "needs_human",
        SHA,
        1,
        V1_FINDINGS,
        null,
      ])
    ).rows[0]!.id;
    fixId = (
      await client.query<{ id: string }>(run, [
        "fix",
        "escalated",
        "checks_failed",
        SHA,
        0,
        null,
        reviewId,
      ])
    ).rows[0]!.id;
    await migrateTenant(schemaName, BASE_URL);
    db = pgDb(client);
  });

  afterAll(async () => {
    await client.end().catch(() => undefined);
    if (BASE_URL) await dropSpaceSchema(schemaName, BASE_URL);
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it("keeps the rows from before, with the new columns at their defaults", async () => {
    const pr = await getGhPr(db, "acme/app", 7);
    expect(pr).toMatchObject({ reviews: 1, fixPrs: 1, openQuestions: 0, readySha: null });
    const review = await getGhRun(db, reviewId);
    expect(review).toMatchObject({
      state: "escalated",
      reason: "needs_human",
      attempts: 0,
      checks: null,
      delivered: null,
    });
    expect(review?.findings).toEqual(V1_FINDINGS);
    expect(await getGhRun(db, fixId)).toMatchObject({
      reason: "checks_failed",
      reviewRunId: reviewId,
    });
  });

  it("takes the new reasons in their states only, and a delivery from the list", async () => {
    const base = {
      kind: "fix",
      source: "automation",
      harness: "claude",
      fullName: "acme/app",
      prNumber: 7,
      prTitle: "Add a thing",
      prUrl: "https://github.com/acme/app/pull/7",
      headSha: SHA,
      fromFork: false,
      reviewRunId: reviewId,
    };
    await expect(
      insertGhRun(db, { ...base, state: "skipped", reason: "rounds_used" }),
    ).resolves.toMatchObject({
      reason: "rounds_used",
    });
    for (const reason of ["checks_baseline_red", "attempts_used"]) {
      await expect(
        insertGhRun(db, { ...base, state: "escalated", reason, attempts: 4 }),
      ).resolves.toMatchObject({
        attempts: 4,
      });
      await expect(insertGhRun(db, { ...base, state: "failed", reason })).rejects.toThrow();
    }
    const checks = [{ command: "pnpm test", baseline: "green", fix: "green" }];
    await expect(
      insertGhRun(db, { ...base, state: "fixed", delivered: "landed", attempts: 1, checks }),
    ).resolves.toMatchObject({ delivered: "landed", checks });
    await expect(
      insertGhRun(db, { ...base, state: "fixed", delivered: "merged" }),
    ).rejects.toThrow();
    await expect(insertGhRun(db, { ...base, state: "fixed", attempts: -1 })).rejects.toThrow();
  });

  it("asks a finding once, in a known state", async () => {
    expect((await question()).rows[0]!.state).toBe("asked");
    await expect(question()).rejects.toThrow();
    await expect(question({ findingIndex: 1, state: "maybe" })).rejects.toThrow();
    await expect(question({ findingIndex: -1 })).rejects.toThrow();
    for (const [i, state] of ["answered", "dropped", "fixed", "stale"].entries())
      expect((await question({ findingIndex: i + 1, state })).rows[0]!.state).toBe(state);
    await expect(client.query("update gh_prs set open_questions = -1")).rejects.toThrow();
  });

  it("caches one check result per head and command list", async () => {
    const put = (hash: string) =>
      client.query(
        `insert into gh_checks (full_name, head_sha, commands_hash, results) values ('acme/app', $1, $2, $3)`,
        [
          SHA,
          hash,
          JSON.stringify([
            { command: "pnpm test", exit: 0, timedOut: false, durationMs: 10, tail: "" },
          ]),
        ],
      );
    await put("h1");
    await put("h2");
    await expect(put("h1")).rejects.toThrow();
  });

  it("reads and replaces a head's cached results through the repository", async () => {
    const key = { fullName: "acme/app", headSha: SHA, commandsHash: "h3" };
    expect(await getGhChecks(db, key)).toBeNull();
    const first = [
      { command: "pnpm lint", exit: 1, timedOut: false, durationMs: 5, tail: "1 error" },
    ];
    await saveGhChecks(db, { ...key, results: first });
    expect(await getGhChecks(db, key)).toMatchObject({ ...key, results: first });
    const second = [{ command: "pnpm lint", exit: 0, timedOut: false, durationMs: 4, tail: "" }];
    await saveGhChecks(db, { ...key, results: second });
    expect((await getGhChecks(db, key))?.results).toEqual(second);
    expect(await getGhChecks(db, { ...key, commandsHash: "h4" })).toBeNull();
  });

  it("asks a review's questions once, changes a state once, and counts the open ones on the PR", async () => {
    const review = await insertGhRun(db, {
      kind: "review",
      source: "automation",
      harness: "claude",
      fullName: "acme/app",
      prNumber: 7,
      prTitle: "Add a thing",
      prUrl: "https://github.com/acme/app/pull/7",
      headSha: SHA,
      fromFork: false,
      state: "escalated",
      reason: "needs_human",
    });
    const rows = (i: number) => ({
      fullName: "acme/app",
      prNumber: 7,
      reviewRunId: review.id,
      findingIndex: i,
    });
    const first = await insertGhQuestions(db, [rows(0), rows(2)]);
    expect(first.map((q) => [q.findingIndex, q.state])).toEqual([
      [0, "asked"],
      [2, "asked"],
    ]);
    // Asked again (a retried review): the same rows, nothing new.
    const again = await insertGhQuestions(db, [rows(0), rows(2)]);
    expect(again.map((q) => q.id)).toEqual(first.map((q) => q.id));
    const before = (
      await listGhQuestions(db, { fullName: "acme/app", prNumber: 7, states: ["asked"] })
    ).length;
    const at = new Date();
    expect(
      await updateGhQuestion(
        db,
        first[0]!.id,
        { state: "answered", answeredBy: 9, answeredAt: at },
        ["asked"],
      ),
    ).toMatchObject({ state: "answered", answeredBy: 9 });
    expect(await updateGhQuestion(db, first[0]!.id, { state: "dropped" }, ["asked"])).toBeNull();
    expect(await syncGhPrOpenQuestions(db, "acme/app", 7)).toBe(before - 1);
    expect((await getGhPr(db, "acme/app", 7))?.openQuestions).toBe(before - 1);
    expect((await getGhQuestions(db, [first[0]!.id]))[0]).toMatchObject({ state: "answered" });
    expect(await getGhQuestions(db, [])).toEqual([]);
  });

  it("tenant 0022: keeps the CI watch's state per head, and lists the heads due a look", async () => {
    const pr = await getGhPr(db, "acme/app", 7);
    expect(pr).toMatchObject({
      ciSha: null,
      ciState: null,
      ciCheckedAt: null,
      ciNextAt: null,
      ciReranSha: null,
      ciFiredSha: null,
      ciUnread: null,
    });
    const now = new Date("2026-11-23T10:00:00Z");
    expect((await listGhPrsCiDue(db, "acme/app", now)).map((p) => p.number)).toEqual([7]); // never read
    const next = new Date(now.getTime() + 30_000);
    expect(
      await setGhPrCi(db, "acme/app", 7, SHA, {
        ciSha: SHA,
        ciState: "pending",
        ciCheckedAt: now,
        ciNextAt: next,
      }),
    ).toBe(true);
    expect(await listGhPrsCiDue(db, "acme/app", now)).toEqual([]);
    expect((await listGhPrsCiDue(db, "acme/app", next)).map((p) => p.number)).toEqual([7]);
    // Done with the head: not due again, until the head moves.
    await setGhPrCi(db, "acme/app", 7, SHA, { ciState: "red", ciNextAt: null, ciFiredSha: SHA });
    expect(await listGhPrsCiDue(db, "acme/app", new Date(now.getTime() + 3_600_000))).toEqual([]);
    // Another head's write lands nowhere.
    expect(await setGhPrCi(db, "acme/app", 7, "b".repeat(40), { ciState: "green" })).toBe(false);
    expect(await getGhPr(db, "acme/app", 7)).toMatchObject({ ciState: "red", ciFiredSha: SHA });
    await client.query(`update gh_prs set head_sha = $1 where number = 7`, ["c".repeat(40)]);
    expect((await listGhPrsCiDue(db, "acme/app", now)).map((p) => p.number)).toEqual([7]);
    await client.query(`update gh_prs set head_sha = $1 where number = 7`, [SHA]);
  });

  it("tenant 0026: keeps what the CI watch could not read, and clears it", async () => {
    const unread = [{ source: "check runs", denied: true }];
    expect(await setGhPrCi(db, "acme/app", 7, SHA, { ciState: "green", ciUnread: unread })).toBe(true);
    expect(await getGhPr(db, "acme/app", 7)).toMatchObject({ ciState: "green", ciUnread: unread });
    await setGhPrCi(db, "acme/app", 7, SHA, { ciUnread: null });
    expect((await getGhPr(db, "acme/app", 7))?.ciUnread).toBeNull();
  });
});
