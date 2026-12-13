// `github.pull_request` (contract §2.1) against the fake GitHub and a real tenant schema: ETags,
// debounce, one firing per head, loop and fork rules, pauses, catch-up and the rate limit.
import { getGhIdentity, getGhPr, getGhRepo, insertGhRun, listGhRuns, listOpenGhPrs, saveGhIdentity, seeGhPr, updateGhRun, upsertGhRepo } from "@polvo/db/github";
import type { SpaceContext, TriggerContext } from "@polvo/kernel";
import { createTestHost } from "@polvo/kernel/testing";
import { GITHUB_PR_EVENTS, githubPullRequestTriggerConfig, type GithubPullRequestTriggerConfig } from "@polvo/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CI_REVIEW_WAIT_MS, CI_UNREADABLE_RETRY_MS } from "../src/ci.js";
import { CI_UNREAD, CI_UNREADABLE } from "../src/loop.js";
import { githubPlugin } from "../src/plugin.js";
import { githubQueue } from "../src/queue.js";
import type { FakeActionsRun } from "../src/testing/index.js";
import { pollOnce, SYNC_SETTLE_MS } from "../src/trigger.js";
import {
  BOT,
  databaseAvailable,
  markedMessage,
  openTestDb,
  REPO,
  sha,
  SKIP_MESSAGE,
  TOKEN,
  world,
  type TestDb,
  type World,
} from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const AUTOMATION = "33333333-3333-4333-8333-333333333333";

