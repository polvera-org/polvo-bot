// The busy-branch guard (#456): while someone else works on a pull request's branch, the loop
// writes nothing to it, no fix run and no base sync, says why in one comment it edits, and still
// reviews. The branch is busy for a stacked PR into it, a Polvo run on the PR, or an agent push to
// the head in the last 10 minutes (the injected clock).
import { randomUUID } from "node:crypto";

import { createAgent, createRun, createSession, createWorkspace, finishRun, upsertSessionWork } from "@polvo/db";
import { clearGhIdentity, getGhRun, saveGhIdentity, seeGhPr, type GhRun } from "@polvo/db/github";
import type { NodeResult, NodeRunContext, NodeType, TriggerContext } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { GITHUB_PR_EVENTS, githubPullRequestTriggerConfig, type GithubFixNodeOutput, type GithubPullRequestPayload, type GithubPullRequestTriggerConfig, type GithubSyncNodeOutput } from "@polvo/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { BUSY_MARKER, FREE_TEXT, RECENT_PUSH_MS } from "../src/busy.js";
import { buildNodes } from "../src/nodes.js";
import { finishReview, startReview, type ReviewRequest } from "../src/review.js";
import { buildTools } from "../src/tools.js";
import { pollOnce } from "../src/trigger.js";
import { BOT, databaseAvailable, findingsMessage, minor, openTestDb, markedMessage, PATCH, REPO, sha, SKIP_MESSAGE, world, type TestDb, type World } from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const AUTOMATION = "99999999-9999-4999-8999-999999999999";
const HEAD = sha("a");
const BASE = sha("b");
const REF = "feature-1";
type FixOut = NodeResult<GithubFixNodeOutput>;
type SyncOut = NodeResult<GithubSyncNodeOutput>;

