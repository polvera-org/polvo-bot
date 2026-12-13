// The daily review cap on the pull request (#451): the review it holds back says so on the PR in
// one comment, with the cap and when it is tried again in the space's time zone; the same day says
// nothing more; after midnight the trigger runs the review; another capped day rewrites the
// comment. Against the fake GitHub, a real tenant schema and the real trigger.
import { randomUUID } from "node:crypto";

import { getGhDaily, saveGhIdentity, seeGhPr, takeGhQuota, type GhRun } from "@polvo/db/github";
import type { NodeResult, NodeRunContext, TriggerContext } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { GITHUB_PR_EVENTS, githubPullRequestTriggerConfig, type GithubFixNodeOutput, type GithubPullRequestTriggerConfig } from "@polvo/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildCapComment, capDayMarker, capText, CAP_DAY_MARKER_RE, sayDailyCap } from "../src/daily-cap.js";
import { buildNodes } from "../src/nodes.js";
import { githubQueue } from "../src/queue.js";
import { finishReview, startReview, type ReviewRequest } from "../src/review.js";
import { buildTools } from "../src/tools.js";
import { pollOnce } from "../src/trigger.js";
import { BOT, databaseAvailable, findingsMessage, minor, openTestDb, PATCH, REPO, sha, SKIP_MESSAGE, world, type TestDb, type World } from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const AUTOMATION = "33333333-3333-4333-8333-333333333333";
const ZONE = "America/Maceio"; // UTC-3: 09:00 UTC is 06:00 there, and midnight is 03:00 UTC

