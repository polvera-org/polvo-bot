// "Ready to merge" waits for GitHub CI on the very head (github-loop design §3.3): pending, red and
// unreadable CI hold it back; green (or no CI at all) lets it through, and the comment says so.
import { getGhPr, insertGhRun, seeGhPr, type GhRun } from "@polvo/db/github";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { cleanReviewOf, sayReady } from "../src/ready.js";
import type { FakeActionsRun } from "../src/testing/index.js";
import { databaseAvailable, openTestDb, REPO, sha, SKIP_MESSAGE, TOKEN, world, type TestDb, type World } from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const HEAD = sha("a");

describe.skipIf(!available)("ready: GitHub CI gates it", () => {
  let db: TestDb;
  let w: World;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.cleanup();
  });
  afterEach(async () => {
    await w?.close();
  });

  async function setup(runs: FakeActionsRun[]): Promise<GhRun> {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    w.gh.state.repos[REPO]!.actions = runs;
    return w.scope.deps.store.run(w.space, async (d) => {
      await seeGhPr(
        d,
        { fullName: REPO, number: 1, headSha: HEAD, headRef: "feature-1", baseRef: "main", fromFork: false, draft: false, title: "PR 1", url: `${w.gh.url}/${REPO}/pull/1`, authorLogin: "dev" },
        w.clock.now,
      );
      return insertGhRun(d, {
        kind: "review",
        state: "posted",
        source: "manual",
        harness: "claude",
        fullName: REPO,
        prNumber: 1,
        prTitle: "PR 1",
        prUrl: `${w.gh.url}/${REPO}/pull/1`,
        headSha: HEAD,
        fromFork: false,
        findings: { version: 2, summary: "Looks good.", findings: [] },
      });
    });
  }
  const comments = () => w.gh.state.repos[REPO]!.comments[1] ?? [];
  const readySha = async () => (await w.scope.deps.store.run(w.space, (d) => getGhPr(d, REPO, 1)))?.readySha ?? null;

  it("holds back while CI runs", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "in_progress" }]);
    expect(await sayReady(w.scope, review)).toBe(false);
    expect(comments()).toHaveLength(0);
    expect(await readySha()).toBeNull();
  });

  it("holds back when CI is red", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "failure" }]);
    expect(await sayReady(w.scope, review)).toBe(false);
    expect(comments()).toHaveLength(0);
  });

  it("holds back when no CI source can be read", async () => {
    const review = await setup([]);
    w.gh.state.tokens[TOKEN]!.permissions = { actions: "none" };
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { denied: ["runs", "statuses"] } };
    expect(await sayReady(w.scope, review)).toBe(false);
    expect(comments()).toHaveLength(0);
  });

  it("says ready on green, with the CI line before the marker", async () => {
    const review = await setup([
      { id: 1, head_sha: HEAD, status: "completed", conclusion: "success" },
      { id: 2, workflow_id: 2, head_sha: HEAD, status: "completed", conclusion: "skipped" },
      { id: 3, head_sha: sha("b"), status: "completed", conclusion: "failure" }, // another commit's
    ]);
    expect(await sayReady(w.scope, review)).toBe(true);
    expect(await readySha()).toBe(HEAD);
    const body = comments()[0]!.body;
    expect(body).toContain("CI: green (2 jobs).");
    expect(body.trimEnd().split("\n").at(-1)).toMatch(/^<!-- polvo:ready run=/);
  });

  it("picks the latest review of the head only when it was clean under the autonomous rubric", async () => {
    const review = await setup([]);
    expect(cleanReviewOf([review], HEAD)?.id).toBe(review.id);
    expect(cleanReviewOf([review], sha("b"))).toBeNull();
    const v1 = { ...review, findings: { version: 1, summary: "ok", findings: [] } };
    expect(cleanReviewOf([v1], HEAD)).toBeNull();
    const newer = { ...review, id: "x", state: "escalated", createdAt: new Date(review.createdAt.getTime() + 1) };
    expect(cleanReviewOf([review, newer], HEAD)).toBeNull();
  });
});
