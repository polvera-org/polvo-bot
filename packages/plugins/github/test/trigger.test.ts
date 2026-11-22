// `github.pull_request` (contract §2.1) against the fake GitHub and a real tenant schema: ETags,
// debounce, one firing per head, loop and fork rules, pauses, catch-up and the rate limit.
import { getGhRepo, upsertGhRepo } from "@polvo/db/github";
import type { TriggerContext } from "@polvo/kernel";
import { githubPullRequestTriggerConfig, type GithubPullRequestTriggerConfig } from "@polvo/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { pollOnce } from "../src/trigger.js";
import {
  BOT,
  databaseAvailable,
  markedMessage,
  openTestDb,
  REPO,
  sha,
  SKIP_MESSAGE,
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
  const repoRow = () => w.scope.deps.store.run(w.space, (db2) => getGhRepo(db2, REPO));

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

  it("skips a head only for the bot's id AND this install's mark, or the fix branch (R-05)", async () => {
    w = await world(db);
    const ledgerId = "11111111-1111-4111-8111-111111111111";
    const marked = (parent: string) => markedMessage(w.space, { ledgerId, parentSha: parent });
    // A bare `Polvo-Run:` line from anyone: reviewed.
    w.gh.pull(REPO, { number: 2, sha: sha("2") }, { message: "Fix typo\n\nPolvo-Run: 1234" });
    // The token's own account wrote it, with no mark (an owner's token on the owner's commit): reviewed.
    w.gh.pull(REPO, { number: 3, sha: sha("3") }, { authorId: BOT.id, committerId: BOT.id });
    // The fix branch: polvo's own by name, under the old prefix (#4) and the new one (#9).
    w.gh.pull(REPO, { number: 4, sha: sha("4"), head: { ref: "agent/fix-1-abcdef123456", sha: sha("4"), repo: { full_name: REPO } } });
    w.gh.pull(REPO, { number: 9, sha: sha("9"), head: { ref: "polvo/fix-1-abcdef123456", sha: sha("9"), repo: { full_name: REPO } } });
    // A fork: reviewed.
    w.gh.pull(REPO, { number: 5, sha: sha("5"), head: { ref: "patch-1", sha: sha("5"), repo: { full_name: "stranger/app" } } });
    // The bot's account AND a valid mark on its parent: polvo's own.
    w.gh.pull(REPO, { number: 6, sha: sha("6") }, { message: marked(sha("e")), authorId: BOT.id, parents: [sha("e")] });
    // A valid mark copied by someone else: reviewed.
    w.gh.pull(REPO, { number: 7, sha: sha("7") }, { message: marked(sha("e")), authorId: 7, committerId: 7, parents: [sha("e")] });
    // The bot's account with a mark copied onto another parent: reviewed.
    w.gh.pull(REPO, { number: 8, sha: sha("8") }, { message: marked(sha("e")), authorId: BOT.id, parents: [sha("f")] });
    const t = trigger();
    await t.poll();
    later(61_000);
    await t.poll();
    expect(new Set(t.fired.map((f) => f.key))).toEqual(new Set([2, 3, 5, 7, 8].map((n) => `${REPO}#${n}@${sha(String(n))}`)));
    expect(t.fired.find((f) => f.key.includes("#5@"))!.payload).toMatchObject({ fromFork: true });
    // The own-head check is remembered per head: the commit is read once.
    later(61_000);
    await t.poll();
    const commitReads = w.gh.state.requests.filter((r) => r.path.includes("/commits/"));
    expect(commitReads).toHaveLength(6); // every PR but #4 and #9, known by their branch names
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
    await w.scope.deps.store.run(w.space, (d) => upsertGhRepo(d, REPO, { paused: true }));
    await t.poll();
    expect(await repoRow()).toMatchObject({ lastPollOutcome: "error", lastPollMessage: "Paused for this repository." });
    await w.scope.deps.store.run(w.space, (d) => upsertGhRepo(d, REPO, { paused: false }));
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