describe.skipIf(!available)("the daily review cap on the pull request", () => {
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

  function trigger() {
    const fired: { key: string; payload: { prNumber: number; headSha: string } }[] = [];
    const tctx: TriggerContext<GithubPullRequestTriggerConfig> = {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review new PRs · acme/app" },
      config: githubPullRequestTriggerConfig.parse({ repo: REPO, debounceMinutes: 1, catchUp: 20 }),
      services: w.fakes.services,
      fire: (e) => {
        fired.push(e as (typeof fired)[number]);
        return Promise.resolve();
      },
    };
    const armed = { fired: new Map<number, string>(), ticks: 0 };
    return { fired, poll: () => pollOnce(w.scope, tctx, armed, { overdueBy: 0 }) };
  }
  const at = (iso: string) => {
    w.clock.now = new Date(iso);
  };

  /** The automation's review of a fired head, run to its end. */
  async function review(e: { key: string; payload: { prNumber: number; headSha: string } }, o: Partial<ReviewRequest> = {}) {
    const automationRunId = randomUUID();
    const req: ReviewRequest = {
      repo: REPO,
      prNumber: e.payload.prNumber,
      headSha: e.payload.headSha,
      agentId: "55555555-5555-4555-8555-555555555555",
      harness: "claude",
      reviewsPerDay: 20,
      reviewsPerPr: 10,
      origin: { kind: "automation", automationId: AUTOMATION, automationRunId, nodeId: "review" },
      idempotencyKey: `${automationRunId}:${e.key}`,
      allowDraft: false,
      ...o,
    };
    const first = await startReview(w.scope, w.fakes.services, req);
    if (first.kind === "done") return first.row;
    w.fakes.runs.finish(first.row.runId!, { summary: findingsMessage([minor()]), costMicrousd: 1 });
    const done = await finishReview(w.scope, w.fakes.services, first.row.id);
    return done.row;
  }
  const comments = (n: number) => w.gh.state.repos[REPO]!.comments[n] ?? [];
  const pull = (n: number, c: string) => w.gh.pull(REPO, { number: n, sha: sha(c), files: [{ filename: "src/a.ts", patch: PATCH }] });

  it("the 21st pull request of a day with a cap of 20 gets one comment with the cap and the retry time, and is reviewed after midnight", async () => {
    w = await world(db, { timezone: ZONE });
    w.fakes.runs.respond(() => null);
    for (let n = 1; n <= 21; n++) pull(n, n.toString(16));
    const t = trigger();
    await t.poll();
    at("2026-11-10T09:01:01Z");
    await t.poll(); // 20 heads, the most a tick fires
    await t.poll(); // and the 21st
    expect(t.fired).toHaveLength(21);
    const rows = [];
    for (const e of t.fired) rows.push(await review(e));
    expect(rows.slice(0, 20).map((r) => [r.state, r.reason])).toEqual(Array(20).fill(["posted", null]));
    const capped = rows[20]!;
    expect(capped).toMatchObject({ state: "skipped", reason: "daily_cap" });
    const n21 = capped.prNumber;
    expect(await getGhDaily(w.space, REPO, "2026-11-10")).toMatchObject({ reviews: 20 });

    // One comment, on that pull request only: the cap, and midnight in the space's time zone.
    for (let n = 1; n <= 21; n++) if (n !== n21) expect(comments(n)).toEqual([]);
    expect(comments(n21)).toHaveLength(1);
    const said = comments(n21)[0]!;
    // A heading and `[auto-review]`, like every other post about reviewing.
    expect(said.body.split("\n").slice(0, 3)).toEqual([
      "### Review waits for tomorrow",
      "",
      expect.stringMatching(/^\[auto-review\] waits for tomorrow: /),
    ]);
    expect(said.body).toContain(
      "[auto-review] waits for tomorrow: today's 20 reviews for this repo are used. It is tried again after midnight, 2026-11-11 00:00 (America/Maceio).",
    );
    expect(said.body).toContain("raise Reviews a day in the review bot's settings for this repo.");
    expect(said.body).toContain(`<!-- polvo:cap run=${capped.id} -->`);
    expect(said.body).toMatch(CAP_DAY_MARKER_RE);
    const first = said.body;

    // The Review page's queue says the review waits on the cap, and until when.
    const item = (await githubQueue(w.scope)).find((i) => i.prNumber === n21)!;
    expect(item).toMatchObject({ kind: "loop", dailyCap: { until: new Date("2026-11-11T03:00:00Z") } });
    expect((await githubQueue(w.scope)).filter((i) => i.dailyCap)).toHaveLength(1);

    // The next polls the same day, up to 23:58 there: nothing fires, nothing more is said.
    for (const time of ["2026-11-10T12:00:00Z", "2026-11-10T23:00:00Z", "2026-11-11T02:58:00Z"]) {
      at(time);
      await t.poll();
    }
    expect(t.fired).toHaveLength(21);
    expect(comments(n21)).toHaveLength(1);
    expect(comments(n21)[0]!.body).toBe(first);

    // After midnight there: the trigger tries the head again, and the review runs.
    at("2026-11-11T03:02:00Z");
    await t.poll();
    expect(t.fired).toHaveLength(22);
    const again = t.fired[21]!;
    expect(again.key).toBe(`${REPO}#${n21}@${capped.headSha}:again:${capped.id}:2026-11-11`);
    expect(await review(again)).toMatchObject({ state: "posted", prNumber: n21 });
    expect(await getGhDaily(w.space, REPO, "2026-11-11")).toMatchObject({ reviews: 1 });
    expect(comments(n21)).toHaveLength(1);
    expect((await githubQueue(w.scope)).filter((i) => i.dailyCap)).toEqual([]);
  });

  it("no second comment the same day, even for a new head; another day rewrites the one comment", async () => {
    w = await world(db, { timezone: ZONE });
    w.fakes.runs.respond(() => null);
    pull(1, "a");
    const head = (c: string) => ({ key: `${REPO}#1@${sha(c)}`, payload: { prNumber: 1, headSha: sha(c) } });
    expect(await review(head("a"), { reviewsPerDay: 0 })).toMatchObject({ reason: "daily_cap" });
    expect(comments(1)).toHaveLength(1);
    const id = comments(1)[0]!.id;
    const first = comments(1)[0]!.body;
    // A new commit the same day, capped again: the ledger has today's skip, so GitHub is not asked.
    pull(1, "b");
    at("2026-11-10T20:00:00Z");
    const asked = w.gh.state.requests.length;
    expect(await review(head("b"), { reviewsPerDay: 0 })).toMatchObject({ reason: "daily_cap" });
    expect(w.gh.state.requests.slice(asked).filter((r) => r.path.includes("/comments"))).toEqual([]);
    expect(comments(1)).toEqual([expect.objectContaining({ id, body: first })]);
    // The next day there, capped again: the same comment says the new day.
    at("2026-11-11T04:00:00Z");
    expect(await review(head("b"), { reviewsPerDay: 0, idempotencyKey: randomUUID() })).toMatchObject({ reason: "daily_cap" });
    expect(comments(1)).toHaveLength(1);
    expect(comments(1)[0]!.id).toBe(id);
    expect(comments(1)[0]!.body).toContain("It is tried again after midnight, 2026-11-12 00:00 (America/Maceio).");
    expect(comments(1)[0]!.body).toContain("<!-- polvo:cap-day kind=review day=2026-11-11 -->");
  });

  it("the quota taken between the gate and the claim says so too; a review outside an automation does not", async () => {
    w = await world(db, { timezone: ZONE });
    w.fakes.runs.respond(() => null);
    pull(1, "a");
    pull(2, "b");
    // The gate read 0 of 1; another review takes the one before this one claims it.
    const automationRunId = randomUUID();
    const base: ReviewRequest = {
      repo: REPO,
      prNumber: 1,
      headSha: sha("a"),
      agentId: "55555555-5555-4555-8555-555555555555",
      harness: "claude",
      reviewsPerDay: 1,
      reviewsPerPr: 10,
      origin: { kind: "automation", automationId: AUTOMATION, automationRunId, nodeId: "review" },
      idempotencyKey: `${automationRunId}:1`,
      allowDraft: false,
    };
    const services = w.fakes.services;
    const budget = w.fakes.budget;
    const check = budget.check.bind(budget);
    budget.check = async (...args) => {
      await takeGhQuota(w.space, { fullName: REPO, prNumber: 9, day: "2026-11-10", kind: "review", perDay: 1, perPr: 10 });
      budget.check = check;
      return check(...args);
    };
    const first = await startReview(w.scope, services, base);
    expect(first.row).toMatchObject({ state: "skipped", reason: "daily_cap" });
    expect(comments(1)).toHaveLength(1);
    expect(comments(1)[0]!.body).toContain("today's 1 reviews for this repo are used");
    // A review asked for outside an automation (a tool, the owner): nothing tries it again, so nothing is said.
    const tool = await startReview(w.scope, services, { ...base, prNumber: 2, headSha: sha("b"), origin: { kind: "owner", userId: randomUUID() }, idempotencyKey: randomUUID() });
    expect(tool.row).toMatchObject({ state: "skipped", reason: "daily_cap" });
    expect(comments(2)).toEqual([]);
  });

  it("a capped review the owner or a tool asked for is not shown as waiting on midnight, and does not silence the automation's comment that day", async () => {
    w = await world(db, { timezone: ZONE });
    w.fakes.runs.respond(() => null);
    pull(1, "a");
    const t = trigger();
    await t.poll(); // the pull request is known, as the Review page reads it
    const head = { key: `${REPO}#1@${sha("a")}`, payload: { prNumber: 1, headSha: sha("a") } };
    // The owner's review, capped: nothing tries it again, so nothing is said and the queue shows no cap.
    at("2026-11-10T10:00:00Z");
    expect(await review(head, { reviewsPerDay: 0, origin: { kind: "owner", userId: randomUUID() }, idempotencyKey: randomUUID() })).toMatchObject({
      reason: "daily_cap",
      automationId: null,
    });
    expect(comments(1)).toEqual([]);
    const owners = (await githubQueue(w.scope)).find((i) => i.prNumber === 1);
    expect(owners).toMatchObject({ kind: "loop" });
    expect(owners?.dailyCap).toBeUndefined();
    // The automation's review of the same head, capped the same day: the owner's row never said
    // anything, so this one does, once; and the queue now says it waits on midnight.
    at("2026-11-10T11:00:00Z");
    expect(await review(head, { reviewsPerDay: 0 })).toMatchObject({ reason: "daily_cap", automationId: AUTOMATION });
    expect(comments(1)).toHaveLength(1);
    expect(comments(1)[0]!.body).toContain("[auto-review] waits for tomorrow: today's 0 reviews for this repo are used.");
    expect((await githubQueue(w.scope)).find((i) => i.prNumber === 1)).toMatchObject({ dailyCap: { until: new Date("2026-11-11T03:00:00Z") } });
  });

  it("a fix skipped by the daily cap starts on the first tick after the reset, once (#542)", async () => {
    w = await world(db, { timezone: ZONE });
    const head = sha("a");
    w.gh.pull(REPO, { number: 1, sha: head, head: { ref: "feature-1", sha: head, repo: { full_name: REPO } }, files: [{ filename: "src/a.ts", patch: PATCH }] });
    await saveGhIdentity(w.space, { userId: BOT.id, login: BOT.login, avatarUrl: null, tokenKind: "fine_grained", expiresAt: null, scopes: [], status: "ok", message: null, checkedAt: new Date() });
    await seeGhPr(
      w.space,
      { fullName: REPO, number: 1, headSha: head, headRef: "feature-1", baseRef: "main", fromFork: false, draft: false, title: "PR 1", url: `${w.gh.url}/${REPO}/pull/1`, authorLogin: "dev", labels: [] },
      w.clock.now,
    );
    w.fakes.runs.respond(() => null);
    w.sandbox.onExec(() => ({ exitCode: 0, timedOut: false, output: "ok", durationMs: 1000 }));
    const tools = buildTools(() => w.scope);
    const node = buildNodes(() => w.scope, new Map(tools.map((t) => [t.name, t]))).find((n) => n.type === "github.fix")!;
    const reviewed = await review({ key: "k", payload: { prNumber: 1, headSha: head } });
    // Today's cap is used up: the fix is skipped, the review stays.
    const fix = async (fixesPerDay: number) => {
      const automationRunId = randomUUID();
      const c = {
        space: w.space,
        automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
        automationRunId,
        nodeId: "fix",
        attempt: 1,
        idempotencyKey: `${automationRunId}:fix:1`,
        config: node.config.parse({ agentId: "a1", checks: ["pnpm test"], reviewId: reviewed.id, findings: "all", attempts: 1, landFixes: "same_repo", fixesPerDay }),
        trigger: {},
        services: w.fakes.services,
        signal: new AbortController().signal,
        log: createMemoryLogger(),
      } as NodeRunContext<GithubFixNodeOutput>;
      let out = (await node.run!(c)) as NodeResult<GithubFixNodeOutput>;
      for (let i = 0; out.status === "waiting" && i < 5; i++) {
        w.fakes.runs.finish(out.wait.ref, { summary: "Done.", costMicrousd: 100_000 });
        out = (await node.resume!(c, out.wait)) as NodeResult<GithubFixNodeOutput>;
      }
      return out;
    };
    expect(await fix(0)).toMatchObject({ output: { state: "skipped" } });
    const fired: { key: string; payload: { event: string; prNumber: number; headSha: string; reviewId?: string } }[] = [];
    const tctx: TriggerContext<GithubPullRequestTriggerConfig> = {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      config: githubPullRequestTriggerConfig.parse({ repo: REPO, debounceMinutes: 1, events: [...GITHUB_PR_EVENTS], answerers: [] }),
      services: w.fakes.services,
      fire: (e) => {
        fired.push(e as (typeof fired)[number]);
        return Promise.resolve();
      },
    };
    const armed = { fired: new Map<number, string>(), ticks: 0 };
    const poll = () => pollOnce(w.scope, tctx, armed, { overdueBy: 0 });
    const retries = () => fired.filter((f) => f.payload.event === "ci_resumed");
    for (const time of ["2026-11-10T09:00:00Z", "2026-11-10T09:02:00Z", "2026-11-10T20:00:00Z", "2026-11-11T02:58:00Z"]) {
      at(time);
      await poll();
    }
    expect(retries()).toHaveLength(0); // before midnight there: nothing

    at("2026-11-11T03:02:00Z");
    await poll();
    expect(retries()).toHaveLength(1);
    expect(retries()[0]!.payload).toMatchObject({ prNumber: 1, headSha: head, reviewId: reviewed.id });
    await poll();
    expect(retries()).toHaveLength(1);
    expect(await fix(5)).toMatchObject({ output: { state: "fixed" } });
    at("2026-11-11T03:05:00Z");
    await poll();
    expect(retries()).toHaveLength(1);
  });

  it("a capped fix of findings, then a capped fix of answers the same day, rewrite the one comment with what each says", async () => {
    w = await world(db, { timezone: ZONE });
    pull(1, "a");
    const row = (id: string) =>
      ({ id, kind: "fix", state: "skipped", reason: "daily_cap", automationId: AUTOMATION, fromFork: false, headSha: sha("a"), createdAt: w.clock.now, finishedAt: w.clock.now }) as GhRun;
    await sayDailyCap(w.scope, { repo: REPO, prNumber: 1, row: row(randomUUID()), kind: "fix", perDay: 1 });
    expect(comments(1)).toHaveLength(1);
    const id = comments(1)[0]!.id;
    expect(comments(1)[0]!.body).toContain("[auto-fix] did not run:");
    expect(comments(1)[0]!.body).toContain("<!-- polvo:cap-day kind=fix day=2026-11-10 -->");
    // The fix of answers is tried again after midnight: the comment says so now.
    at("2026-11-10T12:00:00Z");
    await sayDailyCap(w.scope, { repo: REPO, prNumber: 1, row: row(randomUUID()), kind: "fix_again", perDay: 1 });
    expect(comments(1)).toHaveLength(1);
    expect(comments(1)[0]!.id).toBe(id);
    expect(comments(1)[0]!.body).toContain("[auto-fix] waits for tomorrow:");
    expect(comments(1)[0]!.body).toContain("<!-- polvo:cap-day kind=fix_again day=2026-11-10 -->");
    // Once more the same day, the same kind: nothing changes.
    const body = comments(1)[0]!.body;
    await sayDailyCap(w.scope, { repo: REPO, prNumber: 1, row: row(randomUUID()), kind: "fix_again", perDay: 1 });
    expect(comments(1)).toEqual([expect.objectContaining({ id, body })]);
  });
});

