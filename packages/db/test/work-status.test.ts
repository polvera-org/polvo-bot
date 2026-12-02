// The counts behind the `work_status` tool (daily loop design 2.1): runs with a slot and runs
// waiting for one, children working and stuck, children started since a local midnight, and what
// waits on the owner (open review items, live approvals, children whose pull request is open
// without an open review item). Space-wide, one read, on both backends.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readWorkCounts } from "../src/index.js";
import type { Agent, Child, ChildState, SpaceRef, Thread } from "../src/index.js";
import type { TenantContext } from "./helpers.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, withSpaceDb } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import { ts } from "../src/codec.js";
import { createAgent } from "../src/repos/agents.js";
import { createApproval, decideApproval } from "../src/repos/approvals.js";
import { createChild, setChildState } from "../src/repos/orchestration.js";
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
    const space = { id: S.spaceId, schemaName: S.schemaName } as SpaceRef;
    const [lead, helper] = await withSpaceDb(S, async (db) => [
      await createAgent(db, { name: "Lead", slug: "lead" }),
      await createAgent(db, { name: "Helper", slug: "helper" }),
    ]);
    const leadThread = await withSpaceDb(S, (db) => getOrCreateDefaultThread(db, lead!.id));
    return { S, space, lead: lead!, helper: helper!, leadThread };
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

  const approval = (w: World, expiresInMs: number) =>
    withSpaceDb(w.S, (db) =>
      createApproval(db, {
        originKind: "run",
        action: "Post",
        summary: "post",
        binding: null,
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

  /** The child chat's folder has a pull request GitHub reports as `prState`. */
  async function pullRequest(w: World, c: { thread: Thread }, prState: "open" | "merged") {
    await withSpaceDb(w.S, async (db) => {
      const ws = await createWorkspace(db, {
        name: `repo-${c.thread.id.slice(0, 8)}`,
        sourceKind: "path",
        sourcePath: `/tmp/repo-${c.thread.id.slice(0, 8)}`,
      });
      const seg = await ensureCurrentSegment(db, c.thread.id);
      await upsertSessionWork(db, seg.id, ws.id, { prState, prUrl: "https://example.test/pr/1" });
    });
  }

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
});