describe.skipIf(!available)("a busy branch is hands off (#456)", () => {
  let db: TestDb;
  let w: World;
  let nodes: Map<string, NodeType>;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.cleanup();
  });
  afterEach(async () => {
    await w?.close();
  });

  /** PR #1 at head `HEAD` on `feature-1`, a person's, behind its base, reviewed with one finding. */
  async function setup(o: { state?: string } = {}): Promise<GhRun> {
    w = await world(db);
    w.gh.pull(REPO, {
      number: 1,
      sha: HEAD,
      head: { ref: REF, sha: HEAD, repo: { full_name: REPO } },
      base: { ref: "main", sha: BASE },
      mergeable: o.state !== "dirty",
      mergeable_state: o.state ?? "clean",
      files: [{ filename: "src/a.ts", patch: PATCH }],
    });
    await saveGhIdentity(w.space, { userId: BOT.id, login: BOT.login, avatarUrl: null, tokenKind: "fine_grained", expiresAt: null, scopes: [], status: "ok", message: null, checkedAt: new Date() });
    await seeGhPr(
      w.space,
      { fullName: REPO, number: 1, headSha: HEAD, headRef: REF, baseRef: "main", fromFork: false, draft: false, title: "PR 1", url: `${w.gh.url}/${REPO}/pull/1`, authorLogin: "dev", labels: [] },
      w.clock.now,
    );
    w.fakes.runs.respond(() => null);
    w.sandbox.onExec(() => ({ exitCode: 0, timedOut: false, output: "ok", durationMs: 1000 }));
    const tools = buildTools(() => w.scope);
    nodes = new Map(buildNodes(() => w.scope, new Map(tools.map((t) => [t.name, t]))).map((n) => [n.type, n]));
    return review();
  }

  async function review(head = HEAD): Promise<GhRun> {
    const automationRunId = randomUUID();
    const req: ReviewRequest = {
      repo: REPO,
      prNumber: 1,
      headSha: head,
      agentId: "a1",
      harness: "claude",
      reviewsPerDay: 20,
      reviewsPerPr: 10,
      maxDiffLines: 3000,
      origin: { kind: "automation", automationId: AUTOMATION, automationRunId, nodeId: "review" },
      idempotencyKey: `${automationRunId}:review:1`,
      allowDraft: false,
      rubric: "standard",
    };
    const started = await startReview(w.scope, w.fakes.services, req);
    if (started.kind === "done") return started.row;
    w.fakes.runs.finish(started.row.runId!, { summary: findingsMessage([minor()]) });
    return (await finishReview(w.scope, w.fakes.services, started.row.id, "standard")).row;
  }

  function ctx<T>(nodeId: "fix" | "sync", config: Record<string, unknown>): NodeRunContext<T> {
    const automationRunId = randomUUID();
    return {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      automationRunId,
      nodeId,
      attempt: 1,
      idempotencyKey: `${automationRunId}:${nodeId}:1`,
      config: nodes.get(`github.${nodeId}`)!.config.parse({ agentId: "a1", checks: ["pnpm test"], ...config }),
      trigger: {},
      services: w.fakes.services,
      signal: new AbortController().signal,
      log: createMemoryLogger(),
    } as NodeRunContext<T>;
  }

  /** The fix node, ending every run it waits on; `beforeEnd` runs before each run ends. */
  async function fix(r: GhRun, beforeEnd?: () => void): Promise<FixOut> {
    const c = ctx<GithubFixNodeOutput>("fix", { reviewId: r.id, findings: "all", attempts: 1, landFixes: "same_repo" });
    const node = nodes.get("github.fix")!;
    let out = (await node.run!(c)) as FixOut;
    for (let i = 0; out.status === "waiting" && i < 5; i++) {
      beforeEnd?.();
      w.fakes.runs.finish(out.wait.ref, { summary: "Done.", costMicrousd: 100_000 });
      out = (await node.resume!(c, out.wait)) as FixOut;
    }
    return out;
  }

  async function sync(): Promise<SyncOut> {
    const c = ctx<GithubSyncNodeOutput>("sync", { repo: REPO, prNumber: 1, headSha: HEAD, baseSha: BASE, landFixes: "same_repo" });
    return (await nodes.get("github.sync")!.run!(c)) as SyncOut;
  }

  const rowOf = (o: FixOut | SyncOut) => getGhRun(w.space, (o as { output: { fixId?: string; syncId?: string } }).output.fixId ?? (o as { output: { syncId: string } }).output.syncId);
  const waiting = () => (w.gh.state.repos[REPO]!.comments[1] ?? []).filter((k) => k.body.includes(BUSY_MARKER));
  const pushedAnything = () => w.workspaces.published.length + w.gh.state.writes.filter((x) => x.method === "PUT" && x.path.endsWith("/update-branch")).length;

  /** An open PR into `feature-1`, as an agent's fix PR is. */
  const stack = (number = 2) =>
    w.gh.pull(REPO, { number, sha: sha("c"), user: { login: "agent", id: 99 }, head: { ref: "agent/fix-things", sha: sha("c"), repo: { full_name: REPO } }, base: { ref: REF } });
  const unstack = () => {
    const repo = w.gh.state.repos[REPO]!;
    repo.pulls = repo.pulls.map((p) => (p.number === 2 ? { ...p, state: "closed", merged: true } : p));
  };
  /** The head commit, written by the token's account `ago` ms before the plugin's clock. */
  const pushedBy = (id: number, ago: number, message = "Fix by an agent") => {
    const c = w.gh.state.repos[REPO]!.commits.find((x) => x.sha === HEAD)!;
    Object.assign(c, { authorId: id, committerId: id, message, committedAt: new Date(w.clock.now.getTime() - ago).toISOString() });
  };

  it("a stacked PR into the branch blocks a fix run and the sync, and the PR gets one waiting comment, edited not repeated", async () => {
    const r = await setup({ state: "behind" });
    stack();
    const out = await fix(r);
    expect(out).toMatchObject({ output: { state: "skipped" } });
    expect(await rowOf(out)).toMatchObject({ state: "skipped", message: "Waiting: fix PR #2 is open into this branch." });
    expect(w.fakes.runs.started.filter((s) => s.input.checkout?.mode === "edit")).toHaveLength(0);
    expect(waiting()).toHaveLength(1);
    expect(waiting()[0]!.body).toContain("Waiting: fix PR #2 is open into this branch.");

    const synced = await sync();
    expect(await rowOf(synced)).toMatchObject({ state: "skipped", message: "Waiting: fix PR #2 is open into this branch." });
    expect(pushedAnything()).toBe(0);
    expect(waiting()).toHaveLength(1);

    // The reason changes: the same comment is edited.
    unstack();
    w.gh.pull(REPO, { number: 3, sha: sha("d"), user: { login: "agent", id: 99 }, head: { ref: "agent/other", sha: sha("d"), repo: { full_name: REPO } }, base: { ref: REF } });
    await fix(r);
    expect(waiting()).toHaveLength(1);
    expect(waiting()[0]!.body).toContain("fix PR #3");
    expect(w.gh.state.writes.filter((x) => x.method === "PATCH" && x.path.includes("/issues/comments/"))).toHaveLength(1);
  });

  it("the loop's own fix PR into the branch is not a busy signal", async () => {
    const r = await setup();
    w.gh.pull(REPO, { number: 2, sha: sha("c"), user: { login: BOT.login, id: BOT.id }, head: { ref: `agent/fix-1-${HEAD.slice(0, 12)}`, sha: sha("c"), repo: { full_name: REPO } }, base: { ref: REF } });
    expect(await fix(r)).toMatchObject({ output: { state: "fixed" } });
  });

  it("a Polvo run on the PR blocks a fix run; a finished run does not", async () => {
    const r = await setup();
    const runId = await withChat();
    const out = await fix(r);
    expect(await rowOf(out)).toMatchObject({ state: "skipped", message: "Waiting: another run is working on this pull request." });
    expect(w.fakes.runs.started.filter((s) => s.input.checkout?.mode === "edit")).toHaveLength(0);
    expect(waiting()).toHaveLength(1);
    expect(runId).toBeTruthy();

    await finishRun(w.space, runId, { status: "succeeded" });
    expect(await fix(r)).toMatchObject({ output: { state: "fixed" } });
  });

  it("an agent push to the head under 10 minutes ago blocks a fix run; one older does not", async () => {
    const r = await setup();
    pushedBy(BOT.id, RECENT_PUSH_MS - 60_000);
    const out = await fix(r);
    expect(await rowOf(out)).toMatchObject({ state: "skipped", message: "Waiting: an agent pushed to this branch in the last 10 minutes." });
    expect(w.fakes.runs.started.filter((s) => s.input.checkout?.mode === "edit")).toHaveLength(0);

    // The clock moves on: the same push is now 11 minutes old.
    w.clock.now = new Date(w.clock.now.getTime() + 2 * 60_000);
    expect(await fix(r)).toMatchObject({ output: { state: "fixed" } });
  });

  it("a head the loop's own fixer pushed, or a person's, is not an agent push", async () => {
    const r = await setup();
    pushedBy(7, 60_000, "A person's commit");
    expect(await fix(r)).toMatchObject({ output: { state: "fixed" } });
  });

  it("a head the bot wrote with this install's valid Auto-Run mark is the loop's own fixer, not busy", async () => {
    const r = await setup();
    const parent = sha("e");
    pushedBy(BOT.id, 60_000, markedMessage(w.space, { ledgerId: randomUUID(), parentSha: parent }));
    w.gh.state.repos[REPO]!.commits.find((x) => x.sha === HEAD)!.parents = [parent];
    expect(await fix(r)).toMatchObject({ output: { state: "fixed" } });
  });

  it("without the bot's id, who pushed last is unknown: busy, not free", async () => {
    const r = await setup();
    await clearGhIdentity(w.space);
    w.gh.state.failNext.push({ prefix: "/user", status: 500, count: 10 });
    const out = await fix(r);
    expect(await rowOf(out)).toMatchObject({ state: "skipped", message: "Waiting: could not tell who pushed last." });
    expect(w.fakes.runs.started.filter((s) => s.input.checkout?.mode === "edit")).toHaveLength(0);
  });

  it("the bot's head commit with no readable date is busy, not free", async () => {
    const r = await setup();
    pushedBy(BOT.id, 0);
    w.gh.state.repos[REPO]!.commits.find((x) => x.sha === HEAD)!.committedAt = "not a date";
    const out = await fix(r);
    expect(await rowOf(out)).toMatchObject({ state: "skipped", message: "Waiting: could not tell who pushed last." });
    expect(w.fakes.runs.started.filter((s) => s.input.checkout?.mode === "edit")).toHaveLength(0);
  });

  it("a stacked PR that appears while a sync runs: the merge is dropped, nothing is pushed", async () => {
    await setup({ state: "dirty" });
    const node = nodes.get("github.sync")!;
    const c = ctx<GithubSyncNodeOutput>("sync", { repo: REPO, prNumber: 1, headSha: HEAD, baseSha: BASE, landFixes: "same_repo" });
    const started = (await node.run!(c)) as SyncOut;
    if (started.status !== "waiting") throw new Error("the sync did not wait for its run");
    stack();
    w.fakes.runs.finish(started.wait.ref, { summary: "Resolved src/app.ts.", costMicrousd: 100_000 });
    const out = (await node.resume!(c, started.wait)) as SyncOut;
    expect(await rowOf(out)).toMatchObject({ state: "skipped", reason: "stale_head" });
    expect((await rowOf(out))!.message).toContain("The merge was dropped, nothing was pushed.");
    expect(pushedAnything()).toBe(0);
    expect(waiting()).toHaveLength(1);
  });

  it("a branch that becomes busy while the run goes lands nothing, opens no PR, and says so", async () => {
    const r = await setup();
    const out = await fix(r, () => void stack());
    expect(await rowOf(out)).toMatchObject({ state: "skipped", reason: "stale_head" });
    expect((await rowOf(out))!.message).toContain("Waiting: fix PR #2 is open into this branch. The fix that ran was dropped");
    expect(w.workspaces.published).toEqual([]);
    expect(w.gh.openedPulls(REPO)).toEqual([]);
    expect(w.workspaces.discarded).toHaveLength(1);
    expect(waiting()).toHaveLength(1);
  });

  it("after the stacked PR merges, the next trigger fixes normally", async () => {
    const r = await setup();
    stack();
    expect(await rowOf(await fix(r))).toMatchObject({ state: "skipped" });
    unstack();
    const out = await fix(r);
    expect(out).toMatchObject({ output: { state: "fixed" } });
    expect(w.workspaces.published).toHaveLength(1);
  });

  it("reviews still post while the branch is busy", async () => {
    await setup();
    stack();
    // A new commit lands on the branch while the stacked PR is open: it is reviewed all the same.
    const before = w.gh.reviews(REPO).length;
    w.gh.pull(REPO, { number: 1, sha: sha("d"), head: { ref: REF, sha: sha("d"), repo: { full_name: REPO } } });
    const again = await review(sha("d"));
    expect(again).toMatchObject({ kind: "review", headSha: sha("d") });
    expect(again.state).not.toBe("failed");
    expect(w.gh.reviews(REPO)).toHaveLength(before + 1);
  });

  /** The trigger as the "Review and fix issues" automation runs it: every event, polled by `pollOnce`. */
  function trigger() {
    const fired: { key: string; payload: GithubPullRequestPayload }[] = [];
    const tctx: TriggerContext<GithubPullRequestTriggerConfig> = {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      config: githubPullRequestTriggerConfig.parse({ repo: REPO, debounceMinutes: 3, events: [...GITHUB_PR_EVENTS], answerers: [] }),
      services: w.fakes.services,
      fire: (e) => {
        fired.push(e as (typeof fired)[number]);
        return Promise.resolve();
      },
    };
    const armed = { fired: new Map<number, string>(), ticks: 0 };
    return {
      poll: () => pollOnce(w.scope, tctx, armed, { overdueBy: 0 }),
      /** The retries of a skipped fix, as `ci_resumed` firings for PR #1. */
      retries: () => fired.filter((f) => f.payload.event === "ci_resumed" && f.payload.prNumber === 1),
    };
  }
  const later = (ms: number) => {
    w.clock.now = new Date(w.clock.now.getTime() + ms);
  };
  /** Polls until the head's own firing is past, so a retry is the only thing a later tick can start. */
  async function settled() {
    const t = trigger();
    await t.poll();
    later(4 * 60_000);
    await t.poll();
    return t;
  }

  describe("a skipped fix is tried again by the poll (#542)", () => {
    it("an agent push inside the window: the first tick after it starts the fix on the same head, the next starts nothing", async () => {
      const r = await setup();
      pushedBy(BOT.id, 60_000);
      expect(await rowOf(await fix(r))).toMatchObject({ state: "skipped", reason: "stale_head" });
      const t = await settled();
      expect(t.retries()).toHaveLength(0); // the push is 5 minutes old: still busy
      later(6 * 60_000); // 11 minutes
      await t.poll();
      expect(t.retries()).toHaveLength(1);
      expect(t.retries()[0]).toMatchObject({ payload: { headSha: HEAD, reviewId: r.id, event: "ci_resumed" } });
      await t.poll();
      later(60_000);
      await t.poll();
      expect(t.retries()).toHaveLength(1); // the fix has not run yet: still one retry for the skip
      expect(await fix(r)).toMatchObject({ output: { state: "fixed" } });
      later(60_000);
      await t.poll();
      expect(t.retries()).toHaveLength(1); // and none once it has
    });

    it("the waiting comment is edited once to say the wait is over, when the retry fires and again when the fix starts; busy again, it says so again", async () => {
      const r = await setup();
      pushedBy(BOT.id, 60_000);
      await fix(r);
      expect(waiting()).toHaveLength(1);
      expect(waiting()[0]!.body).toContain("Waiting: an agent pushed to this branch in the last 10 minutes.");
      const t = await settled();
      expect(waiting()[0]!.body).toContain("Waiting: an agent pushed"); // still busy: unchanged
      later(6 * 60_000);
      const edits = () => w.gh.state.writes.filter((x) => x.method === "PATCH" && x.path.includes("/issues/comments/")).length;
      const before = edits();
      await t.poll();
      expect(t.retries()).toHaveLength(1);
      expect(waiting()).toHaveLength(1);
      expect(waiting()[0]!.body).toContain(FREE_TEXT);
      expect(waiting()[0]!.body).not.toContain("Waiting:");
      expect(edits()).toBe(before + 1);
      // The fix starting finds it said already: no second edit.
      expect(await fix(r)).toMatchObject({ output: { state: "fixed" } });
      expect(edits()).toBe(before + 1);
      // Busy once more: the same comment is edited back.
      stack();
      await fix(r);
      expect(waiting()).toHaveLength(1);
      expect(waiting()[0]!.body).toContain("Waiting: fix PR #2 is open into this branch.");
    });

    it("a fix that starts on a branch that is free says the wait is over, with no tick between", async () => {
      const r = await setup();
      stack();
      await fix(r);
      expect(waiting()[0]!.body).toContain("Waiting: fix PR #2");
      unstack();
      expect(await fix(r)).toMatchObject({ output: { state: "fixed" } });
      expect(waiting()).toHaveLength(1);
      expect(waiting()[0]!.body).toContain(FREE_TEXT);
    });

    it("a fix skipped while a run is active starts on the tick after the run ends", async () => {
      const r = await setup();
      const runId = await withChat();
      expect(await rowOf(await fix(r))).toMatchObject({ state: "skipped", message: "Waiting: another run is working on this pull request." });
      const t = await settled();
      await t.poll();
      expect(t.retries()).toHaveLength(0);
      await finishRun(w.space, runId, { status: "succeeded" });
      await t.poll();
      expect(t.retries()).toHaveLength(1);
      expect(await fix(r)).toMatchObject({ output: { state: "fixed" } });
    });

    it("a retry that finds the branch busy again is skipped again, and tried once more when that passes", async () => {
      const r = await setup();
      stack();
      expect(await rowOf(await fix(r))).toMatchObject({ state: "skipped", reason: "stale_head" });
      const t = await settled();
      unstack();
      await t.poll();
      expect(t.retries()).toHaveLength(1);
      // The branch is busy again before the retry runs: its own skip, which waits in turn.
      stack(3);
      const again = await fix(r);
      expect(await rowOf(again)).toMatchObject({ state: "skipped", reason: "stale_head", message: "Waiting: fix PR #3 is open into this branch." });
      later(60_000);
      await t.poll();
      expect(t.retries()).toHaveLength(1);
      w.gh.state.repos[REPO]!.pulls = w.gh.state.repos[REPO]!.pulls.map((p) => (p.number === 3 ? { ...p, state: "closed", merged: true } : p));
      later(60_000);
      await t.poll();
      expect(t.retries()).toHaveLength(2);
      expect(t.retries()[1]!.key).not.toBe(t.retries()[0]!.key);
      expect(await fix(r)).toMatchObject({ output: { state: "fixed" } });
    });
  });

  /** A chat whose folder is this repository, working on PR #1, with a run in progress. Its run id. */
  async function withChat(): Promise<string> {
    const agent = await createAgent(w.space, { name: "Ada", slug: `ada-${randomUUID().slice(0, 8)}` });
    const folder = await createWorkspace(w.space, { name: "app", sourceKind: "clone", cloneUrl: `https://github.com/${REPO}.git` });
    const session = await createSession(w.space, { agentId: agent.id, workspaceId: folder.id });
    await upsertSessionWork(w.space, session.id, folder.id, { remoteBranch: "agent/chat-work", prNumber: 1, prState: "open" });
    const made = await createRun(w.space, { sessionId: session.id, agentId: agent.id, harness: "fake" });
    if (!made.ok) throw new Error("run not created");
    return made.run.id;
  }
});
