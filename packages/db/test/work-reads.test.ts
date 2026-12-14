// The reads behind the automations' read steps (#643): agent runs and children started since a
// local midnight, runs with a slot and runs waiting for one, the agents they belong to, children
// working and stuck, and what waits on the owner (open review items, live approvals, pull request
// proposals waiting on an approval, and every open pull request an agent opened, each once).
// Space-wide, on both backends.
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createChangeProposal,
  readAgentsWorking,
  readRunsSince,
  readWaitingOnOwner,
  setChangeProposalState,
} from "../src/index.js";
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
  startSegment,
} from "../src/repos/threads.js";
import {
  deleteSessionWorkspace,
  moveSessionWorkspaces,
  updateSession,
  upsertSessionWorkspace,
} from "../src/repos/sessions.js";
import { listDueSessionWork, listSessionWork, upsertSessionWork } from "../src/repos/work.js";
import { createWorkspace } from "../src/repos/workspaces.js";
import { Sql, sql } from "../src/sql.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

const GRANTS = { tools: [] as string[], credentials: [] as string[] };
const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!reachable)("work reads", () => {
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

  /**
   * The chat's default folder has a pull request GitHub reports as `prState`: the work watcher's
   * row, as its last read (`seenAt`, default now) left it. `extra`: the chat's other folder.
   */
  async function pullRequest(
    w: World,
    c: { thread: Thread },
    prState: "open" | "merged" | "closed" | null,
    o: { url?: string; draft?: boolean; seenAt?: Date; extra?: boolean } = {},
  ) {
    return withSpaceDb(w.S, async (db) => {
      const ws = await createWorkspace(db, {
        name: `repo-${c.thread.id.slice(0, 8)}-${o.extra ? "x" : "d"}`,
        sourceKind: "path",
        sourcePath: `/tmp/repo-${c.thread.id.slice(0, 8)}`,
      });
      const seg = await ensureCurrentSegment(db, c.thread.id);
      if (o.extra)
        await upsertSessionWorkspace(db, {
          sessionId: seg.id,
          workspaceId: ws.id,
          slug: "extra",
          branch: "agent/extra",
          baseSha: "a".repeat(40),
          checkoutPath: `/tmp/checkouts/${seg.id}--${ws.id}`,
        });
      else await updateSession(db, seg.id, { workspaceId: ws.id, branch: "agent/work" });
      await upsertSessionWork(db, seg.id, ws.id, {
        remoteBranch: "polvo/work",
        prState,
        prUrl: prState ? (o.url ?? `https://example.test/pr/${c.thread.id}`) : null,
        prDraft: o.draft ?? false,
        seenAt: o.seenAt ?? new Date(),
      });
      return { sessionId: seg.id, workspaceId: ws.id };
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
  const awaiting = (w: World) => readWaitingOnOwner(w.space);

  const since = () => new Date(Date.now() - 60_000);

  it("counts change proposals until they are decided", async () => {
    const w = await world();
    const row = await createChangeProposal(w.space, { kind: "skill", title: "Skill", reason: "Clarify", payload: {} });
    expect(await awaiting(w)).toBe(1);
    await setChangeProposalState(w.space, row.id, ["open"], "rejected");
    expect(await awaiting(w)).toBe(0);
  });

  it("is all zero in an empty space", async () => {
    const w = await world();
    expect(await readAgentsWorking(w.space)).toEqual({
      runsActive: 0,
      runsQueued: 0,
      agents: [],
      childrenWorking: 0,
      childrenStuck: 0,
    });
    expect(await readRunsSince(w.space, since())).toEqual({
      started: 0,
      queued: 0,
      running: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      capped: 0,
      timedOut: 0,
      childrenStarted: 0,
    });
    expect(await readWaitingOnOwner(w.space)).toBe(0);
  });

  it("counts running and queued runs of any agent, not ended ones, and leaves out the caller's run", async () => {
    const w = await world();
    const mine = await run(w, w.lead, "running");
    await run(w, w.helper, "running");
    await run(w, w.helper, "queued");
    await run(w, w.lead, "queued");
    await run(w, w.lead, "succeeded");
    expect(await readAgentsWorking(w.space)).toMatchObject({
      runsActive: 2,
      runsQueued: 2,
      agents: ["Helper", "Lead"],
    });
    expect(await readAgentsWorking(w.space, { exceptRunId: mine.id })).toMatchObject({
      runsActive: 1,
      runsQueued: 2,
      agents: ["Helper", "Lead"],
    });
    await withSpaceDb(w.S, (db) => db.run(sql`UPDATE runs SET status = 'succeeded' WHERE agent_id = ${w.lead.id}`));
    expect(await readAgentsWorking(w.space)).toMatchObject({ agents: ["Helper"] });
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
    expect(await readAgentsWorking(w.space)).toMatchObject({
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
    expect(await readRunsSince(w.space, midnight)).toMatchObject({ childrenStarted: 3 });
  });

  it("counts the agent runs created since the given instant, by state", async () => {
    const w = await world();
    const midnight = new Date(Date.now() - 3_600_000);
    await run(w, w.lead, "running");
    await run(w, w.helper, "queued");
    await run(w, w.lead, "succeeded");
    for (const status of ["failed", "cancelled", "capped", "timed_out"] as const) {
      const r = await run(w, w.helper, "queued");
      await withSpaceDb(w.S, (db) => db.run(sql`UPDATE runs SET status = ${status} WHERE id = ${r.id}`));
    }
    // Before midnight: not today's, whatever its state.
    const old = await run(w, w.lead, "running");
    await withSpaceDb(w.S, (db) =>
      db.run(sql`UPDATE runs SET created_at = ${ts.enc(new Date(midnight.getTime() - 1), db.kind)} WHERE id = ${old.id}`),
    );
    expect(await readRunsSince(w.space, midnight)).toEqual({
      started: 7,
      queued: 1,
      running: 1,
      succeeded: 1,
      failed: 1,
      cancelled: 1,
      capped: 1,
      timedOut: 1,
      childrenStarted: 0,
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
    expect(await readWaitingOnOwner(w.space)).toBe(2 + 1 + 1 + 1);
  });

  it("does not count a child's open pull request twice when it also has an open review item", async () => {
    const w = await world();
    const c = await child(w, "pr_open");
    await review(w, c.id);
    await pullRequest(w, c, "open");
    expect(await readWaitingOnOwner(w.space)).toBe(1);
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

  it("counts records that share a key through a third one as one thing (#313 item 1)", async () => {
    const w = await world();
    const c = await child(w, "in_review");
    const p = await proposal(w, c);
    // Read in this order: the card (its proposal), the child's review item (the child), then the
    // proposal, which is both. Three records, one thing.
    await approval(w, DAY, { kind: "pr", proposalId: p.id, branch: "agent/x" });
    await review(w, c.id);
    expect(await awaiting(w)).toBe(1);
  });

  it("does not count a child's pull request known by no link of its own when its chat's row says it merged", async () => {
    const w = await world();
    // A pr_open child with no link: only the watcher's row of its chat knows the pull request.
    const c = await child(w, "pr_open");
    const row = await pullRequest(w, c, "open", { url: prUrl(18) });
    expect(await awaiting(w)).toBe(1);
    await withSpaceDb(w.S, (db) =>
      upsertSessionWork(db, row.sessionId, row.workspaceId, { prState: "merged", seenAt: new Date() }),
    );
    expect(await awaiting(w)).toBe(0);
  });

  it("does not count a row of a folder its chat no longer has: moved to the next segment or removed (#344)", async () => {
    const w = await world();
    // A chat's extra folder with an open pull request, as the watcher read it.
    const c = await child(w, "done");
    const row = await pullRequest(w, c, "open", { url: prUrl(19), extra: true });
    expect(await awaiting(w)).toBe(1);
    // The chat's next segment takes the folder over, and its row with it: still one, and the
    // watcher keeps reading it there.
    const next = await withSpaceDb(w.S, async (db) => {
      const seg = await startSegment(db, c.thread.id, { reason: "new" });
      await moveSessionWorkspaces(db, row.sessionId, seg!.id);
      return seg!;
    });
    expect(await awaiting(w)).toBe(1);
    const moved = await withSpaceDb(w.S, (db) => listSessionWork(db, [row.sessionId, next.id]));
    expect(moved.map((r) => r.sessionId)).toEqual([next.id]);
    // The owner removes the folder from the chat: nothing reads the row again, it does not count.
    await withSpaceDb(w.S, (db) => deleteSessionWorkspace(db, next.id, row.workspaceId));
    expect(await awaiting(w)).toBe(0);
  });

  it("does not count a row left behind by a move before the rows moved with their folder (#344)", async () => {
    const w = await world();
    // The stray of #344: a row at `pr_state = 'open'` whose folder went to the next segment, left
    // on the ended one, where the watcher never reads it again.
    const c = await child(w, "done");
    const row = await pullRequest(w, c, "open", { url: prUrl(20), extra: true });
    await withSpaceDb(w.S, async (db) => {
      const seg = await startSegment(db, c.thread.id, { reason: "new" });
      await db.run(sql`UPDATE session_workspaces SET session_id = ${seg!.id}
        WHERE session_id = ${row.sessionId}`);
    });
    expect(await awaiting(w)).toBe(0);
    // A default folder a chat no longer has (no branch on its segment) is not read either.
    const d = await child(w, "done");
    const own = await pullRequest(w, d, "open", { url: prUrl(21) });
    expect(await awaiting(w)).toBe(1);
    await withSpaceDb(w.S, (db) => updateSession(db, own.sessionId, { branch: null }));
    expect(await awaiting(w)).toBe(0);
  });

  it("moves a row left behind by an earlier folder move to the segment that has the folder: read and counted again (migration, #344)", async () => {
    const w = await world();
    /** An extra folder's open row, then its folder moved to the next segment the old way. */
    const strand = async (n: number) => {
      const c = await child(w, "done");
      const row = await pullRequest(w, c, "open", {
        url: prUrl(n),
        extra: true,
        seenAt: new Date(Date.now() - 5 * 60_000),
      });
      const next = await withSpaceDb(w.S, async (db) => {
        const seg = await startSegment(db, c.thread.id, { reason: "new" });
        await db.run(sql`UPDATE session_workspaces SET session_id = ${seg!.id}
          WHERE session_id = ${row.sessionId}`);
        return seg!.id;
      });
      return { ...row, next };
    };
    const left = await strand(26);
    // The next segment already has its own row of the folder (a run of it was read): it stays.
    const taken = await strand(27);
    await withSpaceDb(w.S, (db) =>
      upsertSessionWork(db, taken.next, taken.workspaceId, { remoteBranch: "polvo/next" }),
    );
    const due = () =>
      withSpaceDb(w.S, (db) =>
        listDueSessionWork(db, { triedBefore: new Date(Date.now() - 60_000), limit: 100 }),
      );
    expect((await due()).map((r) => r.sessionId)).not.toContain(left.next);
    expect(await awaiting(w)).toBe(0);

    const migration = (kind: string) =>
      readFileSync(
        new URL(
          kind === "pg"
            ? "../drizzle/tenant/0038_session_work_moved.sql"
            : "../migrations/sqlite/space/0014_session_work_moved.sql",
          import.meta.url,
        ),
        "utf8",
      )
        .split("\n")
        .filter((line) => !line.startsWith("--"))
        .join("\n")
        .trim()
        .replace(/;$/, "");
    // Twice: a second run moves nothing more.
    for (let i = 0; i < 2; i++)
      await withSpaceDb(w.S, (db) => db.run(new Sql([migration(db.kind)], [])));

    const rows = await withSpaceDb(w.S, (db) =>
      listSessionWork(db, [left.sessionId, left.next, taken.sessionId, taken.next]),
    );
    const where = (r: { sessionId: string; workspaceId: string }) => `${r.sessionId}/${r.workspaceId}`;
    expect(rows.map(where).sort()).toEqual(
      [
        where({ sessionId: left.next, workspaceId: left.workspaceId }),
        where(taken),
        where({ sessionId: taken.next, workspaceId: taken.workspaceId }),
      ].sort(),
    );
    expect(rows.find((r) => r.sessionId === left.next)).toMatchObject({
      prState: "open",
      prUrl: prUrl(26),
    });
    expect((await due()).map(where)).toContain(
      where({ sessionId: left.next, workspaceId: left.workspaceId }),
    );
    expect(await awaiting(w)).toBe(1);
  });

  it("does not count an open row the watcher has not read for a day; its merged or closed state still settles a pull request", async () => {
    const w = await world();
    const c = await child(w, "done");
    await pullRequest(w, c, "open", { url: prUrl(22), seenAt: new Date(Date.now() - 2 * DAY) });
    expect(await awaiting(w)).toBe(0);
    await pullRequest(w, await child(w, "done"), "open", { url: prUrl(23) });
    expect(await awaiting(w)).toBe(1);
    // An old read that the pull request merged is final, whoever else still has it open.
    const p = await child(w, "pr_open");
    await withSpaceDb(w.S, (db) => setChildState(db, p.id, "pr_open", { patch: { prUrl: prUrl(24) } }));
    expect(await awaiting(w)).toBe(2);
    await pullRequest(w, p, "merged", { url: prUrl(24), seenAt: new Date(Date.now() - 2 * DAY) });
    expect(await awaiting(w)).toBe(1);
    // An old draft flag does not hide it: the pull request may be ready by now.
    const q = await child(w, "pr_open");
    await withSpaceDb(w.S, (db) => setChildState(db, q.id, "pr_open", { patch: { prUrl: prUrl(25) } }));
    await pullRequest(w, q, "open", { url: prUrl(25), draft: true, seenAt: new Date(Date.now() - 2 * DAY) });
    expect(await awaiting(w)).toBe(2);
  });
});
