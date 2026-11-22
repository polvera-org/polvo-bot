// `GitHubWork` (agent's computer design 8.4) over the fake GitHub: a branch's head, its pull
// requests (this repository's only, merged told from closed), and the checks on a commit as one
// state, `unknown` when the token may not read them.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { GitHubOff } from "../src/control.js";
import { checksStateOf, createWork } from "../src/work.js";
import { BOT, databaseAvailable, openTestDb, REPO, sha, SKIP_MESSAGE, world, type TestDb, type World } from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

describe("checks state", () => {
  const done = (conclusion: string, html_url = "https://ci/x") => ({ status: "completed", conclusion, html_url });

  it("is failing when any run or status failed, with that check's page", () => {
    expect(checksStateOf([done("success"), done("failure", "https://ci/red")], [])).toEqual({
      state: "failing",
      url: "https://ci/red",
    });
    expect(checksStateOf([], [{ state: "error", target_url: "https://ci/s" }])).toEqual({
      state: "failing",
      url: "https://ci/s",
    });
    // A failure seen is said even when the other list could not be read.
    expect(checksStateOf(null, [{ state: "failure" }]).state).toBe("failing");
  });

  it("is unknown when a list could not be read and nothing failed", () => {
    expect(checksStateOf(null, []).state).toBe("unknown");
    expect(checksStateOf([done("success")], null).state).toBe("unknown");
  });

  it("is running while anything is going, passing when all are done, none when there is nothing", () => {
    expect(checksStateOf([{ status: "in_progress" }, done("success")], []).state).toBe("running");
    expect(checksStateOf([done("success")], [{ state: "pending" }]).state).toBe("running");
    expect(checksStateOf([done("success"), done("skipped"), done("neutral")], [{ state: "success" }]).state).toBe(
      "passing",
    );
    expect(checksStateOf([], [])).toEqual({ state: "none", url: null });
  });
});

describe.skipIf(!available)("GitHubWork", () => {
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
  const setup = async () => {
    w = await world(db);
    return createWork(new Map([[w.space.id, w.scope]]));
  };
  const pull = (o: { number: number; ref: string; head: string; from?: string; state?: "open" | "closed"; merged?: boolean }) => ({
    number: o.number,
    title: `PR ${o.number}`,
    draft: o.number === 2,
    state: o.state ?? "open",
    ...(o.merged ? { merged: true } : {}),
    user: { login: BOT.login, id: BOT.id },
    head: { ref: o.ref, sha: o.head, repo: { full_name: o.from ?? REPO } },
    base: { ref: "main" },
  });

  it("throws when the plugin is off in the space", async () => {
    await setup();
    await expect(createWork(new Map()).botId(w.space)).rejects.toBeInstanceOf(GitHubOff);
  });

  it("reads a branch's head, and null for a branch GitHub does not have", async () => {
    const work = await setup();
    w.gh.state.repos[REPO]!.branches = { "polvo/login": { sha: sha("a"), message: "m" } };
    expect(await work.branchHead(w.space, REPO, "polvo/login")).toBe(sha("a"));
    expect(await work.branchHead(w.space, REPO, "polvo/other")).toBeNull();
  });

  it("lists the branch's pull requests of this repository, merged told from closed", async () => {
    const work = await setup();
    const repo = w.gh.state.repos[REPO]!;
    repo.pulls.push(
      pull({ number: 1, ref: "polvo/login", head: sha("a"), state: "closed", merged: true }),
      pull({ number: 2, ref: "polvo/login", head: sha("b") }),
      pull({ number: 3, ref: "polvo/other", head: sha("c") }),
    );
    const prs = await work.pullsByHead(w.space, REPO, "polvo/login");
    expect(prs.map((p) => [p.number, p.state, p.draft])).toEqual([
      [1, "merged", false],
      [2, "open", true],
    ]);
    expect(prs[1]).toMatchObject({ headSha: sha("b"), authorId: BOT.id, base: "main", title: "PR 2" });
    expect(await work.botId(w.space)).toBe(BOT.id);
  });

  it("reads the checks on a commit, and unknown when the token may not", async () => {
    const work = await setup();
    const repo = w.gh.state.repos[REPO]!;
    repo.checks = {
      [sha("a")]: { runs: [{ status: "completed", conclusion: "success" }], statuses: [{ state: "success" }] },
      [sha("b")]: { runs: [{ status: "queued" }] },
      [sha("c")]: { denied: ["runs"], statuses: [{ state: "success" }] },
    };
    expect((await work.checks(w.space, REPO, sha("a"))).state).toBe("passing");
    expect((await work.checks(w.space, REPO, sha("b"))).state).toBe("running");
    expect((await work.checks(w.space, REPO, sha("c"))).state).toBe("unknown");
    expect((await work.checks(w.space, REPO, sha("d"))).state).toBe("none");
    // Reads only.
    expect(w.gh.state.writes).toEqual([]);
  });
});
