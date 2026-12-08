// The counts behind the `work_status` tool (daily loop design 2.1): runs with a slot and runs
// waiting for one, children working and stuck, children started since a local midnight, and what
// waits on the owner (open review items, live approvals, pull request proposals waiting on an
// approval, and every open pull request an agent opened, each once). Space-wide, on both backends.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readWorkCounts } from "../src/index.js";
import type { Agent, Child, ChildState, SpaceRef, Thread } from "../src/index.js";
import type { TenantContext } from "./helpers.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, withSpaceDb } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import { ts } from "../src/codec.js";
import { createAgent } from "../src/repos/agents.js";
import { createApproval, decideApproval } from "../src/repos/approvals.js";
import { closeGhPrsExcept, saveGhIdentity, seeGhPr, upsertGhRepo } from "../src/repos/github.js";
import { createChild, setChildState } from "../src/repos/orchestration.js";
import { createProposal, setProposalState } from "../src/repos/proposals.js";
import { createReviewItem } from "../src/repos/review.js";
import { createRun } from "../src/repos/runs.js";
import {
  createThread,
  ensureCurrentSegment,
  getOrCreateDefaultThread,
  setThreadArchived,
} from "../src/repos/threads.js";
import { upsertSessionWork } from "../src/repos/work.js";
import { createWorkspace } from "../src/repos/workspaces.js";
import { sql } from "../src/sql.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

