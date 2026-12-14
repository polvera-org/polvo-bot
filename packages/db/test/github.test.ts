import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TenantContext } from "./helpers.js";
import { type GhPrSeen } from "../src/github.js";
import {
  openTestDb,
  postgresReachable,
  SKIP_MESSAGE,
  withSpaceDb,
  withSpaceTx,
} from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import { recordGhPoll } from "../src/usecases/github.js";
import {
  dismissGhRun,
  findGhRunForHead,
  getGhDaily,
  getGhRun,
  getGhPr,
  getGhRepo,
  insertGhRun,
  listGhRuns,
  seeGhPr,
  setGhPrRerun,
  upsertGhRepo,
  takeGhQuota,
  updateGhRun,
} from "../src/repos/github.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const pr = (o: Partial<GhPrSeen> = {}): GhPrSeen => ({
  fullName: "acme/app",
  number: 7,
  headSha: SHA_A,
  headRef: "feature",
  baseRef: "main",
  fromFork: false,
  draft: false,
  title: "Add a thing",
  url: "https://github.com/acme/app/pull/7",
  authorLogin: "dev",
  labels: [],
  ...o,
});
const run = (o: Record<string, unknown> = {}) => ({
  kind: "review",
  state: "queued",
  source: "automation",
  harness: "claude",
  fullName: "acme/app",
  prNumber: 7,
  prTitle: "Add a thing",
  prUrl: "https://github.com/acme/app/pull/7",
  headSha: SHA_A,
  fromFork: false,
  automationId: "11111111-1111-4111-8111-111111111111",
  ...o,
});