describe.skipIf(!available)("github.pull_request", () => {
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

  function trigger(over: Partial<GithubPullRequestTriggerConfig> = {}) {
    const fired: { key: string; payload: unknown; overlap?: string }[] = [];
    const tctx: TriggerContext<GithubPullRequestTriggerConfig> = {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review new PRs · acme/app" },
      config: githubPullRequestTriggerConfig.parse({ repo: REPO, debounceMinutes: 1, ...over }),
      services: w.fakes.services,
      fire: (e) => {
        fired.push(e);
        return Promise.resolve();
      },
    };
    const armed = { fired: new Map<number, string>(), ticks: 0 };
    const poll = (overdueBy = 0) => pollOnce(w.scope, tctx, armed, { overdueBy });
    return { fired, poll, armed, tctx };
  }
  const later = (ms: number) => {
    w.clock.now = new Date(w.clock.now.getTime() + ms);
  };
  const repoRow = () => getGhRepo(w.space, REPO);

  for (const refuse of [false, true]) {
    it(refuse ? "keeps cache cleanup when the constrained emitter refuses" : "publishes closed PRs through the production event declaration", async () => {
      w = await world(db);
      let events: SpaceContext["events"] | undefined;
      const { manifest: production } = githubPlugin;
      if (!production.uses) throw new Error("GitHub's manifest does not declare capabilities");
      const manifest = refuse ? { ...production, uses: { ...production.uses, emits: [] } } : production;
      const host = await createTestHost({
        space: w.space,
        plugins: [{ manifest, enable(ctx) { events = ctx.events; } }],
      });
      try {
        if (!events) throw new Error("Plugin was not enabled");
        const scoped = { ...w.scope, ctx: { ...w.scope.ctx, events } };
        const closed = vi.fn();
        host.kernel.events.on("github.pull.closed", closed);
        const ready = vi.fn();
        host.kernel.events.on("evals.subject.ready", ready);
        const caches = vi.spyOn(w.sandbox, "dropCache");
        const t = trigger();
        w.gh.pull(REPO, { number: 1, sha: sha("a") });
        await pollOnce(scoped, t.tctx, t.armed, { overdueBy: 0 });
        expect(closed).not.toHaveBeenCalled();
        w.gh.pull(REPO, { number: 1, sha: sha("a"), state: "closed" });
        await pollOnce(scoped, t.tctx, t.armed, { overdueBy: 0 });
        await pollOnce(scoped, t.tctx, t.armed, { overdueBy: 0 });
        expect(caches).toHaveBeenCalledTimes(1);
        if (refuse) {
          expect(closed).not.toHaveBeenCalled();
          expect(ready).not.toHaveBeenCalled();
        } else {
          expect(closed).toHaveBeenCalledExactlyOnceWith({ spaceId: w.space.id, repo: REPO, prNumber: 1 });
          expect(ready).toHaveBeenCalledExactlyOnceWith({
            spaceId: w.space.id, source: "github", ref: `${REPO.toLowerCase()}#1`, kind: "code_change",
          });
        }
      } finally {
        await host.dispose();
      }
    });
  }

  it("debounces a head, fires it once with its key, and polls with the ETag", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: sha("a") });
    const t = trigger();
    await t.poll();
    expect(t.fired).toHaveLength(0); // seen just now: pushes may still be landing
    later(61_000);
    await t.poll();
    expect(t.fired).toEqual([
      expect.objectContaining({ key: `${REPO}#1@${sha("a")}`, overlap: "allow" }),
    ]);
    expect(t.fired[0]!.payload).toMatchObject({ repo: REPO, prNumber: 1, headSha: sha("a"), fromFork: false, event: "opened" });
    const lists = w.gh.state.requests.filter((r) => r.path === `/repos/${REPO}/pulls`);
    expect(lists[1]!.ifNoneMatch).toMatch(/^W\//);
    expect((await repoRow())?.lastPollOutcome).toBe("not_modified");
    later(61_000);
    await t.poll();
    expect(t.fired).toHaveLength(1);

    // A new head starts its own debounce, then fires under its own key.
    w.gh.pull(REPO, { number: 1, sha: sha("b") });
    later(61_000);
    await t.poll();
    expect(t.fired).toHaveLength(1);
    later(61_000);
    await t.poll();
    expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${sha("a")}`, `${REPO}#1@${sha("b")}`]);
    expect(t.fired[1]!.payload).toMatchObject({ event: "new_commit" });
  });

  it("closes by when the list was read: a PR seen while it was read stays open, one seen before closes (#192)", async () => {
    w = await world(db);
    const t0 = w.clock.now;
    w.gh.pull(REPO, { number: 1, sha: sha("a") });
    const seen = (n: number) => ({ fullName: REPO, number: n, headSha: sha(String(n)), headRef: `feature-${n}`, baseRef: "main", fromFork: false, draft: false, title: `PR ${n}`, url: `${w.gh.url}/${REPO}/pull/${n}`, authorLogin: "dev", labels: [] });
    // #2 was seen before this poll asked GitHub; #3 by a manual run while the list was on its way.
    await seeGhPr(w.space, seen(2), new Date(t0.getTime() - 1000));
    await seeGhPr(w.space, seen(3), new Date(t0.getTime() + 1000));
    // The clock reads t0 until the list request reaches GitHub, t1 after it.
    const t1 = new Date(t0.getTime() + 2000);
    const listed = () => w.gh.state.requests.some((r) => r.path === `/repos/${REPO}/pulls`);
    const scope = { ...w.scope, deps: { ...w.scope.deps, now: () => (listed() ? t1 : t0) } };
    const t = trigger();
    await pollOnce(scope, t.tctx, t.armed, { overdueBy: 0 });
    expect(listed()).toBe(true);
    expect((await listOpenGhPrs(w.space, REPO)).map((p) => p.number).sort()).toEqual([1, 3]);
    expect(await getGhPr(w.space, REPO, 2)).toMatchObject({ closedAt: t1 });
  });

  it("a PR left open because it was seen after the list was read closes on the next poll, even when the list is unchanged (#192)", async () => {
    w = await world(db);
    const t0 = w.clock.now;
    w.gh.pull(REPO, { number: 1, sha: sha("a") });
    // #3 opened while the list was on its way; a manual run recorded it as open.
    const seen3 = { fullName: REPO, number: 3, headSha: sha("3"), headRef: "feature-3", baseRef: "main", fromFork: false, draft: false, title: "PR 3", url: `${w.gh.url}/${REPO}/pull/3`, authorLogin: "dev", labels: [] };
    await seeGhPr(w.space, seen3, new Date(t0.getTime() + 1000));
    const lists = () => w.gh.state.requests.filter((r) => r.path === `/repos/${REPO}/pulls`);
    const t1 = new Date(t0.getTime() + 2000);
    const scope = { ...w.scope, deps: { ...w.scope.deps, now: () => (lists().length ? t1 : t0) } };
    const t = trigger();
    await pollOnce(scope, t.tctx, t.armed, { overdueBy: 0 });
    expect((await listOpenGhPrs(w.space, REPO)).map((p) => p.number).sort()).toEqual([1, 3]);
    // The list's ETag is not kept while #3 stays open on an older list.
    expect((await repoRow())?.etag).toBeNull();
    // #3 closes on GitHub before the next poll: the open list is the same as the one already read.
    w.gh.pull(REPO, { number: 3, sha: sha("3"), state: "closed" });
    later(61_000);
    await t.poll();
    expect(lists()[1]!.ifNoneMatch).toBeNull(); // read in full, not answered with a 304
    expect((await listOpenGhPrs(w.space, REPO)).map((p) => p.number)).toEqual([1]);
    expect((await getGhPr(w.space, REPO, 3))?.closedAt).not.toBeNull();
    // Nothing deferred any more: the ETag is kept again, and the next unchanged list is a 304.
    expect((await repoRow())?.etag).toMatch(/^W\//);
    later(61_000);
    await t.poll();
    expect(lists()[2]!.ifNoneMatch).toMatch(/^W\//);
    expect((await repoRow())?.lastPollOutcome).toBe("not_modified");
  });

  it("skips a head only for the bot's id AND this install's mark, or the fix branch (R-05)", async () => {
    w = await world(db);
    const ledgerId = "11111111-1111-4111-8111-111111111111";
    const marked = (parent: string, old = false) => markedMessage(w.space, { ledgerId, parentSha: parent, old });
    // A bare trailer line from anyone: reviewed.
    w.gh.pull(REPO, { number: 2, sha: sha("2") }, { message: "Fix typo\n\nAuto-Run: 1234" });
    // The token's own account wrote it, with no mark (an owner's token on the owner's commit): reviewed.
    w.gh.pull(REPO, { number: 3, sha: sha("3") }, { authorId: BOT.id, committerId: BOT.id });
    // The fix branch: polvo's own by name, under the old prefix (#4) and the new one (#9).
    w.gh.pull(REPO, { number: 4, sha: sha("4"), head: { ref: "agent/fix-1-abcdef123456", sha: sha("4"), repo: { full_name: REPO } } });
    w.gh.pull(REPO, { number: 9, sha: sha("9"), head: { ref: "polvo/fix-1-abcdef123456", sha: sha("9"), repo: { full_name: REPO } } });
    // A base sync's merge PR into a held head (#414): the base's commits, polvo's own by name.
    w.gh.pull(REPO, { number: 11, sha: sha("b"), head: { ref: "polvo/sync_1", sha: sha("b"), repo: { full_name: REPO } }, base: { ref: "v0.5.0" } });
    // A chat titled "Sync" published as `polvo/sync-2` (its name was taken): a person's, reviewed.
    w.gh.pull(REPO, { number: 12, sha: sha("12"), head: { ref: "polvo/sync-2", sha: sha("12"), repo: { full_name: REPO } }, base: { ref: "v0.5.0" } });
    // A fork, on a trigger that reviews forks: reviewed.
    w.gh.pull(REPO, { number: 5, sha: sha("5"), head: { ref: "patch-1", sha: sha("5"), repo: { full_name: "stranger/app" } } });
    // The bot's account AND a valid mark on its parent: polvo's own, under the trailer's name
    // (`Auto-Run:`, #6) and its old one (`Polvo-Run:`, #10, a fix commit made before #234).
    w.gh.pull(REPO, { number: 6, sha: sha("6") }, { message: marked(sha("e")), authorId: BOT.id, parents: [sha("e")] });
    w.gh.pull(REPO, { number: 10, sha: sha("a") }, { message: marked(sha("e"), true), authorId: BOT.id, parents: [sha("e")] });
    // A valid mark copied by someone else: reviewed.
    w.gh.pull(REPO, { number: 7, sha: sha("7") }, { message: marked(sha("e")), authorId: 7, committerId: 7, parents: [sha("e")] });
    // The bot's account with a mark copied onto another parent: reviewed.
    w.gh.pull(REPO, { number: 8, sha: sha("8") }, { message: marked(sha("e")), authorId: BOT.id, parents: [sha("f")] });
    // Six heads to review: above the default `catchUp` (5 a tick), which is not what this test is about.
    const t = trigger({ forks: "review", catchUp: 10 });
    await t.poll();
    later(61_000);
    await t.poll();
    expect(new Set(t.fired.map((f) => f.key))).toEqual(new Set([2, 3, 5, 7, 8, 12].map((n) => `${REPO}#${n}@${sha(String(n))}`)));
    expect(t.fired.find((f) => f.key.includes("#5@"))!.payload).toMatchObject({ fromFork: true });
    // The own-head check is remembered per head: the commit is read once.
    later(61_000);
    await t.poll();
    // The commit itself, not its CI (check runs and statuses, read by the CI watch).
    const commitReads = w.gh.state.requests.filter((r) => /\/commits\/[^/]+$/.test(r.path));
    expect(commitReads).toHaveLength(8); // every PR but #4, #9 and #11, known by their branch names
  });

  it("skips pull requests from forks by default, quietly and for good; `forks: review` fires them (#116)", async () => {
    w = await world(db);
    const fork = (n: number) =>
      w.gh.pull(REPO, { number: n, sha: sha(String(n)), head: { ref: `patch-${n}`, sha: sha(String(n)), repo: { full_name: `outsider${n}/app` } } });
    fork(5);
    fork(6);
    w.gh.pull(REPO, { number: 7, sha: sha("7") });
    // The default, and a trigger stored before the setting existed (no `forks` key): skip.
    const stored = trigger();
    expect(stored.tctx.config.forks).toBe("skip");
    for (let i = 0; i < 3; i++) {
      await stored.poll();
      later(61_000);
    }
    expect(stored.fired.map((f) => f.key)).toEqual([`${REPO}#7@${sha("7")}`]);
    // A new head on a fork is skipped too, the next day as well: no retry, no comment.
    w.gh.pull(REPO, { number: 6, sha: sha("e"), head: { ref: "patch-6", sha: sha("e"), repo: { full_name: "outsider6/app" } } });
    w.clock.now = new Date(w.clock.now.getTime() + 86_400_000);
    for (let i = 0; i < 2; i++) {
      await stored.poll();
      later(61_000);
    }
    expect(stored.fired).toHaveLength(1);
    expect(w.gh.state.writes.filter((x) => x.path.includes("/comments"))).toEqual([]);
    // Set to review: the forks fire like any other pull request.
    const reviewing = trigger({ forks: "review" });
    await reviewing.poll();
    expect(new Set(reviewing.fired.map((f) => f.key))).toEqual(new Set([`${REPO}#5@${sha("5")}`, `${REPO}#6@${sha("e")}`, `${REPO}#7@${sha("7")}`]));
    expect(reviewing.fired.find((f) => f.key.includes("#5@"))!.payload).toMatchObject({ fromFork: true });
  });

  it("leaves drafts and other base branches alone unless asked", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 6, sha: sha("6"), draft: true });
    w.gh.pull(REPO, { number: 7, sha: sha("7"), base: { ref: "release" } });
    const plain = trigger();
    await plain.poll();
    later(61_000);
    await plain.poll();
    expect(plain.fired.map((f) => f.key)).toEqual([`${REPO}#7@${sha("7")}`]);
    const drafts = trigger({ includeDrafts: true, baseBranch: "main" });
    await drafts.poll();
    expect(drafts.fired.map((f) => f.key)).toEqual([`${REPO}#6@${sha("6")}`]);
  });

  describe("onlyLabel (#235)", () => {
    const label = (n: number, ...names: string[]) => {
      w.gh.state.repos[REPO]!.labels[n] = names;
    };
    /** Every path the trigger asked GitHub for, past the open list. */
    const beyondList = () => w.gh.state.requests.map((r) => r.path).filter((p) => p.startsWith(`/repos/${REPO}/`) && p !== `/repos/${REPO}/pulls`);

    it("an unlabelled PR fires nothing, writes nothing, and is not read past the list; labelled in any case, it fires once with its head", async () => {
      w = await world(db);
      w.gh.pull(REPO, { number: 1, sha: sha("a") });
      label(1, "bug");
      const t = trigger({ onlyLabel: "auto-review" });
      for (let i = 0; i < 4; i++) {
        await t.poll();
        later(61_000);
      }
      expect(t.fired).toEqual([]);
      expect(w.gh.state.writes).toEqual([]);
      expect(await listGhRuns(w.space, { fullName: REPO, prNumber: 1, limit: 10 })).toEqual([]);
      expect(beyondList()).toEqual([]);
      expect((await getGhPr(w.space, REPO, 1))?.labels).toEqual(["bug"]);

      // Labelled later: the list changes (a new ETag), and the next poll fires the current head.
      w.gh.pull(REPO, { number: 1, sha: sha("b") });
      later(61_000);
      await t.poll();
      expect(t.fired).toEqual([]); // the new head's debounce first
      later(61_000);
      label(1, "bug", "Auto-Review");
      await t.poll();
      expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${sha("b")}`]);
      expect(t.fired[0]!.payload).toMatchObject({ headSha: sha("b"), event: "new_commit" });
      later(61_000);
      await t.poll();
      expect(t.fired).toHaveLength(1);
    });

    it("taking the label off stops new work: a new commit fires nothing; back on, a reviewed head starts nothing and a new one fires", async () => {
      w = await world(db);
      w.gh.pull(REPO, { number: 1, sha: sha("a") });
      label(1, "auto-review");
      const t = trigger({ onlyLabel: "auto-review" });
      await t.poll();
      later(61_000);
      await t.poll();
      expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${sha("a")}`]);

      // Off, then on again on the head already fired: nothing new.
      label(1);
      later(61_000);
      await t.poll();
      label(1, "AUTO-REVIEW");
      later(61_000);
      await t.poll();
      expect(t.fired).toHaveLength(1);

      // Off, then a commit: nothing, however long it waits.
      label(1);
      w.gh.pull(REPO, { number: 1, sha: sha("b") });
      for (let i = 0; i < 4; i++) {
        later(61_000);
        await t.poll();
      }
      expect(t.fired).toHaveLength(1);

      // Back on: that commit is reviewed as usual.
      label(1, "auto-review");
      later(61_000);
      await t.poll();
      expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${sha("a")}`, `${REPO}#1@${sha("b")}`]);
    });

    it("a PR labelled before the upgrade (stored labels [], the list's ETag still current) fires once the upgrade drops the ETag", async () => {
      w = await world(db);
      w.gh.pull(REPO, { number: 1, sha: sha("a") });
      label(1, "auto-review");
      const t = trigger({ onlyLabel: "auto-review" });
      await t.poll();
      const stored = await getGhPr(w.space, REPO, 1);
      expect(stored?.labels).toEqual(["auto-review"]);
      // The row as an older polvo left it: no labels column, so [] after the migration adds it;
      // the stored list ETag is the one GitHub still answers 304 to.
      const { fullName, number, headSha, headRef, baseRef, fromFork, draft, title, url, authorLogin } = stored!;
      await seeGhPr(w.space, { fullName, number, headSha, headRef, baseRef, fromFork, draft, title, url, authorLogin, labels: [] }, w.clock.now);
      expect((await repoRow())?.etag).toMatch(/^W\//);
      later(61_000);
      await t.poll();
      expect((await repoRow())?.lastPollOutcome).toBe("not_modified");
      expect(t.fired).toEqual([]); // what the ETag alone would leave: the label is never read
      // What tenant 0035 / space 0011 do to every repo: the next poll reads the list in full.
      await upsertGhRepo(w.space, REPO, { etag: null });
      later(61_000);
      await t.poll();
      const lists = w.gh.state.requests.filter((r) => r.path === `/repos/${REPO}/pulls`);
      expect(lists.at(-1)!.ifNoneMatch).toBeNull();
      expect((await getGhPr(w.space, REPO, 1))?.labels).toEqual(["auto-review"]);
      expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${sha("a")}`]);
    });

    it("an empty label fires on every PR, labelled or not", async () => {
      w = await world(db);
      w.gh.pull(REPO, { number: 1, sha: sha("a") });
      w.gh.pull(REPO, { number: 2, sha: sha("b") });
      label(2, "auto-review");
      const t = trigger({ onlyLabel: "" });
      await t.poll();
      later(61_000);
      await t.poll();
      expect(t.fired.map((f) => f.key).sort()).toEqual([`${REPO}#1@${sha("a")}`, `${REPO}#2@${sha("b")}`]);
    });
  });

  it("never fires more than the per-tick limit, every tick, not only after a sleep (R-13)", async () => {
    w = await world(db);
    for (const n of [21, 22, 23, 24, 25]) w.gh.pull(REPO, { number: n, sha: sha(String(n % 10)) });
    const t = trigger({ catchUp: 2 });
    await t.poll(); // first tick: seen, still settling
    later(61_000);
    await t.poll(0); // an ordinary tick, not a catch-up
    expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#25@${sha("5")}`, `${REPO}#24@${sha("4")}`]);
    later(61_000);
    await t.poll(0);
    expect(t.fired).toHaveLength(4);
    later(61_000);
    await t.poll(0);
    expect(new Set(t.fired.map((f) => f.key)).size).toBe(5);
  });

  it("does nothing while paused, globally or for the repo, or without a token", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: sha("a") });
    const t = trigger();
    await upsertGhRepo(w.space, REPO, { paused: true });
    await t.poll();
    expect(await repoRow()).toMatchObject({ lastPollOutcome: "error", lastPollMessage: "Paused for this repository." });
    await upsertGhRepo(w.space, REPO, { paused: false });
    w.config.paused = true;
    later(120_000);
    await t.poll();
    expect((await repoRow())?.lastPollMessage).toBe("Paused for every repository.");
    w.config.paused = false;
    w.secrets.delete("token");
    await t.poll();
    expect((await repoRow())?.lastPollMessage).toMatch(/No GitHub token/);
    expect(t.fired).toHaveLength(0);
    expect(w.gh.state.requests).toHaveLength(0);
  });

  it("after a sleep fires at most the catch-up limit, then the rest", async () => {
    w = await world(db);
    for (const n of [11, 12, 13, 14]) w.gh.pull(REPO, { number: n, sha: sha(String(n % 10)) });
    const seed = trigger({ catchUp: 2 });
    await seed.poll(); // seen, still settling
    const t = trigger({ catchUp: 2 });
    t.armed.ticks = 1; // an armed poller that has ticked before
    later(30 * 60_000); // the laptop slept
    await t.poll(30 * 60_000);
    expect(t.fired).toHaveLength(2);
    await t.poll(0);
    expect(t.fired).toHaveLength(4);
    expect(new Set(t.fired.map((f) => f.key)).size).toBe(4);
  });

  describe("a review skipped for a reason that passes by itself", () => {
    const HEAD = sha("a");
    const skip = (reason: string, over: Partial<Parameters<typeof insertGhRun>[1]> = {}) =>
      insertGhRun(w.space, {
        kind: "review",
        state: "skipped",
        reason,
        source: "automation",
        harness: "claude",
        automationId: AUTOMATION,
        fullName: REPO,
        prNumber: 1,
        prTitle: "PR 1",
        prUrl: `${w.gh.url}/${REPO}/pull/1`,
        headSha: HEAD,
        fromFork: false,
        createdAt: w.clock.now,
        finishedAt: w.clock.now,
        ...over,
      });
    /** The head fired, as on any tick after its debounce. */
    async function firedHead() {
      w = await world(db);
      w.gh.pull(REPO, { number: 1, sha: HEAD });
      const t = trigger();
      await t.poll();
      later(61_000);
      await t.poll();
      expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${HEAD}`]);
      return t;
    }
    const comments = () => w.gh.state.repos[REPO]!.comments[1] ?? [];

    it("the daily cap: the same head fires again after midnight, once, and not before", async () => {
      const t = await firedHead(); // 09:02 UTC
      const row = await skip("daily_cap");
      // Every tick of the day the cap holds: nothing fires, nothing is said on the PR.
      for (const time of ["09:05", "12:00", "18:00", "23:58"]) {
        w.clock.now = new Date(`2026-11-10T${time}:00Z`);
        await t.poll();
      }
      expect(t.fired).toHaveLength(1);
      // 00:02 the next day: the counters started again.
      w.clock.now = new Date("2026-11-11T00:02:00Z");
      await t.poll();
      expect(t.fired).toHaveLength(2);
      expect(t.fired[1]).toMatchObject({ key: `${REPO}#1@${HEAD}:again:${row.id}:2026-11-11`, overlap: "allow" });
      expect(t.fired[1]!.payload).toMatchObject({ repo: REPO, prNumber: 1, headSha: HEAD });
      // The run has not written its row yet: later ticks do not ask again.
      later(61_000);
      await t.poll();
      later(61_000);
      await t.poll();
      expect(t.fired).toHaveLength(2);
      // Another poller of the same automation (the process started again) asks under the same
      // key, which the automation's runs keep unique: no second run.
      const next = trigger();
      await next.poll();
      await next.poll();
      expect(next.fired.map((f) => f.key).filter((k) => k.includes(":again:"))).toEqual([t.fired[1]!.key]);
      expect(comments()).toHaveLength(0);
    });

    it("skipped again, it waits for the next midnight; reviewed, it is left alone", async () => {
      const t = await firedHead();
      await skip("daily_cap");
      w.clock.now = new Date("2026-11-11T00:02:00Z");
      await t.poll();
      expect(t.fired).toHaveLength(2);
      // The retry met the cap again: a new row, today's. Nothing more today, at any tick.
      const second = await skip("daily_cap");
      for (const hours of [1, 8, 14]) {
        w.clock.now = new Date(`2026-11-11T${String(hours).padStart(2, "0")}:30:00Z`);
        await t.poll();
      }
      expect(t.fired).toHaveLength(2);
      w.clock.now = new Date("2026-11-12T00:05:00Z");
      await t.poll();
      expect(t.fired).toHaveLength(3);
      expect(t.fired[2]!.key).toBe(`${REPO}#1@${HEAD}:again:${second.id}:2026-11-12`);
      // That one was reviewed: the newest row of the head is no skip, so nothing fires again.
      await skip("daily_cap", { state: "posted", reason: null });
      w.clock.now = new Date("2026-11-13T00:05:00Z");
      await t.poll();
      expect(t.fired).toHaveLength(3);
    });

    it("a pause fires again on the next tick that polls; a run still going holds it back", async () => {
      const t = await firedHead();
      const row = await skip("paused");
      const fix = await skip("paused", { kind: "fix", state: "running", reason: null, finishedAt: null });
      later(61_000);
      await t.poll();
      expect(t.fired).toHaveLength(1);
      await updateGhRun(w.space, fix.id, { state: "fixed" });
      await upsertGhRepo(w.space, REPO, { paused: true });
      later(61_000);
      await t.poll(); // still paused: the tick does not poll
      expect(t.fired).toHaveLength(1);
      await upsertGhRepo(w.space, REPO, { paused: false });
      later(61_000);
      await t.poll();
      expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${HEAD}`, `${REPO}#1@${HEAD}:again:${row.id}:2026-11-10`]);
    });

    it("a skip the owner must act on, another automation's skip and an older head's are not tried again", async () => {
      const t = await firedHead();
      await skip("daily_cap", { automationId: "44444444-4444-4444-8444-444444444444" });
      await skip("daily_cap", { headSha: sha("9") });
      for (const reason of ["too_large", "pr_cap", "stale_head", "draft", "own_commit", "duplicate"]) {
        later(1_000);
        await skip(reason);
        w.clock.now = new Date(w.clock.now.getTime() + 2 * 86_400_000);
        await t.poll();
        expect(t.fired).toHaveLength(1);
      }
    });

    it("counts toward the per-tick limit", async () => {
      w = await world(db);
      for (const n of [1, 2, 3]) w.gh.pull(REPO, { number: n, sha: sha(String(n)) });
      const t = trigger({ catchUp: 2 });
      await t.poll();
      later(61_000);
      await t.poll();
      await t.poll();
      expect(t.fired).toHaveLength(3);
      for (const n of [1, 2, 3]) await skip("budget", { prNumber: n, headSha: sha(String(n)) });
      w.clock.now = new Date("2026-11-11T00:02:00Z");
      await t.poll();
      expect(t.fired).toHaveLength(5);
      // The two already asked for do not hold the third back.
      await t.poll();
      await t.poll();
      expect(t.fired).toHaveLength(6);
      expect(new Set(t.fired.map((f) => f.key)).size).toBe(6);
    });
  });

  it("answers GitHub's rate limit with the time it resets", async () => {
    w = await world(db);
    w.gh.state.rateRemaining = 0;
    const t = trigger();
    const answer = await t.poll();
    expect(answer).toEqual({ nextInMs: expect.any(Number) as number });
    expect((answer as { nextInMs: number }).nextInMs).toBeGreaterThanOrEqual(60_000);
    expect((await repoRow())?.lastPollOutcome).toBe("rate_limited");
  });
});

