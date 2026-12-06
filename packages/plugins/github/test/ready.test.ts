// "Ready to merge" waits for GitHub CI on the very head (github-loop design §3.3): pending, red and
// unreadable CI hold it back; green (or no CI at all) lets it through, and the comment says so. A
// source that could not be read while another was does not hold it back; the comment names it.
// The workflow runs are the exception: a head whose runs could not be read is unknown, never ready.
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
    return (async () => {
      await seeGhPr(
        w.space,
        { fullName: REPO, number: 1, headSha: HEAD, headRef: "feature-1", baseRef: "main", fromFork: false, draft: false, title: "PR 1", url: `${w.gh.url}/${REPO}/pull/1`, authorLogin: "dev", labels: [] },
        w.clock.now,
      );
      return insertGhRun(w.space, {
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
    })();
  }
  const comments = () => w.gh.state.repos[REPO]!.comments[1] ?? [];
  const readySha = async () => (await getGhPr(w.space, REPO, 1))?.readySha ?? null;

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

  // Issue #57: Commit statuses: Read without Actions: Read. The statuses are read, the runs are
  // not: the head is never called ready on the statuses alone, empty or green.
  it("holds back when the workflow runs are refused, with the statuses empty or green", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    w.gh.state.tokens[TOKEN]!.permissions = { actions: "none" };
    expect(await sayReady(w.scope, review)).toBe(false);
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { statuses: [{ state: "success" }] } };
    expect(await sayReady(w.scope, review)).toBe(false);
    // The check runs refused too, as for every fine-grained token.
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { statuses: [{ state: "success" }], denied: ["runs"] } };
    expect(await sayReady(w.scope, review)).toBe(false);
    expect(comments()).toHaveLength(0);
    expect(await readySha()).toBeNull();
    // With Actions: Read the same head is ready.
    w.gh.state.tokens[TOKEN]!.permissions = { actions: "read" };
    expect(await sayReady(w.scope, review)).toBe(true);
    expect(comments()[0]!.body).toContain("CI: green (2 jobs). [auto-fix] could not read the check runs: the GitHub token has no access to them.");
  });

  it("holds back when the workflow runs fail another way (404)", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    w.gh.state.failNext.push({ prefix: `/repos/${REPO}/actions/runs`, status: 404, count: 1 });
    expect(await sayReady(w.scope, review)).toBe(false);
    expect(comments()).toHaveLength(0);
    // Read the next time: ready.
    expect(await sayReady(w.scope, review)).toBe(true);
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

  it("removes the needs-human label when it says ready", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    w.gh.state.repos[REPO]!.labels[1] = ["bug", "needs-human"];
    expect(await sayReady(w.scope, review)).toBe(true);
    expect(comments()).toHaveLength(1);
    expect(w.gh.state.repos[REPO]!.labels[1]).toEqual(["bug"]);
  });

  it("says ready on a pull request without the label, with no error and no extra comment", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    expect(await sayReady(w.scope, review)).toBe(true);
    expect(comments()).toHaveLength(1);
  });

  it("still says ready when taking the needs-human label off fails, and logs it", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    w.gh.state.repos[REPO]!.labels[1] = ["needs-human"];
    const prefix = `/repos/${REPO}/issues/1/labels/needs-human`;
    w.gh.state.failNext.push({ prefix, status: 403, count: 1 });
    expect(await sayReady(w.scope, review)).toBe(true);
    // The removal was tried and refused.
    expect(w.gh.state.failNext.filter((f) => f.prefix === prefix)).toEqual([expect.objectContaining({ count: 0 })]);
    expect(comments()).toHaveLength(1);
    expect(await readySha()).toBe(HEAD);
    expect(w.gh.state.repos[REPO]!.labels[1]).toEqual(["needs-human"]);
    const entries = (w.scope.ctx.log as unknown as { entries: { level: string; msg: string; data: Record<string, unknown> }[] }).entries;
    expect(entries.filter((e) => e.level === "warn" && e.msg === "github: could not take the needs-human label off")).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ repo: REPO, pr: 1 }) }),
    ]);
  });

  it("keeps the needs-human label when CI is red", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "failure" }]);
    w.gh.state.repos[REPO]!.labels[1] = ["needs-human"];
    expect(await sayReady(w.scope, review)).toBe(false);
    expect(w.gh.state.repos[REPO]!.labels[1]).toEqual(["needs-human"]);
  });

  // github-loop §4.1: red in Polvo's sandbox while CI is green there is the sandbox's failure.
  it("a check that fails only in the sandbox, with CI green, does not hold it back and is named so", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    const commands = ["pnpm test"];
    await saveGhChecks(w.space, {
        fullName: REPO,
        headSha: HEAD,
        commandsHash: commandsHash(commands),
        results: [
          { command: "pnpm install", status: "passed" },
          { command: "pnpm test", status: "failed" },
        ],
      });
    expect(await sayReady(w.scope, review)).toBe(true);
    expect(comments()[0]!.body).toContain("failed only in the fixer's sandbox (GitHub CI is green)");
  });

  it("the same red sandbox check holds it back while CI is not green", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "in_progress" }]);
    await saveGhChecks(w.space, {
        fullName: REPO,
        headSha: HEAD,
        commandsHash: commandsHash(["pnpm test"]),
        results: [
          { command: "pnpm install", status: "passed" },
          { command: "pnpm test", status: "failed" },
        ],
      });
    expect(await sayReady(w.scope, review)).toBe(false);
  });

  // s1 gap: a head read before GitHub queued its workflows has no CI yet.
  it("no CI on a young head, in a repo whose PRs have CI, waits; after the grace it is no CI", async () => {
    const review = await setup([]);
    await (async () => {
      await seeGhPr(
        w.space,
        { fullName: REPO, number: 2, headSha: sha("c"), headRef: "feature-2", baseRef: "main", fromFork: false, draft: false, title: "PR 2", url: `${w.gh.url}/${REPO}/pull/2`, authorLogin: "dev", labels: [] },
        w.clock.now,
      );
      await setGhPrCi(w.space, REPO, 2, sha("c"), { ciSha: sha("c"), ciState: "green" });
    })();
    expect(await sayReady(w.scope, review)).toBe(false);
    w.clock.now = new Date(w.clock.now.getTime() + CI_NONE_GRACE_MS);
    expect(await sayReady(w.scope, review)).toBe(true);
    expect(comments()[0]!.body).toContain("CI: none on this head.");
  });

  // The repo's only CI seen so far is CI GitHub did not start (Actions billing): it still has
  // workflows, so a head read before GitHub queued them is not called ready with no CI.
  it("CI GitHub did not start on another pull request still counts as a repo with CI: the grace holds", async () => {
    const review = await setup([]);
    await seeGhPr(
      w.space,
      { fullName: REPO, number: 2, headSha: sha("c"), headRef: "feature-2", baseRef: "main", fromFork: false, draft: false, title: "PR 2", url: `${w.gh.url}/${REPO}/pull/2`, authorLogin: "dev", labels: [] },
      w.clock.now,
    );
    await setGhPrCi(w.space, REPO, 2, sha("c"), { ciSha: sha("c"), ciState: "not_run" });
    expect(await sayReady(w.scope, review)).toBe(false);
    expect(comments()).toHaveLength(0);
  });

  // A fine-grained token is refused the check runs (GitHub offers it no Checks permission): the
  // Actions runs still say green, so it is ready, and the comment and `gh_prs` say what was not read.
  it("check runs refused, Actions green: ready, and the comment says the check runs were not read", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { denied: ["runs"] } };
    expect(await sayReady(w.scope, review)).toBe(true);
    const body = comments()[0]!.body;
    expect(body).toContain("CI: green (1 job). [auto-fix] could not read the check runs: the GitHub token has no access to them.");
    expect(await getGhPr(w.space, REPO, 1)).toMatchObject({
      ciSha: HEAD,
      ciState: "green",
      ciNextAt: null,
      ciUnread: [{ source: "check runs", denied: true }],
    });
  });

  it("nothing found while the check runs were refused: ready, as none found, never as no CI", async () => {
    const review = await setup([]);
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { denied: ["runs"] } };
    expect(await sayReady(w.scope, review)).toBe(true);
    const body = comments()[0]!.body;
    expect(body).toContain("CI: none found on this head. [auto-fix] could not read the check runs: the GitHub token has no access to them.");
    expect(body).not.toContain("CI: none on this head.");
  });

  it("check runs that fail another way (404) are named without a reason", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    w.gh.state.failNext.push({ prefix: `/repos/${REPO}/commits/${HEAD}/check-runs`, status: 404, count: 1 });
    expect(await sayReady(w.scope, review)).toBe(true);
    expect(comments()[0]!.body).toContain("CI: green (1 job). [auto-fix] could not read the check runs.");
    expect((await getGhPr(w.space, REPO, 1))?.ciUnread).toEqual([{ source: "check runs", denied: false }]);
  });

  it("everything read: nothing said about unread sources, nothing kept", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    expect(await sayReady(w.scope, review)).toBe(true);
    expect(comments()[0]!.body).not.toContain("could not read");
    expect((await getGhPr(w.space, REPO, 1))?.ciUnread).toBeNull();
  });

  // The commit statuses and the check runs of other apps count when they can be read.
  it("a readable failing check run or a pending status holds it back, with Actions green", async () => {
    const review = await setup([{ id: 1, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { runs: [{ status: "completed", conclusion: "failure" }] } };
    expect(await sayReady(w.scope, review)).toBe(false);
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { statuses: [{ state: "pending" }] } };
    expect(await sayReady(w.scope, review)).toBe(false);
    expect(comments()).toHaveLength(0);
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