describe("the daily cap comment", () => {
  it("says what each kind waits for", () => {
    const o = { perDay: 5, at: new Date("2026-11-10T09:00:00Z"), timezone: ZONE };
    expect(capText({ ...o, kind: "fix_again" })).toBe(
      "[auto-fix] waits for tomorrow: today's 5 fix runs for this repo are used. It is tried again after midnight, 2026-11-11 00:00 (America/Maceio). To fix more pull requests a day, raise Fixes a day in the review bot's settings for this repo.",
    );
    expect(capText({ ...o, kind: "fix" })).toContain("[auto-fix] did not run: today's 5 fix runs for this repo are used. It is tried again by itself after midnight, 2026-11-11 00:00 (America/Maceio); no new commit is needed.");
    expect(capText({ ...o, kind: "review" })).toMatch(/^\[auto-review\] waits for tomorrow: today's 5 reviews for this repo are used\./);
    // A zone Intl does not know counts in UTC, and says so.
    expect(capText({ ...o, kind: "review", timezone: "Nowhere/Else" })).toContain("after midnight, 2026-11-11 00:00 (UTC).");
  });

  it("has a heading, and its day marker names the kind, so a fix of findings and one of answers each rewrite it", () => {
    const o = { perDay: 5, at: new Date("2026-11-10T09:00:00Z"), timezone: ZONE, ledgerId: "00000000-0000-4000-8000-000000000001", day: "2026-11-10" };
    expect(buildCapComment({ ...o, kind: "review" }).split("\n")[0]).toBe("### Review waits for tomorrow");
    expect(buildCapComment({ ...o, kind: "fix_again" }).split("\n")[0]).toBe("### Fix waits for tomorrow");
    expect(buildCapComment({ ...o, kind: "fix" }).split("\n")[0]).toBe("### Fix did not run");
    const fix = buildCapComment({ ...o, kind: "fix" });
    expect(fix).toContain(capDayMarker("fix", o.day));
    expect(fix).not.toContain(capDayMarker("fix_again", o.day));
    expect(buildCapComment({ ...o, kind: "fix_again" })).not.toContain(capDayMarker("fix", o.day));
    for (const kind of ["review", "fix", "fix_again"] as const) expect(buildCapComment({ ...o, kind })).toMatch(CAP_DAY_MARKER_RE);
  });
});