describe.skipIf(!available)("github.pull_request: the CI watch (github-loop §3.2)", () => {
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

  const HEAD = sha("a");
  function trigger(over: Partial<GithubPullRequestTriggerConfig> = {}) {
    const fired: { key: string; payload: { event: string; headSha: string } }[] = [];
    const tctx: TriggerContext<GithubPullRequestTriggerConfig> = {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      config: githubPullRequestTriggerConfig.parse({ repo: REPO, debounceMinutes: 1, events: [...GITHUB_PR_EVENTS], ...over }),
      services: w.fakes.services,
      fire: (e) => {
        fired.push(e as (typeof fired)[number]);
        return Promise.resolve();
      },
    };
    const armed = { fired: new Map<number, string>(), ticks: 0 };
    return { fired, ci: () => fired.filter((f) => f.payload.event === "ci_failed"), poll: () => pollOnce(w.scope, tctx, armed, { overdueBy: 0 }) };
  }
  const later = (ms: number) => {
    w.clock.now = new Date(w.clock.now.getTime() + ms);
  };
  const pr = () => getGhPr(w.space, REPO, 1);
  const runsRead = () => w.gh.state.requests.filter((r) => r.path === `/repos/${REPO}/actions/runs`).length;
  const reruns = () => w.gh.state.writes.filter((x) => x.path.endsWith("/rerun-failed-jobs"));
  const comments = () => w.gh.state.repos[REPO]!.comments[1] ?? [];
  const setRuns = (runs: FakeActionsRun[]) => {
    w.gh.state.repos[REPO]!.actions = runs;
  };
  const failing = (o: Partial<FakeActionsRun> = {}): FakeActionsRun => ({
    id: 77,
    head_sha: HEAD,
    status: "completed",
    conclusion: "failure",
    jobs: [{ id: 701, name: "test (api)", status: "completed", conclusion: "failure" }],
    ...o,
  });
  /** A job GitHub failed without starting it, as the jobs API has it: no runner, no step. */
  const unstarted = (id: number, name: string) => ({ id, name, status: "completed", conclusion: "failure", steps: [], runner_id: 0, runner_name: "" });
  const logEntries = () =>
    (w.scope.ctx.log as unknown as { entries: { level: string; msg: string; data: Record<string, unknown> }[] }).entries;
  /** A clean review of the head under the autonomous rubric, as `post` leaves it. */
  const cleanReview = () =>
    insertGhRun(w.space, {
        kind: "review",
        state: "posted",
        source: "automation",
        harness: "claude",
        automationId: AUTOMATION,
        fullName: REPO,
        prNumber: 1,
        prTitle: "PR 1",
        prUrl: `${w.gh.url}/${REPO}/pull/1`,
        headSha: HEAD,
        fromFork: false,
        findings: { version: 2, summary: "Looks good.", findings: [] },
      });

  it("reads pending CI with backoff, then says ready on green for a clean review", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    setRuns([{ id: 5, head_sha: HEAD, status: "in_progress" }]);
    const t = trigger({ events: ["opened", "new_commit", "ready_for_review"] }); // no ci_failed: ready still comes
    await t.poll();
    await cleanReview();
    expect(await pr()).toMatchObject({ ciSha: HEAD, ciState: "pending" });
    expect((await pr())!.ciNextAt!.getTime() - w.clock.now.getTime()).toBe(30_000);
    expect(runsRead()).toBe(1);
    await t.poll(); // not due yet
    expect(runsRead()).toBe(1);
    // Each read waits the next step: 30 s → 60 s → 2 min → 5 min → 5 min.
    for (const [wait, next] of [[30_000, 60_000], [60_000, 120_000], [120_000, 300_000], [300_000, 300_000]] as const) {
      later(wait);
      await t.poll();
      const row = (await pr())!;
      expect(row.ciNextAt!.getTime() - row.ciCheckedAt!.getTime()).toBe(next);
    }
    expect(runsRead()).toBe(5);
    expect(comments()).toHaveLength(0); // never ready while CI runs
    setRuns([{ id: 5, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    later(300_000);
    await t.poll();
    expect(await pr()).toMatchObject({ ciState: "green", ciNextAt: null, readySha: HEAD });
    expect(comments()).toHaveLength(1);
    expect(comments()[0]!.body).toContain("CI: green (1 job).");
    later(600_000);
    await t.poll();
    expect(runsRead()).toBe(6); // done with this head
    expect(t.ci()).toHaveLength(0);
  });

  // Live: the warn came on every read of a running CI. GitHub's refusal stands until the token
  // changes: warned once per repository and read, then debug; the PR keeps what was not read.
  it("check runs refused while CI runs: warned once, kept on the PR, said on the ready comment", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { denied: ["runs"] } };
    setRuns([{ id: 5, head_sha: HEAD, status: "in_progress" }]);
    const t = trigger();
    await t.poll();
    await cleanReview();
    for (const wait of [30_000, 60_000, 120_000]) {
      later(wait);
      await t.poll();
    }
    expect(runsRead()).toBe(4);
    const entries = (w.scope.ctx.log as unknown as { entries: { level: string; msg: string; data: { source?: string } }[] }).entries;
    const refusals = entries.filter((e) => e.msg === "github read failed: treated as unreadable" && e.data.source === "check runs");
    expect(refusals.map((e) => e.level)).toEqual(["warn", "debug", "debug", "debug"]);
    expect(await pr()).toMatchObject({ ciState: "pending", ciUnread: [{ source: "check runs", denied: true }] });
    setRuns([{ id: 5, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    later(300_000);
    await t.poll();
    expect(await pr()).toMatchObject({ ciState: "green", readySha: HEAD, ciUnread: [{ source: "check runs", denied: true }] });
    expect(comments()[0]!.body).toContain("CI: green (1 job). [auto-fix] could not read the check runs: the GitHub token has no access to them.");
  });

  it("re-runs the failed jobs once per head, then fires ci_failed once", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    setRuns([failing()]);
    await cleanReview();
    const t = trigger();
    await t.poll();
    expect(reruns().map((x) => x.path)).toEqual([`/repos/${REPO}/actions/runs/77/rerun-failed-jobs`]);
    expect(await pr()).toMatchObject({ ciState: "pending", ciReranSha: HEAD });
    expect(t.ci()).toHaveLength(0);
    // The re-run fails again.
    setRuns([failing({ run_attempt: 2 })]);
    later(30_000);
    await t.poll();
    expect(reruns()).toHaveLength(1);
    expect(t.ci()).toEqual([expect.objectContaining({ key: `${REPO}#1@${HEAD}:ci`, overlap: "allow" })]);
    expect(t.ci()[0]!.payload).toMatchObject({ event: "ci_failed", headSha: HEAD });
    expect(await pr()).toMatchObject({ ciState: "red", ciFiredSha: HEAD, ciNextAt: null });
    later(600_000);
    await t.poll();
    await trigger().poll(); // another automation on the repo
    expect(t.ci()).toHaveLength(1);
    expect(comments()).toHaveLength(0);
  });

  it("unreadable CI is learned, logged and read again slowly, never ready", async () => {
    w = await world(db);
    await saveGhIdentity(w.space, { userId: BOT.id, login: BOT.login, avatarUrl: null, tokenKind: "fine_grained", expiresAt: null, scopes: [], status: "ok", message: null, checkedAt: new Date() });
    w.gh.state.tokens[TOKEN]!.permissions = { actions: "none" };
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { denied: ["runs", "statuses"] } };
    const t = trigger();
    await t.poll();
    await cleanReview();
    const row = (await pr())!;
    expect(row.ciState).toBe("unknown");
    expect(row.ciNextAt!.getTime() - row.ciCheckedAt!.getTime()).toBe(CI_UNREADABLE_RETRY_MS);
    const scopes = (await getGhIdentity(w.space))!.scopes;
    expect(scopes).toContainEqual({ permission: "actions", access: "none" });
    const log = (w.scope.ctx.log as unknown as { text: () => string }).text();
    expect(log).toContain("CI unreadable");
    expect(log).toContain("actions runs: 403 (actions=read)");
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(comments()).toHaveLength(0);
    expect(t.ci()).toHaveLength(0);
  });

  // Issue #57: a token with Commit statuses: Read and no Actions: Read. The statuses are read and
  // the workflow runs are refused: the head is unknown, never without CI, green or red.
  it("workflow runs refused: unknown whatever the statuses say; no ready, no fix, no re-run", async () => {
    w = await world(db);
    w.gh.state.tokens[TOKEN]!.permissions = { actions: "none" };
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    setRuns([failing()]); // there, and unseen
    const t = trigger();
    await t.poll();
    await cleanReview();
    const held = async () => {
      const row = (await pr())!;
      expect(row).toMatchObject({ ciSha: HEAD, ciState: "unknown", readySha: null, ciReranSha: null, ciFiredSha: null });
      expect(row.ciUnread).toEqual([{ source: "workflow runs", denied: true, needs: "actions" }]);
      expect(row.ciNextAt!.getTime() - row.ciCheckedAt!.getTime()).toBe(CI_UNREADABLE_RETRY_MS);
      expect(comments()).toHaveLength(0);
      expect(t.ci()).toHaveLength(0);
      expect(reruns()).toHaveLength(0);
    };
    // Statuses empty: not `none`.
    await held();
    const warned = logEntries().filter((e) => e.level === "warn" && e.msg.startsWith("github: CI unreadable"));
    // The message names no permission; the fields say what GitHub named.
    expect(warned[0]!.msg).toBe("github: CI unreadable, the review loop waits for this head: its workflow runs could not be read; read again later");
    expect(warned[0]!.data).toMatchObject({ unread: [{ source: "workflow runs", denied: true, needs: "actions" }] });
    expect((await githubQueue(w.scope))[0]!.loop!.ci).toBe(CI_UNREADABLE);
    // A green status: not `green`.
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { statuses: [{ state: "success" }] } };
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    await held();
    // A failed status: not `red`, so no CI fix is fired for it.
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { statuses: [{ state: "failure" }] } };
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    await held();
    // A pending status: still unknown, read again slowly.
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { statuses: [{ state: "pending" }] } };
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    await held();
    // The owner grants Actions: Read: the head is read as it is, here red, and the fix is fired.
    w.gh.state.tokens[TOKEN]!.permissions = { actions: "read" };
    w.gh.state.repos[REPO]!.checks = {};
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(await pr()).toMatchObject({ ciState: "red", ciUnread: null, ciFiredSha: HEAD });
    expect(t.ci()).toHaveLength(1);
  });

  // GitHub answers 403 without `x-accepted-github-permissions` for SSO or an IP allow list: nothing
  // proves Actions: Read is what is missing, so no permission is named.
  it("workflow runs refused without a named permission (403, no header): unknown, and the entry names no permission", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    setRuns([{ id: 5, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    w.gh.state.failNext.push({ prefix: `/repos/${REPO}/actions/runs`, status: 403, count: 1 });
    const t = trigger();
    await t.poll();
    await cleanReview();
    expect(await pr()).toMatchObject({ ciState: "unknown", readySha: null, ciUnread: [{ source: "workflow runs", denied: true }] });
    expect((await githubQueue(w.scope))[0]).toMatchObject({ kind: "loop", loop: { waitingOn: "ci", ci: CI_UNREAD }, ci: { state: "unknown", unread: [{ source: "workflow runs", denied: true }] } });
    expect(comments()).toHaveLength(0);
  });

  it("workflow runs that fail another way (404): unknown too, and read again", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    setRuns([{ id: 5, head_sha: HEAD, status: "completed", conclusion: "success" }]);
    w.gh.state.failNext.push({ prefix: `/repos/${REPO}/actions/runs`, status: 404, count: 1 });
    const t = trigger();
    await t.poll();
    await cleanReview();
    expect(await pr()).toMatchObject({ ciState: "unknown", readySha: null, ciUnread: [{ source: "workflow runs", denied: false }] });
    expect((await githubQueue(w.scope))[0]!.loop!.ci).toBe(CI_UNREAD);
    expect(comments()).toHaveLength(0);
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(await pr()).toMatchObject({ ciState: "green", readySha: HEAD, ciUnread: null });
    expect(comments()).toHaveLength(1);
  });

  it("without Actions write a red CI is real at once", async () => {
    w = await world(db);
    w.gh.state.tokens[TOKEN]!.permissions = { actions: "read" };
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    setRuns([failing()]);
    await cleanReview();
    const t = trigger();
    await t.poll();
    expect(t.ci()).toHaveLength(1);
    expect(await pr()).toMatchObject({ ciState: "red", ciReranSha: HEAD, ciFiredSha: HEAD });
  });

  // Seen live: CI failed seconds after the PR opened, before its first review, and "Fix what CI
  // found" could not start for want of a review id.
  it("a red CI on a PR with no review yet waits, and fires with the review's id once there is one", async () => {
    w = await world(db);
    w.gh.state.tokens[TOKEN]!.permissions = { actions: "read" };
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    setRuns([failing()]);
    const t = trigger();
    await t.poll();
    expect(t.ci()).toHaveLength(0);
    const waiting = (await pr())!;
    expect(waiting).toMatchObject({ ciState: "red", ciFiredSha: null });
    expect(waiting.ciNextAt).not.toBeNull();
    const review = await cleanReview();
    later(30_000);
    await t.poll();
    expect(t.ci()).toHaveLength(1);
    expect(t.ci()[0]!.payload).toMatchObject({ event: "ci_failed", reviewId: review.id });
    expect(await pr()).toMatchObject({ ciFiredSha: HEAD, ciNextAt: null });
  });

  it("does not fire while a review or fix of the PR runs, and fires when it is done", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    setRuns([failing({ run_attempt: 2 })]); // already re-run by someone
    const fix = await insertGhRun(w.space, {
        kind: "fix",
        state: "running",
        source: "automation",
        harness: "claude",
        fullName: REPO,
        prNumber: 1,
        prTitle: "PR 1",
        prUrl: `${w.gh.url}/${REPO}/pull/1`,
        headSha: HEAD,
        fromFork: false,
      });
    const t = trigger();
    await t.poll();
    expect(reruns()).toHaveLength(0);
    expect(t.ci()).toHaveLength(0);
    expect(await pr()).toMatchObject({ ciState: "red", ciFiredSha: null });
    const reads = runsRead();
    await updateGhRun(w.space, fix.id, { state: "fixed" });
    const review = await cleanReview();
    later(30_000);
    await t.poll();
    expect(t.ci()).toHaveLength(1);
    // The CI fix's ledger row hangs off the PR's newest review.
    expect(t.ci()[0]!.payload).toMatchObject({ reviewId: review.id });
    expect(runsRead()).toBe(reads); // CI was known: only the firing was left
  });

  // Live: the account's Actions credit ran out. GitHub failed every job within seconds without
  // starting one, and the watch took it for red: a re-run, then "Fix what CI found" on nothing.
  it("CI GitHub never started is not_run: no re-run, no ci_failed, never ready; read again slowly until it runs", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    setRuns([failing({ jobs: [unstarted(701, "test (api)"), unstarted(702, "lint")] })]);
    await cleanReview();
    const t = trigger();
    await t.poll();
    const row = (await pr())!;
    expect(row).toMatchObject({ ciSha: HEAD, ciState: "not_run", ciReranSha: null, ciFiredSha: null, readySha: null });
    expect(row.ciNextAt!.getTime() - row.ciCheckedAt!.getTime()).toBe(CI_UNREADABLE_RETRY_MS);
    expect(reruns()).toHaveLength(0);
    expect(t.ci()).toHaveLength(0);
    expect(comments()).toHaveLength(0);
    const said = () => logEntries().filter((e) => e.msg.startsWith("github: GitHub did not start CI on this head"));
    expect(said().map((e) => e.level)).toEqual(["info"]);
    // Not due before the slow retry; read again after it, still not run: said once per head.
    const reads = runsRead();
    later(CI_UNREADABLE_RETRY_MS - 1_000);
    await t.poll();
    expect(runsRead()).toBe(reads);
    later(1_000);
    await t.poll();
    expect(runsRead()).toBe(reads + 1);
    expect(await pr()).toMatchObject({ ciState: "not_run", ciFiredSha: null });
    expect(said()).toHaveLength(1);
    expect(reruns()).toHaveLength(0);
    // The account is paid up and someone re-runs CI: green, and the clean review is ready.
    setRuns([{ id: 77, head_sha: HEAD, status: "completed", conclusion: "success", run_attempt: 2 }]);
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(await pr()).toMatchObject({ ciState: "green", readySha: HEAD, ciNextAt: null });
    expect(comments()).toHaveLength(1);
    expect(comments()[0]!.body).toContain("CI: green (1 job).");
    expect(t.ci()).toHaveLength(0);
  });

  // The live data: two jobs failed in 2 s with runner 0, "" and no step, six skipped behind them
  // (runner null, no step), the run itself "failure". A token that reads check runs (a classic one)
  // also sees each job as a failed or skipped Actions check run: those stand for the jobs already
  // read and change nothing. A failed check run of another app is red.
  it("the live shape is not_run with skipped jobs and the jobs' own check runs; another app's failed check is red", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    const skipped = (id: number) => ({ id, name: `job ${id}`, status: "completed", conclusion: "skipped", steps: [], runner_id: null, runner_name: null });
    setRuns([failing({ jobs: [unstarted(701, "build"), unstarted(702, "lint"), ...[703, 704, 705, 706, 707, 708].map(skipped)] })]);
    const actions = (name: string, conclusion: string) => ({ name, app: { slug: "github-actions" }, status: "completed", conclusion });
    const own = [actions("build", "failure"), actions("lint", "failure"), ...[703, 704, 705, 706, 707, 708].map((id) => actions(`job ${id}`, "skipped"))];
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { runs: own } };
    await cleanReview();
    const t = trigger();
    await t.poll();
    expect(await pr()).toMatchObject({ ciState: "not_run", ciUnread: null, readySha: null });
    expect(reruns()).toHaveLength(0);
    // Another app's failed check on the same head: red, the re-run of the Actions run follows.
    w.gh.state.repos[REPO]!.checks = { [HEAD]: { runs: [...own, { name: "lint-bot", app: { slug: "lint-bot" }, status: "completed", conclusion: "failure" }] } };
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(await pr()).toMatchObject({ ciState: "pending", ciReranSha: HEAD });
    expect(reruns()).toHaveLength(1);
  });

  it("a job that really failed beside one never started is red, as before", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    setRuns([failing({ jobs: [unstarted(701, "test (api)"), { id: 702, name: "lint", status: "completed", conclusion: "failure", steps: [{ name: "Run lint", status: "completed", conclusion: "failure", number: 1 }], runner_id: 9, runner_name: "GitHub Actions 9" }] })]);
    await cleanReview();
    const t = trigger();
    await t.poll();
    expect(reruns()).toHaveLength(1);
    expect(await pr()).toMatchObject({ ciState: "pending", ciReranSha: HEAD });
  });

  // A first review that never comes (the daily review limit refused it) must not keep a red head
  // waiting for ever.
  it("a red CI whose PR gets no review stops waiting after CI_REVIEW_WAIT_MS, says why once, never fires", async () => {
    w = await world(db);
    w.gh.state.tokens[TOKEN]!.permissions = { actions: "read" };
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    setRuns([failing()]);
    const t = trigger();
    await t.poll();
    expect(await pr()).toMatchObject({ ciState: "red", ciFiredSha: null });
    const redAt = (await pr())!.ciCheckedAt!.getTime();
    // Waits on the backoff, a ledger read each time: GitHub is not asked again.
    const reads = runsRead();
    while (w.clock.now.getTime() - redAt < CI_REVIEW_WAIT_MS - 300_000) {
      later(300_000);
      await t.poll();
    }
    expect((await pr())!.ciNextAt).not.toBeNull();
    later(300_000);
    await t.poll();
    expect(await pr()).toMatchObject({ ciState: "red", ciFiredSha: null, ciNextAt: null });
    expect(t.ci()).toHaveLength(0);
    const gaveUp = () => logEntries().filter((e) => e.msg.startsWith("github: CI failed on this head and no review came"));
    expect(gaveUp().map((e) => e.level)).toEqual(["info"]);
    // Not read again, and not said again, for this head; a review now does not fire it either.
    await cleanReview();
    later(3_600_000);
    await t.poll();
    expect(gaveUp()).toHaveLength(1);
    expect(t.ci()).toHaveLength(0);
    expect(runsRead()).toBe(reads);
  });

  it("onlyLabel: red CI on an unlabelled PR is not read, not re-run and fires no ci_failed; labelled, it is (#235)", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: HEAD });
    setRuns([failing()]);
    await cleanReview();
    const t = trigger({ onlyLabel: "auto-review" });
    for (let i = 0; i < 3; i++) {
      await t.poll();
      later(600_000);
    }
    expect(runsRead()).toBe(0);
    expect(reruns()).toHaveLength(0);
    expect(t.ci()).toHaveLength(0);
    expect(comments()).toHaveLength(0);
    expect(await pr()).toMatchObject({ ciSha: null, ciState: null });
    // Labelled: the CI watch reads it and re-runs the failed jobs, as for any PR.
    w.gh.state.repos[REPO]!.labels[1] = ["auto-review"];
    await t.poll();
    expect(runsRead()).toBe(1);
    expect(reruns()).toHaveLength(1);
  });

  it("leaves forks and polvo's fix branches alone", async () => {
    w = await world(db);
    w.gh.pull(REPO, { number: 5, sha: HEAD, head: { ref: "patch-1", sha: HEAD, repo: { full_name: "stranger/app" } } });
    w.gh.pull(REPO, { number: 9, sha: HEAD, head: { ref: "polvo/fix-1-abcdef123456", sha: HEAD, repo: { full_name: REPO } } });
    setRuns([failing()]);
    const t = trigger();
    await t.poll();
    expect(runsRead()).toBe(0);
    expect(t.ci()).toHaveLength(0);
  });
});

