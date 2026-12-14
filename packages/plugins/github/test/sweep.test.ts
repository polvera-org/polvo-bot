// The one-off sweep of old cards (#542): on a repository's first poll after the upgrade the list is
// read in full, so a row an earlier fault left open (a merged or closed pull request, or one stored
// under another letter case of its repository) closes though the stored ETag still matches; later
// polls send the ETag again. Through `pollOnce` and the fake GitHub.
import { getGhPr, getGhRepo, listOpenGhPrsAll, seeGhPr, type GhPr } from "@polvo/db/github";
import type { TriggerContext } from "@polvo/kernel";
import { GITHUB_PR_EVENTS, githubPullRequestTriggerConfig, type GithubPullRequestTriggerConfig } from "@polvo/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { sweepDue, sweepKey } from "../src/sweep.js";
import { pollOnce } from "../src/trigger.js";
import { databaseAvailable, openTestDb, REPO, sha, SKIP_MESSAGE, world, type TestDb, type World } from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const AUTOMATION = "44444444-4444-4444-8444-444444444444";

describe.skipIf(!available)("the one-off sweep of old pull request rows (#542)", () => {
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
    const tctx: TriggerContext<GithubPullRequestTriggerConfig> = {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      config: githubPullRequestTriggerConfig.parse({ repo: REPO, debounceMinutes: 3, events: [...GITHUB_PR_EVENTS], answerers: [] }),
      services: w.fakes.services,
      fire: () => Promise.resolve(),
    };
    const armed = { fired: new Map<number, string>(), ticks: 0 };
    return { poll: () => pollOnce(w.scope, tctx, armed, { overdueBy: 0 }) };
  }
  const later = (ms: number) => {
    w.clock.now = new Date(w.clock.now.getTime() + ms);
  };
  const lists = () => w.gh.state.requests.filter((r) => r.path === `/repos/${REPO}/pulls`);
  const open = async () => (await listOpenGhPrsAll(w.space)).map((p) => `${p.fullName}#${p.number}`).sort();
  /** A row as an earlier version left it: open, last touched an hour ago. */
  const stale = (number: number, fullName = REPO): Promise<GhPr> =>
    seeGhPr(
      w.space,
      { fullName, number, headSha: sha("a"), headRef: `b${number}`, baseRef: "main", fromFork: false, draft: false, title: `PR ${number}`, url: `${w.gh.url}/${REPO}/pull/${number}`, authorLogin: "dev", labels: [] },
      new Date(w.clock.now.getTime() - 3_600_000),
    );

  /**
   * Two PRs open on GitHub (1, 4), one merged (2), one closed (3), one merged and stored under
   * another letter case of the repository (5); the repository's ETag is current; the marker is not
   * set, as before the upgrade.
   */
  async function upgraded() {
    w = await world(db);
    const t = trigger();
    w.gh.pull(REPO, { number: 1, sha: sha("a") });
    w.gh.pull(REPO, { number: 4, sha: sha("a") });
    await t.poll(); // stores the list's ETag
    await w.scope.ctx.data.set(sweepKey(REPO), undefined);
    w.gh.pull(REPO, { number: 2, sha: sha("a"), state: "closed", merged: true });
    w.gh.pull(REPO, { number: 3, sha: sha("a"), state: "closed", merged: false });
    w.gh.pull(REPO, { number: 5, sha: sha("a"), state: "closed", merged: true });
    for (const n of [2, 3]) await stale(n);
    await stale(5, REPO.toUpperCase());
    return t;
  }

  it("closes an old merged row, an old closed row and a row under another letter case; leaves an open pull request alone", async () => {
    const t = await upgraded();
    expect(await open()).toEqual([`${REPO.toUpperCase()}#5`, `${REPO}#1`, `${REPO}#2`, `${REPO}#3`, `${REPO}#4`].sort());
    later(60_000);
    await t.poll();
    expect(await open()).toEqual([`${REPO}#1`, `${REPO}#4`]);
    expect((await getGhPr(w.space, REPO, 1))?.closedAt).toBeNull();
    expect(sweepDue(w.scope, REPO)).toBe(false);
  });

  it("reads the list without the ETag once, then sends it again", async () => {
    const t = await upgraded();
    const before = lists().length;
    later(60_000);
    await t.poll();
    expect(lists().length).toBe(before + 1);
    expect(lists().at(-1)!.ifNoneMatch ?? null).toBeNull(); // the sweep: no ETag, though one is stored
    expect((await getGhRepo(w.space, REPO))?.etag).toMatch(/^W\//);
    expect((await getGhRepo(w.space, REPO))?.lastPollOutcome).toBe("ok");
    later(60_000);
    await t.poll();
    expect(lists().at(-1)!.ifNoneMatch).toMatch(/^W\//);
    expect((await getGhRepo(w.space, REPO))?.lastPollOutcome).toBe("not_modified");
    // A row left open now stays: the sweep is one-off.
    await stale(2);
    later(60_000);
    await t.poll();
    expect(await open()).toEqual([`${REPO}#1`, `${REPO}#2`, `${REPO}#4`]);
  });

  it("an error on the list leaves the marker unset, so the next poll sweeps", async () => {
    const t = await upgraded();
    w.gh.state.failNext.push({ prefix: `/repos/${REPO}/pulls`, status: 500, count: 1 });
    later(60_000);
    await expect(t.poll()).rejects.toThrow();
    expect(sweepDue(w.scope, REPO)).toBe(true);
    expect(await open()).toContain(`${REPO}#2`);
    later(60_000);
    await t.poll();
    expect(sweepDue(w.scope, REPO)).toBe(false);
    expect(await open()).toEqual([`${REPO}#1`, `${REPO}#4`]);
  });
});

describe("the sweep's marker", () => {
  it("is per repository, ignores its letter case, and is a key the kernel accepts", () => {
    expect(sweepKey("ACME/App")).toBe(sweepKey("acme/app"));
    expect(sweepKey("acme/app")).not.toBe(sweepKey("acme/other"));
    expect(sweepKey(`${"o".repeat(39)}/${"n".repeat(100)}`)).toMatch(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/);
  });
});