/** Tenant 0005 (design §4): the GitHub tables, their checks and the counters. */
describe.skipIf(!reachable)("tenant 0005: github tables", () => {
  let t: TestSpaces;
  let ctx: TenantContext;
  beforeAll(async () => {
    t = await openTestDb();
    ctx = (await t.space("gh")).ctx;
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("tracks a PR's head, events and debounce start", async () => {
    const t0 = new Date("2026-11-10T09:00:00Z");
    const t1 = new Date("2026-11-10T09:05:00Z");
    await withSpaceDb(ctx, async (db) => {
      expect((await seeGhPr(db, pr({ draft: true }), t0)).event).toBe("opened");
      const ready = await seeGhPr(db, pr(), t1);
      expect(ready.event).toBe("ready_for_review");
      expect(ready.firstSeenHeadAt.toISOString()).toBe(t0.toISOString());
      const moved = await seeGhPr(db, pr({ headSha: SHA_B }), t1);
      expect(moved).toMatchObject({ event: "new_commit", headOwn: null });
      expect(moved.firstSeenHeadAt.toISOString()).toBe(t1.toISOString());
    });
  });

  it("matches a repository in any letter case for the PR, the repo and a re-run mark", async () => {
    await withSpaceDb(ctx, async (db) => {
      await seeGhPr(db, pr({ fullName: "Case/Repo", number: 31 }), new Date("2026-11-10T09:00:00Z"));
      await upsertGhRepo(db, "Case/Repo");
      expect((await getGhPr(db, "case/repo", 31))?.fullName).toBe("Case/Repo");
      expect((await getGhRepo(db, "case/repo"))?.fullName).toBe("Case/Repo");
      expect((await getGhRepo(db, "Case/Repo"))?.fullName).toBe("Case/Repo");
      await setGhPrRerun(db, "CASE/REPO", 31, SHA_B);
      expect((await getGhPr(db, "Case/Repo", 31))?.rerunSha).toBe(SHA_B);
    });
  });

  it("tenant 0035 / space 0011: stores a PR's labels; a label change on the same head is not a new head (#235)", async () => {
    const t0 = new Date("2026-11-10T09:00:00Z");
    const t1 = new Date("2026-11-10T09:05:00Z");
    const t2 = new Date("2026-11-10T09:10:00Z");
    await withSpaceDb(ctx, async (db) => {
      const n = { number: 8, url: "https://github.com/acme/app/pull/8" };
      const first = await seeGhPr(db, pr({ ...n, labels: [] }), t0);
      expect(first).toMatchObject({ labels: [], event: "opened" });
      const labelled = await seeGhPr(db, pr({ ...n, labels: ["Auto-Review", "bug"] }), t1);
      expect(labelled).toMatchObject({ labels: ["Auto-Review", "bug"], event: "opened", headOwn: null });
      expect(labelled.firstSeenHeadAt.toISOString()).toBe(t0.toISOString());
      expect((await getGhPr(db, "acme/app", 8))?.labels).toEqual(["Auto-Review", "bug"]);
      const unlabelled = await seeGhPr(db, pr({ ...n, labels: [] }), t2);
      expect(unlabelled).toMatchObject({ labels: [], event: "opened" });
      expect(unlabelled.firstSeenHeadAt.toISOString()).toBe(t0.toISOString());
    });
  });

  it("refuses a reason that does not belong to its state", async () => {
    await expect(
      withSpaceDb(ctx, (db) => insertGhRun(db, run({ state: "posted", reason: "fork" }))),
    ).rejects.toThrow();
    await expect(
      withSpaceDb(ctx, (db) =>
        insertGhRun(db, run({ state: "skipped", reason: "fork", kind: "fix" })),
      ),
    ).resolves.toMatchObject({ reason: "fork" });
  });

  it("tenant 0028 / space 0004: a fix or sync waiting for CI is skipped `ci_not_run`, only skipped", async () => {
    await withSpaceDb(ctx, async (db) => {
      for (const kind of ["fix", "sync"] as const)
        await expect(insertGhRun(db, run({ kind, state: "skipped", reason: "ci_not_run" }))).resolves.toMatchObject({ reason: "ci_not_run" });
      await expect(insertGhRun(db, run({ kind: "fix", state: "failed", reason: "ci_not_run" }))).rejects.toThrow();
    });
  });

  it("keeps one review per head per automation, skipped rows and manual re-runs aside", async () => {
    await withSpaceDb(ctx, async (db) => {
      const first = await insertGhRun(db, run({ headSha: SHA_B }));
      await expect(insertGhRun(db, run({ headSha: SHA_B }))).rejects.toThrow();
      await insertGhRun(db, run({ headSha: SHA_B, state: "skipped", reason: "duplicate" }));
      // A refused or failed try does not hold the head: the next try may run.
      await insertGhRun(db, run({ headSha: SHA_B, state: "failed", reason: "harness_error" }));
      await insertGhRun(db, run({ headSha: SHA_B, source: "manual" }));
      // Fixes are not once-per-head: the minor fix and the approved fix of one review both land.
      await insertGhRun(
        db,
        run({ headSha: SHA_B, kind: "fix", state: "failed", reason: "harness_error" }),
      );
      await insertGhRun(
        db,
        run({ headSha: SHA_B, kind: "fix", state: "failed", reason: "harness_error" }),
      );
      expect(
        (
          await findGhRunForHead(db, {
            automationId: "11111111-1111-4111-8111-111111111111",
            fullName: "acme/app",
            prNumber: 7,
            headSha: SHA_B,
            kind: "review",
          })
        )?.id,
      ).toBe(first.id);
      // Terminal rows never change.
      await updateGhRun(db, first.id, { state: "posted" });
      expect(
        await updateGhRun(db, first.id, { state: "failed", reason: "post_failed" }),
      ).toBeNull();
      const page = await listGhRuns(db, { limit: 2 });
      expect(page).toHaveLength(2);
      const next = await listGhRuns(db, {
        limit: 10,
        cursor: { at: page[1]!.createdAt, id: page[1]!.id },
      });
      expect(next.map((r) => r.id)).not.toContain(page[0]!.id);
    });
  });

  it("tenant 0034 / space 0010: dismisses a run from the review queue, once, keeping the row (#153)", async () => {
    await withSpaceDb(ctx, async (db) => {
      const row = await insertGhRun(
        db,
        run({ headSha: "c".repeat(40), state: "failed", reason: "harness_error", message: "That agent does not exist." }),
      );
      expect(row.dismissedAt).toBeNull();
      const t0 = new Date("2026-12-01T10:00:00Z");
      const dismissed = await dismissGhRun(db, row.id, t0);
      expect(dismissed).toMatchObject({ id: row.id, state: "failed", reason: "harness_error", message: "That agent does not exist." });
      expect(dismissed?.dismissedAt?.toISOString()).toBe(t0.toISOString());
      // A second dismissal keeps the first time.
      const again = await dismissGhRun(db, row.id, new Date("2026-12-02T10:00:00Z"));
      expect(again?.dismissedAt?.toISOString()).toBe(t0.toISOString());
      expect((await getGhRun(db, row.id))?.dismissedAt?.toISOString()).toBe(t0.toISOString());
      // A terminal row can still be dismissed; a row that is not there cannot.
      expect(await dismissGhRun(db, "99999999-9999-4999-8999-999999999999", t0)).toBeNull();
    });
  });

  it("a poll does not close a PR that was seen after its list was read (#185)", async () => {
    const fetched = new Date("2026-11-11T09:00:00Z");
    const later = new Date("2026-11-11T09:00:02Z");
    const space = { id: ctx.spaceId, schemaName: ctx.schemaName };
    const late = pr({ fullName: "acme/poll", number: 31 });
    const gone = pr({ fullName: "acme/poll", number: 32 });
    await withSpaceDb(ctx, async (db) => {
      await seeGhPr(db, gone, new Date("2026-11-11T08:00:00Z"));
      await seeGhPr(db, late, later); // a manual run saw it after the poll read GitHub's list
    });
    // The list (read at `fetched`) has neither; it commits after the manual run.
    const first = await recordGhPoll(space, "acme/poll", [], new Date("2026-11-11T09:00:05Z"), fetched);
    // #31 is left open only because the list is older than it: said, so the caller re-reads the list.
    expect(first).toEqual({ closed: [32], deferred: [31] });
    await withSpaceDb(ctx, async (db) => {
      expect((await getGhPr(db, "acme/poll", 31))?.closedAt).toBeNull();
      expect((await getGhPr(db, "acme/poll", 32))?.closedAt).not.toBeNull();
    });
    // A list read after #31 was seen, still without it: it closes, and nothing is deferred.
    const second = await recordGhPoll(space, "acme/poll", [], new Date("2026-11-11T09:01:05Z"), new Date("2026-11-11T09:01:00Z"));
    expect(second).toEqual({ closed: [31], deferred: [] });
    await withSpaceDb(ctx, async (db) => {
      expect((await getGhPr(db, "acme/poll", 31))?.closedAt).not.toBeNull();
    });
  });

  it("takes quota under both caps, in one transaction", async () => {
    const take = (perDay: number, perPr: number) =>
      withSpaceTx(ctx, async (db) => {
        const refused = await takeGhQuota(db, {
          fullName: "acme/app",
          prNumber: 7,
          day: "2026-11-10",
          kind: "review",
          perDay,
          perPr,
        });
        if (refused) throw new Error(refused);
        return null;
      }).catch((err: Error) => err.message);
    expect(await take(2, 1)).toBeNull();
    expect(await take(2, 1)).toBe("pr_cap");
    // The refused take rolled back: the day still counts one.
    expect((await withSpaceDb(ctx, (db) => getGhDaily(db, "acme/app", "2026-11-10"))).reviews).toBe(
      1,
    );
    expect(await take(1, 5)).toBe("daily_cap");
    expect(await take(0, 5)).toBe("daily_cap");
    expect((await withSpaceDb(ctx, (db) => getGhPr(db, "acme/app", 7)))?.reviews).toBe(1);
  });

  it("counts reviews of fork pull requests apart from the owner's daily reviews (#116)", async () => {
    const take = (kind: "review" | "fork_review", prNumber: number, perDay: number) =>
      withSpaceTx(ctx, async (db) => {
        const refused = await takeGhQuota(db, { fullName: "acme/forks", prNumber, day: "2026-11-11", kind, perDay, perPr: 5 });
        if (refused) throw new Error(refused);
        return null;
      }).catch((err: Error) => err.message);
    const day = () => withSpaceDb(ctx, (db) => getGhDaily(db, "acme/forks", "2026-11-11"));
    expect(await day()).toMatchObject({ reviews: 0, forkReviews: 0 });
    expect(await take("fork_review", 21, 2)).toBeNull();
    expect(await take("fork_review", 22, 2)).toBeNull();
    expect(await take("fork_review", 23, 2)).toBe("daily_cap");
    // The owner's cap is untouched by forks, and the fork cap by the owner's reviews.
    expect(await take("review", 24, 1)).toBeNull();
    expect(await take("review", 25, 1)).toBe("daily_cap");
    expect(await day()).toMatchObject({ reviews: 1, forkReviews: 2, fixes: 0 });
  });
});