const GRANTS = { tools: [] as string[], credentials: [] as string[] };
const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!reachable)("work counts", () => {
  let t: TestSpaces;

  beforeAll(async () => {
    t = await openTestDb({ max: 4 });
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  /** A fresh space with a lead (its default chat) and a helper. */
  async function world() {
    const S: TenantContext = (await t.space("work")).ctx;
    const space: SpaceRef = { id: S.spaceId, schemaName: S.schemaName };
    const lead = await withSpaceDb(S, (db) => createAgent(db, { name: "Lead", slug: "lead" }));
    const helper = await withSpaceDb(S, (db) =>
      createAgent(db, { name: "Helper", slug: "helper" }),
    );
    const leadThread = await withSpaceDb(S, (db) => getOrCreateDefaultThread(db, lead.id));
    return { S, space, lead, helper, leadThread };
  }

  type World = Awaited<ReturnType<typeof world>>;

  /** A child of the lead's chat in `state`, created at `at` (default now). */
  async function child(
    w: World,
    state: ChildState,
    o: { closed?: boolean; at?: Date } = {},
  ): Promise<Child & { thread: Thread }> {
    return withSpaceDb(w.S, async (db) => {
      const thread = await createThread(db, {
        agentId: w.helper.id,
        origin: "child",
        parentThreadId: w.leadThread.id,
      });
      const c = await createChild(db, {
        parentThreadId: w.leadThread.id,
        childThreadId: thread.id,
        kind: "independent",
        title: state,
        task: "t",
        baseSha: null,
        grants: GRANTS,
        spawnedByRunId: null,
      });
      if (state !== "queued" || o.closed)
        await setChildState(db, c.id, state, o.closed ? { patch: { closedAt: new Date() } } : {});
      if (o.at)
        await db.run(
          sql`UPDATE children SET created_at = ${ts.enc(o.at, db.kind)} WHERE id = ${c.id}`,
        );
      return { ...c, thread };
    });
  }

  /** A run in a new chat of `agent`, moved to `status`. */
  async function run(w: World, agent: Agent, status: "queued" | "running" | "succeeded") {
    return withSpaceDb(w.S, async (db) => {
      const th = await createThread(db, { agentId: agent.id, origin: "owner" });
      const seg = await ensureCurrentSegment(db, th.id);
      const r = await createRun(db, { sessionId: seg.id, agentId: agent.id, harness: "fake" });
      if (!r.ok) throw new Error("run not created");
      if (status !== "queued")
        await db.run(sql`UPDATE runs SET status = ${status} WHERE id = ${r.run.id}`);
      return r.run;
    });
  }

  const approval = (w: World, expiresInMs: number, binding: unknown = null) =>
    withSpaceDb(w.S, (db) =>
      createApproval(db, {
        originKind: "run",
        action: "Post",
        summary: "post",
        binding,
        expiresInMs,
      }),
    );

  const review = (w: World, childId: string, state: "open" | "approved" | "done" = "open") =>
    withSpaceDb(w.S, (db) =>
      createReviewItem(db, {
        kind: "pull_request",
        childId,
        reasons: ["pull_request"],
        files: 0,
        lines: 0,
        childSha: null,
        leadSha: null,
        state,
      }),
    );

  /** The chat's folder has a pull request GitHub reports as `prState` (the work watcher's row). */
  async function pullRequest(
    w: World,
    c: { thread: Thread },
    prState: "open" | "merged" | "closed" | null,
    o: { url?: string; draft?: boolean } = {},
  ) {
    await withSpaceDb(w.S, async (db) => {
      const ws = await createWorkspace(db, {
        name: `repo-${c.thread.id.slice(0, 8)}`,
        sourceKind: "path",
        sourcePath: `/tmp/repo-${c.thread.id.slice(0, 8)}`,
      });
      const seg = await ensureCurrentSegment(db, c.thread.id);
      await upsertSessionWork(db, seg.id, ws.id, {
        prState,
        prUrl: prState ? (o.url ?? `https://example.test/pr/${c.thread.id}`) : null,
        prDraft: o.draft ?? false,
      });
    });
  }

  const BOT = "polvo-bot";
  const prUrl = (n: number) => `https://github.com/acme/app/pull/${n}`;
  /** The GitHub plugin's account (`gh_identity`): the author of pull requests agents open. */
  const identity = (w: World, login: string | null = BOT) =>
    withSpaceDb(w.S, (db) => saveGhIdentity(db, { userId: 7, login }));
  /** The GitHub plugin's last poll of `acme/app` (`gh_repos`): by default a good one just now. */
  const polled = (
    w: World,
    o: { paused?: boolean; at?: Date; outcome?: "ok" | "not_modified" | "rate_limited" | "error" } = {},
  ) =>
    withSpaceDb(w.S, (db) =>
      upsertGhRepo(db, "acme/app", {
        paused: o.paused ?? false,
        lastPollAt: o.at ?? new Date(),
        lastPollOutcome: o.outcome ?? "ok",
      }),
    );
  /** A pull request the GitHub plugin's poll tracks (`gh_prs`), open, in a repository it polls. */
  const tracked = async (
    w: World,
    number: number,
    o: { author?: string; draft?: boolean; base?: string; head?: string } = {},
  ) => {
    await polled(w);
    return withSpaceDb(w.S, (db) =>
      seeGhPr(
        db,
        {
          fullName: "acme/app",
          number,
          headSha: "a".repeat(40),
          headRef: o.head ?? `polvo/pr-${number}`,
          baseRef: o.base ?? "dev",
          fromFork: false,
          draft: o.draft ?? false,
          title: `PR ${number}`,
          url: prUrl(number),
          authorLogin: o.author ?? BOT,
          labels: [],
        },
        new Date(Date.now() - 60_000),
      ),
    );
  };
  /** The poll read the repo's open list: every tracked PR not in `open` is closed. */
  const stillOpen = (w: World, open: number[]) =>
    withSpaceDb(w.S, (db) => closeGhPrsExcept(db, "acme/app", open, new Date()));

  /** A pull request proposal of a child chat, in state `proposed`. */
  async function proposal(w: World, c: Child & { thread: Thread }) {
    return withSpaceDb(w.S, async (db) => {
      const ws = await createWorkspace(db, {
        name: `prop-${c.thread.id.slice(0, 8)}`,
        sourceKind: "path",
        sourcePath: `/tmp/prop-${c.thread.id.slice(0, 8)}`,
      });
      return createProposal(db, {
        leadThreadId: w.leadThread.id,
        sourceThreadId: c.thread.id,
        sessionId: null,
        workspaceId: ws.id,
        childId: c.id,
        parentId: null,
        branch: "agent/x",
        remoteBranch: null,
        baseKind: "folder",
        baseBranch: "dev",
        tipSha: "b".repeat(40),
        baseSha: "c".repeat(40),
        title: "x",
        body: "",
        files: 1,
        lines: 1,
        reasons: [],
        proposedBy: "agent",
        runId: null,
      });
    });
  }
  const moveProposal = (
    w: World,
    id: string,
    to: "approved" | "open" | "merged" | "rejected" | "failed",
    patch: { prUrl?: string; prNumber?: number; pushedSha?: string } = {},
  ) =>
    withSpaceDb(w.S, (db) =>
      setProposalState(db, id, to, {
        from: ["proposed", "approved", "publishing", "open", "failed", "blocked"],
        patch,
      }),
    );
  const awaiting = async (w: World) =>
    (await readWorkCounts(w.space, { since: since() })).awaitingOwner;

  const since = () => new Date(Date.now() - 60_000);

  it("is all zero in an empty space", async () => {
    const w = await world();
    expect(await readWorkCounts(w.space, { since: since() })).toEqual({
      runsActive: 0,
      runsQueued: 0,
      childrenWorking: 0,
      childrenStuck: 0,
      childrenStartedToday: 0,
      awaitingOwner: 0,
    });
  });

  it("counts running and queued runs of any agent, not ended ones, and leaves out the caller's run", async () => {
    const w = await world();
    const mine = await run(w, w.lead, "running");
    await run(w, w.helper, "running");
    await run(w, w.helper, "queued");
    await run(w, w.lead, "queued");
    await run(w, w.lead, "succeeded");
    expect(await readWorkCounts(w.space, { since: since() })).toMatchObject({
      runsActive: 2,
      runsQueued: 2,
    });
    expect(
      await readWorkCounts(w.space, { since: since(), exceptRunId: mine.id }),
    ).toMatchObject({ runsActive: 1, runsQueued: 2 });
  });

  it("counts working and stuck children that are open, with a chat that is not archived", async () => {
    const w = await world();
    for (const s of ["queued", "running", "waiting"] as const) await child(w, s);
    for (const s of ["failed", "conflicts", "stopped"] as const) await child(w, s);
    for (const s of ["reported", "in_review", "merged", "rejected", "done"] as const)
      await child(w, s);
    // Closed or with an archived chat: neither working nor stuck.
    await child(w, "failed", { closed: true });
    await child(w, "stopped", { closed: true });
    const gone = await child(w, "running");
    await withSpaceDb(w.S, (db) => setThreadArchived(db, gone.childThreadId, true));
    expect(await readWorkCounts(w.space, { since: since() })).toMatchObject({
      childrenWorking: 3,
      childrenStuck: 3,
    });
  });

  it("counts every child started since the given instant, closed ones included", async () => {
    const w = await world();
    const midnight = new Date(Date.now() - 3_600_000);
    await child(w, "queued");
    await child(w, "merged", { closed: true });
    await child(w, "failed", { at: new Date(midnight.getTime() + 1) });
    await child(w, "running", { at: new Date(midnight.getTime() - 1) });
    await child(w, "merged", { closed: true, at: new Date(midnight.getTime() - DAY) });
    expect(await readWorkCounts(w.space, { since: midnight })).toMatchObject({
      childrenStartedToday: 3,
    });
  });

  it("counts what waits on the owner: open review items, live approvals, open pull requests of children", async () => {
    const w = await world();
    // Two open review items (one on a pr_open child: counted once), one approved, one done.
    const prOpen = await child(w, "pr_open");
    await review(w, prOpen.id);
    await review(w, (await child(w, "reported")).id);
    await review(w, (await child(w, "reported")).id, "approved");
    await review(w, (await child(w, "reported")).id, "done");
    // A pr_open child with no open review item counts; a closed one (ticked off) does not.
    await child(w, "pr_open");
    await child(w, "pr_open", { closed: true });
    // A child whose own chat opened a pull request (a computer run's `gh pr create`), still open.
    await pullRequest(w, await child(w, "done"), "open");
    // Its pull request merged: nothing waits.
    await pullRequest(w, await child(w, "done"), "merged");
    // Approvals: one live; one past its time; one decided.
    await approval(w, 60_000);
    await approval(w, 0);
    const decided = await approval(w, 60_000);
    await withSpaceDb(w.S, (db) =>
      decideApproval(db, decided.id, "approve", { userId: "u", via: "app" }),
    );
    expect(await readWorkCounts(w.space, { since: since() })).toMatchObject({
      awaitingOwner: 2 + 1 + 1 + 1,
    });
  });

  it("does not count a child's open pull request twice when it also has an open review item", async () => {
    const w = await world();
    const c = await child(w, "pr_open");
    await review(w, c.id);
    await pullRequest(w, c, "open");
    expect(await readWorkCounts(w.space, { since: since() })).toMatchObject({ awaitingOwner: 1 });
  });

  it("counts an open pull request the space's agents opened, from the GitHub plugin's tracked pull requests (#221)", async () => {
    const w = await world();
    await identity(w);
    await tracked(w, 1);
    // Someone else's, a draft (it waits on its author), and one that closed: none waits on the owner.
    await tracked(w, 2, { author: "someone" });
    await tracked(w, 3, { draft: true });
    await tracked(w, 4);
    await stillOpen(w, [1, 2, 3]);
    expect(await awaiting(w)).toBe(1);
    // Merged or closed on GitHub: the next poll closes the row, and nothing waits.
    await stillOpen(w, [2, 3]);
    expect(await awaiting(w)).toBe(0);
  });

  it("without the GitHub plugin's account, tracked pull requests do not count", async () => {
    const w = await world();
    await tracked(w, 1);
    expect(await awaiting(w)).toBe(0);
    await identity(w, null);
    expect(await awaiting(w)).toBe(0);
  });

  it("counts a closed child's own pull request the watcher no longer links, while GitHub has it open (#221)", async () => {
    const w = await world();
    await identity(w);
    // The child opened it with gh pr create; the lead closed the child; the review loop's fix
    // commit moved the head out of the chat's history, so the watcher's row lost the link.
    const c = await child(w, "pr_open", { closed: true });
    await pullRequest(w, c, null);
    await tracked(w, 5);
    expect(await awaiting(w)).toBe(1);
  });

  it("counts one pull request once, whatever holds it: the watcher, the child, the proposal, the poll", async () => {
    const w = await world();
    await identity(w);
    const c = await child(w, "pr_open");
    await withSpaceDb(w.S, (db) => setChildState(db, c.id, "pr_open", { patch: { prUrl: prUrl(6) } }));
    await pullRequest(w, c, "open", { url: prUrl(6).toUpperCase() });
    const p = await proposal(w, c);
    await moveProposal(w, p.id, "open", { prUrl: prUrl(6), prNumber: 6 });
    await tracked(w, 6);
    expect(await awaiting(w)).toBe(1);
    // With an open review item on the child, the item is the one thing that waits.
    await review(w, c.id);
    expect(await awaiting(w)).toBe(1);
  });

  it("counts a pull request proposal waiting on the owner's approval, then its pull request until it merges (#221)", async () => {
    const w = await world();
    await identity(w);
    const c = await child(w, "in_review");
    const p = await proposal(w, c);
    expect(await awaiting(w)).toBe(1);
    // Approved and published: the same thing now waits on the owner's merge.
    await moveProposal(w, p.id, "approved");
    await moveProposal(w, p.id, "open", { prUrl: prUrl(7), prNumber: 7 });
    await withSpaceDb(w.S, (db) => setChildState(db, c.id, "pr_open", { patch: { prUrl: prUrl(7) } }));
    await tracked(w, 7);
    expect(await awaiting(w)).toBe(1);
    // New commits wait on the owner's approval to push: still the one pull request.
    await moveProposal(w, p.id, "open", { pushedSha: "d".repeat(40) });
    expect(await awaiting(w)).toBe(1);
    // Merged: the poll closes the row and the proposal follows.
    await stillOpen(w, []);
    await moveProposal(w, p.id, "merged");
    await withSpaceDb(w.S, (db) => setChildState(db, c.id, "pr_open", { patch: { closedAt: new Date() } }));
    expect(await awaiting(w)).toBe(0);
  });

  it("does not count a rejected proposal, nor a pr_open child whose pull request GitHub reports closed", async () => {
    const w = await world();
    const rejected = await proposal(w, await child(w, "reported"));
    await moveProposal(w, rejected.id, "rejected");
    // Closed without merging: the child stays open for its lead, not for the owner.
    const c = await child(w, "pr_open");
    await withSpaceDb(w.S, (db) => setChildState(db, c.id, "pr_open", { patch: { prUrl: prUrl(8) } }));
    await pullRequest(w, c, "closed", { url: prUrl(8) });
    expect(await awaiting(w)).toBe(0);
  });

  it("does not count a draft the watcher read, nor a failed proposal twice", async () => {
    const w = await world();
    await pullRequest(w, await child(w, "done"), "open", { draft: true });
    expect(await awaiting(w)).toBe(0);
    // A proposal that failed to publish waits on the owner: once.
    const p = await proposal(w, await child(w, "in_review"));
    await moveProposal(w, p.id, "failed");
    expect(await awaiting(w)).toBe(1);
  });

  it("counts a proposal and the approval card that asks to open its pull request once; any other card on its own", async () => {
    const w = await world();
    const p = await proposal(w, await child(w, "in_review"));
    // What requestPr stores: the card's binding names the proposal it opens.
    await approval(w, DAY, { kind: "pr", proposalId: p.id, branch: "agent/x" });
    expect(await awaiting(w)).toBe(1);
    // A tool's card is tied to no proposal: it waits on the owner too.
    await approval(w, DAY, { kind: "tool", tool: "post" });
    expect(await awaiting(w)).toBe(2);
    await approval(w, DAY);
    expect(await awaiting(w)).toBe(3);
  });

  it("counts a tracked pull request of the plugin's account only from a branch Polvo named: the owner's own token opens theirs too", async () => {
    const w = await world();
    await identity(w);
    // The plugin runs on a person's token: their own pull requests have the same author.
    await tracked(w, 11, { head: "feature/x" });
    await tracked(w, 12, { head: "main" });
    expect(await awaiting(w)).toBe(0);
    await tracked(w, 13, { head: "polvo/x" });
    expect(await awaiting(w)).toBe(1);
    await tracked(w, 14, { head: "agent/fix-306-1eedfc5c9eff" });
    expect(await awaiting(w)).toBe(2);
  });

  it("does not count tracked pull requests of a repository no longer polled: paused, failing, or not polled for a day", async () => {
    const w = await world();
    await identity(w);
    await tracked(w, 15);
    expect(await awaiting(w)).toBe(1);
    await polled(w, { paused: true });
    expect(await awaiting(w)).toBe(0);
    await polled(w, { outcome: "error" });
    expect(await awaiting(w)).toBe(0);
    await polled(w, { at: new Date(Date.now() - 2 * DAY) });
    expect(await awaiting(w)).toBe(0);
    // Rate limited: the poll goes on, the rows stand as the last good poll left them.
    await polled(w, { outcome: "rate_limited" });
    expect(await awaiting(w)).toBe(1);
    await polled(w, { outcome: "not_modified" });
    expect(await awaiting(w)).toBe(1);
  });

  it("without a row for the repository's poll, tracked pull requests do not count", async () => {
    const w = await world();
    await identity(w);
    await tracked(w, 16);
    await withSpaceDb(w.S, (db) => db.run(sql`DELETE FROM gh_repos WHERE full_name = 'acme/app'`));
    expect(await awaiting(w)).toBe(0);
  });

  it("a stale draft flag of a repository no longer polled does not hide a pull request another record has open", async () => {
    const w = await world();
    const c = await child(w, "pr_open");
    await withSpaceDb(w.S, (db) => setChildState(db, c.id, "pr_open", { patch: { prUrl: prUrl(17) } }));
    await tracked(w, 17, { draft: true });
    expect(await awaiting(w)).toBe(0);
    await polled(w, { paused: true });
    expect(await awaiting(w)).toBe(1);
  });
});