describe.skipIf(!available)("github.pull_request: the base watch (github-loop §4.2)", () => {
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

  const HEAD = sha("a");
  const BASE = sha("b");
  function trigger(events: readonly string[] = GITHUB_PR_EVENTS) {
    const fired: { key: string; payload: { event: string; headSha: string; baseSha?: string; baseState?: string } }[] = [];
    const tctx: TriggerContext<GithubPullRequestTriggerConfig> = {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      config: githubPullRequestTriggerConfig.parse({ repo: REPO, debounceMinutes: 1, events }),
      services: w.fakes.services,
      fire: (e) => {
        fired.push(e as (typeof fired)[number]);
        return Promise.resolve();
      },
    };
    const armed = { fired: new Map<number, string>(), ticks: 0 };
    return { fired, poll: () => pollOnce(w.scope, tctx, armed, { overdueBy: 0 }) };
  }
  /** PR #1 at HEAD, as GitHub says it merges; seen, and past the debounce. */
  async function setup(state: string | null) {
    w = await world(db);
    w.gh.pull(REPO, {
      number: 1,
      sha: HEAD,
      base: { ref: "main", sha: BASE },
      mergeable: state === null ? null : state !== "dirty",
      ...(state ? { mergeable_state: state } : {}),
    });
    const t = trigger();
    await t.poll();
    w.clock.now = new Date(w.clock.now.getTime() + 120_000);
    return t;
  }
  const pull = () => w.gh.state.repos[REPO]!.pulls.find((p) => p.number === 1)!;
  const syncRow = (state: "running" | "escalated") =>
    insertGhRun(w.space, {
        kind: "sync",
        state,
        ...(state === "escalated" ? { reason: "base_conflict" } : {}),
        source: "automation",
        harness: "claude",
        fullName: REPO,
        prNumber: 1,
        prTitle: "PR 1",
        prUrl: `${w.gh.url}/${REPO}/pull/1`,
        headSha: HEAD,
        fromFork: false,
      });

  it("a head in conflict with its base fires base_sync instead of the review, then the review once the sync ended", async () => {
    const t = await setup("dirty");
    await t.poll();
    expect(t.fired).toEqual([expect.objectContaining({ key: `${REPO}#1@${HEAD}:base:${BASE}`, overlap: "allow" })]);
    expect(t.fired[0]!.payload).toMatchObject({ event: "base_sync", headSha: HEAD, baseSha: BASE, baseState: "dirty" });
    const running = await syncRow("running");
    await t.poll();
    expect(t.fired).toHaveLength(1); // the sync runs: wait
    await updateGhRun(w.space, running.id, { state: "escalated", reason: "base_conflict" });
    await t.poll();
    expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${HEAD}:base:${BASE}`, `${REPO}#1@${HEAD}`]);
    expect(t.fired[1]!.payload.event).not.toBe("base_sync");
  });

  // #414: a merge PR into a held head leaves the head as it is: nothing to wait for. A sync that
  // updated the head still waits for it to move.
  it("a sync that opened a merge PR into the head gives way to the review at once; one that updated the head waits", async () => {
    for (const [i, delivered] of (["stacked", "landed"] as const).entries()) {
      if (i) await w.close();
      const t = await setup("behind");
      await t.poll();
      const row = await syncRow("running");
      await updateGhRun(w.space, row.id, { state: "fixed", delivered, finishedAt: w.clock.now });
      await t.poll();
      expect({ delivered, keys: t.fired.map((f) => f.key) }).toEqual({
        delivered,
        keys: delivered === "stacked" ? [`${REPO}#1@${HEAD}:base:${BASE}`, `${REPO}#1@${HEAD}`] : [`${REPO}#1@${HEAD}:base:${BASE}`],
      });
    }
  });

  it("a fix still running on the head holds its base_sync back until it ends (github-loop review #4)", async () => {
    const t = await setup("dirty");
    const fix = await insertGhRun(w.space, {
      kind: "fix",
      state: "running",
      source: "automation",
      harness: "claude",
      fullName: REPO,
      prNumber: 1,
      prTitle: "PR 1",
      prUrl: `${w.gh.url}/${REPO}/pull/1`,
      headSha: HEAD,
      fromFork: false,
    });
    await t.poll();
    expect(t.fired).toHaveLength(0);
    await updateGhRun(w.space, fix.id, { state: "escalated", reason: "attempts_used" });
    await t.poll();
    expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${HEAD}:base:${BASE}`]);
  });

  it("a base_sync that never wrote its ledger row gives way to the review after SYNC_SETTLE_MS", async () => {
    const t = await setup("dirty");
    await t.poll();
    expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${HEAD}:base:${BASE}`]);
    // The automation's run failed before the sync node wrote anything: no row, the key is spent.
    w.clock.now = new Date(w.clock.now.getTime() + SYNC_SETTLE_MS - 1);
    await t.poll();
    expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${HEAD}:base:${BASE}`, `${REPO}#1@${HEAD}:base:${BASE}`]);
    w.clock.now = new Date(w.clock.now.getTime() + 1);
    await t.poll();
    expect(t.fired.at(-1)!.key).toBe(`${REPO}#1@${HEAD}`);
    expect(t.fired.at(-1)!.payload.event).not.toBe("base_sync");
  });

  it("behind fires base_sync; clean, or an automation without base_sync, reviews", async () => {
    let t = await setup("behind");
    await t.poll();
    expect(t.fired[0]!.payload).toMatchObject({ event: "base_sync", baseState: "behind" });
    await w.close();

    t = await setup("clean");
    await t.poll();
    expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${HEAD}`]);
    await w.close();

    await setup("dirty");
    const plain = trigger(["opened", "new_commit", "ready_for_review"]);
    await plain.poll();
    expect(plain.fired.map((f) => f.key)).toEqual([`${REPO}#1@${HEAD}`]);
  });

  it("waits while GitHub computes whether the head merges, then reviews", async () => {
    const t = await setup(null);
    await t.poll();
    await t.poll();
    expect(t.fired).toHaveLength(0);
    await t.poll();
    expect(t.fired.map((f) => f.key)).toEqual([`${REPO}#1@${HEAD}`]);
    expect(pull().mergeable).toBeNull();
  });
});
