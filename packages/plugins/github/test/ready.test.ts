// "Ready to merge" waits for GitHub CI on the very head (github-loop design §3.3): pending, red and
// unreadable CI hold it back; green (or no CI at all) lets it through, and the comment says so.
import { getGhPr, insertGhRun, saveGhChecks, seeGhPr, setGhPrCi, type GhRun } from "@polvo/db/github";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { commandsHash } from "../src/checks.js";
import { CI_NONE_GRACE_MS } from "../src/ci.js";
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
    // No sandbox check ran: CI was the check, not "not run on this head" (soak 2 note 3).
    expect(body).toContain("checks: GitHub CI.");
    expect(body).not.toContain("not run on this head");
    expect(body.trimEnd().split("\n").at(-1)).toMatch(/^<!-- polvo:ready run=/);
  });

  // github-loop §4.1: red in Polvo's sandbox while CI is green there is the sandbox's failure.
  it("a check that fails only in the sandbox, with CI green, does not hold it back and is named so", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    const commands = ["pnpm test"];
    await w.scope.deps.store.run(w.space, (d) =>
      saveGhChecks(d, {
        fullName: REPO,
        headSha: HEAD,
        commandsHash: commandsHash(commands),
        results: [
          { command: "pnpm install", status: "passed" },
          { command: "pnpm test", status: "failed" },
        ],
      }),
    );
    expect(await sayReady(w.scope, review)).toBe(true);
    expect(comments()[0]!.body).toContain("failed only in polvo's sandbox (GitHub CI is green)");
  });

  it("the same red sandbox check holds it back while CI is not green", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "in_progress" }]);
    await w.scope.deps.store.run(w.space, (d) =>
      saveGhChecks(d, {
        fullName: REPO,
        headSha: HEAD,
        commandsHash: commandsHash(["pnpm test"]),
        results: [
          { command: "pnpm install", status: "passed" },
          { command: "pnpm test", status: "failed" },
        ],
      }),
    );
    expect(await sayReady(w.scope, review)).toBe(false);
  });

  // s1 gap: a head read before GitHub queued its workflows has no CI yet.
  it("no CI on a young head, in a repo whose PRs have CI, waits; after the grace it is no CI", async () => {
    const review = await setup([]);
    await w.scope.deps.store.run(w.space, async (d) => {
      await seeGhPr(
        d,
        { fullName: REPO, number: 2, headSha: sha("c"), headRef: "feature-2", baseRef: "main", fromFork: false, draft: false, title: "PR 2", url: `${w.gh.url}/${REPO}/pull/2`, authorLogin: "dev" },
        w.clock.now,
      );
      await setGhPrCi(d, REPO, 2, sha("c"), { ciSha: sha("c"), ciState: "green" });
    });
    expect(await sayReady(w.scope, review)).toBe(false);
    w.clock.now = new Date(w.clock.now.getTime() + CI_NONE_GRACE_MS);
    expect(await sayReady(w.scope, review)).toBe(true);
    expect(comments()[0]!.body).toContain("CI: none on this head.");
  });

  it("no CI at all in a repo that never had CI: ready at once", async () => {
    const review = await setup([]);
    expect(await sayReady(w.scope, review)).toBe(true);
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
