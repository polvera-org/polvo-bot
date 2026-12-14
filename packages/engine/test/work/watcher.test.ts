// The work watcher (agent-computer design 8.4, 10): a chat folder's row is what GitHub answers,
// not what the checkout says. The pull request counts only when the bot opened it and its head is
// in the chat's adopted history; checks are read on the open pull request's head. A rate limit
// backs the space off; a space without the GitHub plugin reads nothing. The rounds re-read pushed
// rows and sweep `run_egress` older than 30 days. GitHub and git are stand-ins here.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addRunEgress,
  createAgent,
  createRun,
  createSession,
  createWorkspace,
  getSession,
  getSessionWork,
  listRunEgress,
  updateSession,
  upsertSessionWork,
} from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";

import { createWorkWatcher } from "../../src/index.js";
import type { SpaceRuntime, WorkGithub, WorkPull, WorkWatcherDeps } from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const sha = (c: string) => c.repeat(40);
const BOT = 4242;
const REPO = "acme/app";
const BASE = "v1.0";

describe.skipIf(!reachable)("work watcher", () => {
  let db: TestDb;
  let space: SpaceRef;
  let agentId: string;
  let folderId: string;

  /** GitHub's side. */
  const heads = new Map<string, string>();
  let pulls: WorkPull[] = [];
  let checks: Record<string, { state: "passing" | "failing" | "running" | "none" | "unknown"; url: string | null }> = {};
  let calls: string[] = [];
  let limitedOnce = false;
  /** Branches whose read always fails (not a rate limit). */
  const broken = new Set<string>();
  const github: WorkGithub = {
    botId: () => Promise.resolve(BOT),
    branchHead: (_s, fullName, branch) => {
      calls.push(`head ${fullName} ${branch}`);
      if (broken.has(branch)) return Promise.reject(new Error("GitHub is down for this branch"));
      if (limitedOnce) {
        limitedOnce = false;
        return Promise.reject(Object.assign(new Error("limited"), { kind: "rate_limited", resetAt: null }));
      }
      return Promise.resolve(heads.get(branch) ?? null);
    },
    pullsByHead: (_s, _f, branch) => Promise.resolve(pulls.filter((p) => p.url.includes(`#${branch}`))),
    checks: (_s, _f, s) => {
      calls.push(`checks ${s}`);
      return Promise.resolve(checks[s] ?? { state: "none", url: null });
    },
  };
  /** git's side: the adopted history, and commits not on GitHub. */
  let history = new Set<string>();
  let ahead = 0;
  /** Each checkout's upstream, by its path (only read for a chat with a checkout). */
  const upstreams = new Map<string, string>();
  /** Tips at their base branch's head: git counts nothing once it is told the base (#222). */
  const atBase = new Set<string>();
  const workspaces = {
    upstreamOf: (r: { checkoutPath: string }) => Promise.resolve(upstreams.get(r.checkoutPath) ?? null),
    remoteBranchOf: () => Promise.resolve(null),
    aheadOf: (o: { tip: string; baseBranch?: string | null }) =>
      Promise.resolve(o.baseBranch === BASE && atBase.has(o.tip) ? 0 : ahead),
    inHistory: (o: { sha: string }) => Promise.resolve(history.has(o.sha)),
  };
  const rt = (): SpaceRuntime => ({
    space,
    hex: space.id.replaceAll("-", ""),
    runAs: null,
    gid: null,
    owner: { userId: "u", name: "o", email: "o@x" },
  });
  const make = (
    o: {
      github?: WorkGithub | null;
      now?: () => number;
      onPull?: WorkWatcherDeps["onPull"];
      batch?: number;
    } = {},
  ) =>
    createWorkWatcher({
      github: () => (o.github === undefined ? github : o.github),
      workspaces,
      spaces: { all: () => [rt()], get: () => rt(), paths: () => ({ mirror: (id: string) => `/m/${id}` }) },
      redactor: { redactError: (e: unknown) => String(e) },
      log: createMemoryLogger(),
      ...(o.now ? { now: o.now } : {}),
      ...(o.onPull ? { onPull: o.onPull } : {}),
      ...(o.batch ? { batch: o.batch } : {}),
    });
  const pull = (o: Partial<WorkPull> & { number: number; branch: string }): WorkPull => ({
    url: `https://github.com/${REPO}/pull/${o.number}#${o.branch}`,
    state: "open",
    draft: false,
    title: `PR ${o.number}`,
    base: "main",
    headSha: sha("b"),
    authorId: BOT,
    ...o,
  });
  /** A chat on the folder, on `agent/<slug>`, at `tip`. */
  const chat = async (slug: string, tip: string) =>
    (async () => {
      const s = await createSession(space, { agentId, workspaceId: folderId });
      await updateSession(space, s.id, {
        branch: `agent/${slug}`,
        baseSha: sha("0"),
        tipSha: tip,
        slug,
      });
      return s.id;
    })();
  const row = (sessionId: string) => getSessionWork(space, sessionId, folderId);

  beforeAll(async () => {
    db = await openTestDb();
    space = await db.space();
    [agentId, folderId] = [
      (await createAgent(space, { name: "Ada", slug: "ada" })).id,
      (
        await createWorkspace(space, {
          name: "app",
          sourceKind: "path",
          sourcePath: "/x",
          remoteUrl: `https://github.com/${REPO}.git`,
        })
      ).id,
    ] as const;
  });
  afterAll(async () => {
    await db?.cleanup();
  });

  it("records the branch, the bot's pull request with its head in the chat's history, and its checks", async () => {
    calls = [];
    const id = await chat("login", sha("b"));
    heads.set("polvo/login", sha("b"));
    history = new Set([sha("b"), sha("a")]);
    ahead = 1;
    pulls = [
      // Someone else's pull request from the same branch, and one whose head the chat never had.
      pull({ number: 7, branch: "polvo/login", authorId: 99 }),
      pull({ number: 8, branch: "polvo/login", headSha: sha("f") }),
      pull({ number: 9, branch: "polvo/login", draft: true }),
    ];
    checks = { [sha("b")]: { state: "failing", url: "https://ci/red" } };
    const report = await make().observe(space, id);
    expect(report).toMatchObject({ read: 1, failed: 0 });
    expect(await row(id)).toMatchObject({
      remoteBranch: "polvo/login",
      remoteSha: sha("b"),
      tipSha: sha("b"),
      unpushed: 1,
      prNumber: 9,
      prState: "open",
      prDraft: true,
      checksState: "failing",
      checksUrl: "https://ci/red",
    });
    expect(calls).toContain(`head ${REPO} polvo/login`);
    // `isSessionPr` keeps holding: the chat's own pr_url is written too.
    expect((await getSession(space, id))?.prUrl).toBe(pulls[2]!.url);
  });

  it("writes nothing for a chat with nothing pushed and nothing to push", async () => {
    const id = await chat("idle", sha("0"));
    ahead = 0;
    expect(await make().observe(space, id)).toMatchObject({ read: 0, skipped: 1 });
    expect(await row(id)).toBeNull();
  });

  it("counts commits not pushed yet when GitHub has no branch, with no pull request and no checks", async () => {
    const id = await chat("local", sha("c"));
    ahead = 2;
    await make().observe(space, id);
    expect(await row(id)).toMatchObject({ remoteBranch: null, unpushed: 2, prNumber: null, checksState: "none" });
  });

  it("counts nothing to push on a branch equal to its base, whatever stale upstream it tracks (#222)", async () => {
    // The checkout still tracks an earlier pull request's head, merged since; the chat's branch was
    // synced to the base, which has many commits that old head never had.
    const id = await chat("synced", sha("5"));
    await updateSession(space, id, { baseBranch: BASE, checkoutPath: "/c/synced" });
    upstreams.set("/c/synced", "polvo/old-pr");
    heads.set("polvo/old-pr", sha("4"));
    atBase.add(sha("5"));
    try {
      ahead = 132;
      await make().observe(space, id);
      expect(await row(id)).toMatchObject({ remoteBranch: "polvo/old-pr", unpushed: 0 });

      // A real commit on top of the base still counts.
      await updateSession(space, id, { tipSha: sha("6") });
      ahead = 1;
      await make().observe(space, id);
      expect(await row(id)).toMatchObject({ remoteBranch: "polvo/old-pr", tipSha: sha("6"), unpushed: 1 });
    } finally {
      upstreams.delete("/c/synced");
      heads.delete("polvo/old-pr");
      atBase.delete(sha("5"));
    }
  });

  it("heals in its rounds a stale count on a row whose pull request merged, with no run of the chat (#222)", async () => {
    // The row was written before #222: its earlier pull request merged, and its count was taken
    // against that pull request's head, so it says 132 commits not pushed on a branch at its base.
    const id = await chat("merged-old", sha("7"));
    await updateSession(space, id, { baseBranch: BASE, checkoutPath: "/c/merged-old" });
    const before = { history, ahead, pulls };
    upstreams.set("/c/merged-old", "polvo/merged-old");
    heads.set("polvo/merged-old", sha("8"));
    atBase.add(sha("7"));
    history = new Set([sha("8")]);
    ahead = 132;
    pulls = [pull({ number: 31, branch: "polvo/merged-old", state: "merged", headSha: sha("8") })];
    try {
      await upsertSessionWork(space, id, folderId, {
        remoteBranch: "polvo/merged-old",
        remoteSha: sha("8"),
        tipSha: sha("7"),
        unpushed: 132,
        prNumber: 31,
        prState: "merged",
        seenAt: new Date(Date.now() - 120_000),
      });
      const w = make();
      await w.tick(space, { all: true });
      expect(await row(id)).toMatchObject({ prNumber: 31, prState: "merged", unpushed: 0 });

      // Healed, it leaves the rounds: an ended pull request with nothing to push is not read again.
      calls = [];
      await w.tick(space, { all: true });
      expect(calls).not.toContain(`head ${REPO} polvo/merged-old`);
    } finally {
      upstreams.delete("/c/merged-old");
      heads.delete("polvo/merged-old");
      atBase.delete(sha("7"));
      ({ history, ahead, pulls } = before);
    }
  });

  it("reads nothing without the GitHub plugin, and backs off after a rate limit", async () => {
    const id = await chat("limited", sha("d"));
    expect(await make({ github: null }).observe(space, id)).toMatchObject({ read: 0, skipped: 1 });
    let t = 1_000_000;
    const w = make({ now: () => t });
    limitedOnce = true;
    const first = await w.observe(space, id);
    expect(first.limitedUntil).toBe(t + 60_000);
    calls = [];
    expect(await w.observe(space, id)).toMatchObject({ read: 0, skipped: 1 });
    expect(calls).toEqual([]);
    t += 61_000;
    heads.set("polvo/limited", sha("d"));
    expect((await w.observe(space, id)).read).toBe(1);
  });

  it("re-reads pushed rows in its rounds and sweeps network rows older than 30 days", async () => {
    const id = await chat("round", sha("e"));
    heads.set("polvo/round", sha("e"));
    await upsertSessionWork(space, id, folderId, { remoteBranch: "polvo/round" });
    const s = await createSession(space, { agentId });
    const r = await createRun(space, { sessionId: s.id, agentId, harness: "fake" });
    if (!r.ok) throw new Error("no run");
    const runId = r.run.id;
    const at = Date.now();
    const old = new Date(at - 31 * 24 * 60 * 60_000);
    await addRunEgress(space, [
      {
        runId,
        host: "old.example",
        port: 443,
        allowed: true,
        reason: null,
        connects: 1,
        firstAt: old,
        lastAt: old,
      },
      {
        runId,
        host: "new.example",
        port: 443,
        allowed: true,
        reason: null,
        connects: 1,
        firstAt: new Date(at),
        lastAt: new Date(at),
      },
    ]);
    const report = await make().tick(space, { all: true });
    expect(report.swept).toBe(1);
    expect((await listRunEgress(space, runId)).map((e) => e.host)).toEqual(["new.example"]);
    expect((await row(id))?.remoteSha).toBe(sha("e"));
    expect((await row(id))?.seenAt).not.toBeNull();
  });

  it("is not held up by the row of a folder a chat no longer has: it reads the chats' folders (#344)", async () => {
    // A row left on a chat that no longer has the folder (the next segment took it, or it was
    // removed): never read first, it would fill a batch of one every round.
    const gone = (await createSession(space, { agentId })).id;
    await upsertSessionWork(space, gone, folderId, {
      remoteBranch: "polvo/gone",
      prNumber: 1,
      prState: "open",
      prUrl: `https://github.com/${REPO}/pull/1`,
    });
    const id = await chat("kept", sha("e"));
    heads.set("polvo/kept", sha("e"));
    await upsertSessionWork(space, id, folderId, {
      remoteBranch: "polvo/kept",
      seenAt: new Date(Date.now() - 120_000),
    });
    const w = make({ batch: 1 });
    for (let i = 0; i < 3; i++) await w.tick(space, { all: true });
    expect((await row(id))?.remoteSha).toBe(sha("e"));
    expect(await getSessionWork(space, gone, folderId)).toMatchObject({ seenAt: null, prState: "open" });
  });

  it("is not held up by rows it can never read: a try sends a row to the back, its last read stays (#344)", async () => {
    // Two rows never read, which came first every round while rounds went by the last read: one
    // whose read keeps failing, one whose folder's remote is not on GitHub.
    const bad = await chat("broken", sha("e"));
    broken.add("polvo/broken");
    await upsertSessionWork(space, bad, folderId, { remoteBranch: "polvo/broken" });
    const local = await createWorkspace(space, { name: "local", sourceKind: "path", sourcePath: "/l" });
    const offGithub = (await createSession(space, { agentId, workspaceId: local.id })).id;
    await updateSession(space, offGithub, { branch: "agent/off", baseSha: sha("0"), tipSha: sha("e"), slug: "off" });
    await upsertSessionWork(space, offGithub, local.id, { remoteBranch: "polvo/off" });
    // A real chat, last read two minutes ago.
    const id = await chat("starved", sha("e"));
    heads.set("polvo/starved", sha("e"));
    await upsertSessionWork(space, id, folderId, {
      remoteBranch: "polvo/starved",
      seenAt: new Date(Date.now() - 120_000),
    });
    const w = make({ batch: 1 });
    try {
      for (let i = 0; i < 6; i++) await w.tick(space, { all: true });
    } finally {
      broken.delete("polvo/broken");
    }
    expect((await row(id))?.remoteSha).toBe(sha("e"));
    // Tried, never read: `seenAt` still says so, which the Waiting on you count relies on.
    for (const r of [await row(bad), await getSessionWork(space, offGithub, local.id)]) {
      expect(r?.triedAt).not.toBeNull();
      expect(r?.seenAt).toBeNull();
    }
  });

  it("tells `onPull` when a read first records a pull request and when its state changes, and survives its errors", async () => {
    const id = await chat("told", sha("b"));
    heads.set("polvo/told", sha("b"));
    history = new Set([sha("b")]);
    ahead = 0;
    pulls = [];
    const told: { sessionId: string; was: unknown }[] = [];
    let fail = false;
    const w = make({
      onPull: (_space, sessionId, change) => {
        told.push({ sessionId, was: change.was });
        return fail ? Promise.reject(new Error("orchestration is down")) : Promise.resolve();
      },
    });
    // No pull request yet: nothing to tell.
    await w.observe(space, id);
    expect(told).toEqual([]);
    // First seen.
    pulls = [pull({ number: 21, branch: "polvo/told" })];
    await w.observe(space, id);
    expect(told).toEqual([{ sessionId: id, was: null }]);
    // Read again, same number and state (a new title is not news).
    pulls = [pull({ number: 21, branch: "polvo/told", title: "renamed" })];
    await w.observe(space, id);
    expect(told).toHaveLength(1);
    // Merged: told, and a throwing callback does not fail the read.
    fail = true;
    pulls = [pull({ number: 21, branch: "polvo/told", state: "merged" })];
    const report = await w.observe(space, id);
    expect(report).toMatchObject({ read: 1, failed: 0 });
    expect(told).toEqual([
      { sessionId: id, was: null },
      { sessionId: id, was: "open" },
    ]);
    expect(await row(id)).toMatchObject({ prNumber: 21, prState: "merged" });
  });

  it("settles a tracked pull request as merged when GitHub deleted its head branch on merge (#427)", async () => {
    const id = await chat("deleted", sha("9"));
    const before = { history, ahead, pulls };
    history = new Set([sha("9")]);
    ahead = 0;
    pulls = [pull({ number: 41, branch: "polvo/deleted", headSha: sha("9") })];
    const told: unknown[] = [];
    const w = make({
      onPull: (_space, _sessionId, change) => {
        told.push(change.was);
        return Promise.resolve();
      },
    });
    try {
      // Open, its branch on GitHub.
      heads.set("polvo/deleted", sha("9"));
      await w.observe(space, id);
      expect(await row(id)).toMatchObject({ prNumber: 41, prState: "open", remoteSha: sha("9") });
      expect(told).toEqual([null]);

      // Merged, and the branch deleted with it (auto-delete, or the merge queue).
      heads.delete("polvo/deleted");
      pulls = [pull({ number: 41, branch: "polvo/deleted", headSha: sha("9"), state: "merged" })];
      calls = [];
      expect(await w.observe(space, id)).toMatchObject({ read: 1, failed: 0 });
      expect(await row(id)).toMatchObject({
        remoteBranch: null,
        remoteSha: null,
        prNumber: 41,
        prState: "merged",
        checksState: "none",
      });
      expect(told).toEqual([null, "open"]);
      // No branch head to read checks on: none asked for.
      expect(calls.filter((c) => c.startsWith("checks"))).toEqual([]);
    } finally {
      heads.delete("polvo/deleted");
      ({ history, ahead, pulls } = before);
    }
  });

  it("does not look for a pull request on a branch never pushed, with no pull request tracked (#427)", async () => {
    const id = await chat("never-pushed", sha("a"));
    const before = { history, ahead, pulls };
    ahead = 1;
    pulls = [pull({ number: 42, branch: "polvo/never-pushed", headSha: sha("a") })];
    history = new Set([sha("a")]);
    try {
      await make().observe(space, id);
      expect(await row(id)).toMatchObject({ remoteSha: null, unpushed: 1, prNumber: null, prState: null });
    } finally {
      ({ history, ahead, pulls } = before);
    }
  });
});
