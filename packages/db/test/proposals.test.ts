import { afterAll, beforeAll, describe, expect, it } from "vitest";

// `shared` does not import `db`, and `db` has no dependency on `shared`: read the source.
import * as shared from "../../shared/src/proposals.js";
import {
  LIVE_PROPOSAL_STATES,
  PROPOSAL_BASE_KINDS,
  PROPOSAL_LIVE_UQ,
  PROPOSAL_STATES,
  PROPOSERS,
  WAITING_PROPOSAL_STATES,
  isUniqueViolation,
  pgErrorCode,
} from "../src/index.js";
import { sql } from "../src/sql.js";
import type {
  Child,
  Proposal,
  ProposalCreate,
  TenantContext,
  Thread,
  Workspace,
} from "../src/index.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, withSpaceDb } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import { createAgent } from "../src/repos/agents.js";
import { createChild } from "../src/repos/orchestration.js";
import {
  countLiveProposals,
  countProposalsWaiting,
  createProposal,
  getLiveProposal,
  getProposal,
  isProposalPr,
  listProposals,
  setProposalState,
  updateProposal,
} from "../src/repos/proposals.js";
import { createThread, getOrCreateDefaultThread } from "../src/repos/threads.js";
import { createWorkspace } from "../src/repos/workspaces.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

const SHA = (c: string): string => c.repeat(40);

describe("proposal closed sets match @polvo/shared", () => {
  it("has the same values in both packages", () => {
    expect([...PROPOSAL_STATES]).toEqual([...shared.PROPOSAL_STATES]);
    expect([...LIVE_PROPOSAL_STATES]).toEqual([...shared.LIVE_PROPOSAL_STATES]);
    expect([...WAITING_PROPOSAL_STATES]).toEqual([...shared.WAITING_PROPOSAL_STATES]);
    expect([...PROPOSAL_BASE_KINDS]).toEqual([...shared.PROPOSAL_BASE_KINDS]);
    expect([...PROPOSERS]).toEqual([...shared.PROPOSERS]);
  });
});

describe.skipIf(!reachable)("pull request proposals", () => {
  let t: TestSpaces;
  let S: TenantContext;
  let lead: Thread;
  let folder: Workspace;
  let other: Workspace;
  let helperId: string;

  /** A child chat of the lead and its row. */
  const spawnChild = async (title: string): Promise<{ thread: Thread; child: Child }> =>
    withSpaceDb(S, async (db) => {
      const thread = await createThread(db, {
        agentId: helperId,
        origin: "child",
        parentThreadId: lead.id,
        title,
      });
      const child = await createChild(db, {
        parentThreadId: lead.id,
        childThreadId: thread.id,
        kind: "stacked",
        title,
        task: `Do ${title}`,
        baseSha: SHA("a"),
        grants: { tools: [], credentials: [] },
        spawnedByRunId: null,
      });
      return { thread, child };
    });

  const input = (o: Partial<ProposalCreate> = {}): ProposalCreate => ({
    leadThreadId: lead.id,
    sourceThreadId: lead.id,
    sessionId: null,
    workspaceId: folder.id,
    childId: null,
    parentId: null,
    branch: "agent/lead-work",
    remoteBranch: "polvo/lead-work",
    baseKind: "folder",
    baseBranch: "main",
    tipSha: SHA("b"),
    baseSha: SHA("a"),
    title: "Add the thing",
    body: "Why and what.",
    files: 3,
    lines: 40,
    reasons: [],
    proposedBy: "agent",
    runId: null,
    ...o,
  });

  const create = (o: Partial<ProposalCreate> = {}): Promise<Proposal> =>
    withSpaceDb(S, (db) => createProposal(db, input(o)));

  beforeAll(async () => {
    t = await openTestDb({ max: 6 });
    S = (await t.space("prp")).ctx;
    [lead, folder, other, helperId] = await withSpaceDb(S, async (db) => {
      const leadAgent = await createAgent(db, { name: "Lead", slug: "lead", canLead: true });
      const helper = await createAgent(db, { name: "Helper", slug: "helper" });
      return [
        await getOrCreateDefaultThread(db, leadAgent.id),
        await createWorkspace(db, { name: "api", sourceKind: "path", sourcePath: "/x" }),
        await createWorkspace(db, { name: "web", sourceKind: "path", sourcePath: "/y" }),
        helper.id,
      ] as const;
    });
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it("creates a proposal in state proposed and reads it back", async () => {
    const p = await create({ reasons: ["ci", "lines"] });
    expect(p).toMatchObject({
      state: "proposed",
      draft: false,
      reasons: ["ci", "lines"],
      pushedSha: null,
      prUrl: null,
      decidedAt: null,
      checkedAt: null,
    });
    expect((await withSpaceDb(S, (db) => getProposal(db, p.id)))?.id).toBe(p.id);
    expect((await withSpaceDb(S, (db) => getLiveProposal(db, lead.id, folder.id)))?.id).toBe(p.id);
    expect(await withSpaceDb(S, (db) => getLiveProposal(db, lead.id, other.id))).toBeNull();
    // Clean up for the next tests: one live row per chat and folder.
    await withSpaceDb(S, (db) => setProposalState(db, p.id, "withdrawn", { from: ["proposed"] }));
  });

  it("one live proposal per chat and folder; a closed one frees the place", async () => {
    const first = await create();
    const dup = await create().catch((e: unknown) => e);
    expect(isUniqueViolation(dup, PROPOSAL_LIVE_UQ)).toBe(true);
    // Another folder of the same chat is fine.
    const web = await create({ workspaceId: other.id });
    expect(web.state).toBe("proposed");

    // Every live state holds the place.
    for (const state of ["approved", "publishing", "open", "failed", "blocked"] as const) {
      await withSpaceDb(S, (db) =>
        setProposalState(db, first.id, state, { from: [...LIVE_PROPOSAL_STATES] }),
      );
      expect(isUniqueViolation(await create().catch((e: unknown) => e), PROPOSAL_LIVE_UQ)).toBe(
        true,
      );
    }
    await withSpaceDb(S, (db) => setProposalState(db, first.id, "rejected", { from: ["blocked"] }));
    const next = await create();
    expect(next.id).not.toBe(first.id);
    await withSpaceDb(S, async (db) => {
      await setProposalState(db, next.id, "withdrawn", { from: ["proposed"] });
      await setProposalState(db, web.id, "withdrawn", { from: ["proposed"] });
    });
  });

  it("state moves are compare-and-set; by and note are recorded", async () => {
    const p = await create();
    const approved = await withSpaceDb(S, (db) =>
      setProposalState(db, p.id, "approved", {
        from: ["proposed", "failed", "blocked"],
        by: "user_1",
      }),
    );
    expect(approved).toMatchObject({ state: "approved", decidedBy: "user_1" });
    expect(approved!.decidedAt).not.toBeNull();
    // A second decision from `proposed` loses.
    expect(
      await withSpaceDb(S, (db) =>
        setProposalState(db, p.id, "rejected", { from: ["proposed"], by: "user_2" }),
      ),
    ).toBeNull();
    // Empty `from` never moves.
    expect(
      await withSpaceDb(S, (db) => setProposalState(db, p.id, "rejected", { from: [] })),
    ).toBeNull();

    await withSpaceDb(S, (db) => setProposalState(db, p.id, "publishing", { from: ["approved"] }));
    const failed = await withSpaceDb(S, (db) =>
      setProposalState(db, p.id, "failed", {
        from: ["publishing"],
        patch: { error: "push refused" },
      }),
    );
    expect(failed).toMatchObject({ state: "failed", error: "push refused", decidedBy: "user_1" });
    await withSpaceDb(S, (db) =>
      setProposalState(db, p.id, "approved", { from: ["failed"], by: "user_1" }),
    );
    await withSpaceDb(S, (db) => setProposalState(db, p.id, "publishing", { from: ["approved"] }));
    const open = await withSpaceDb(S, (db) =>
      setProposalState(db, p.id, "open", {
        from: ["publishing"],
        patch: {
          prUrl: "https://github.com/o/r/pull/7",
          prNumber: 7,
          pushedSha: SHA("b"),
          remoteBranch: "polvo/lead-work-2",
          error: null,
        },
      }),
    );
    expect(open).toMatchObject({
      state: "open",
      prNumber: 7,
      pushedSha: SHA("b"),
      remoteBranch: "polvo/lead-work-2",
      error: null,
    });
    // A patch key left undefined is not written.
    const kept = await withSpaceDb(S, (db) =>
      setProposalState(db, p.id, "open", {
        from: ["open"],
        patch: { prUrl: undefined },
        note: "x",
      }),
    );
    expect(kept).toMatchObject({ prUrl: "https://github.com/o/r/pull/7", note: "x" });
    // Polvo's own pull request, by its page (github-autofix review m5); any other is not.
    expect(await withSpaceDb(S, (db) => isProposalPr(db, "https://github.com/O/R/pull/7"))).toBe(
      true,
    );
    expect(await withSpaceDb(S, (db) => isProposalPr(db, "https://github.com/o/r/pull/8"))).toBe(
      false,
    );

    const merged = await withSpaceDb(S, (db) =>
      setProposalState(db, p.id, "merged", { from: ["open"] }),
    );
    expect(merged!.state).toBe("merged");
    expect(await withSpaceDb(S, (db) => getLiveProposal(db, lead.id, folder.id))).toBeNull();
  });

  it("updateProposal writes only in the given states and keeps the state", async () => {
    const p = await create();
    const edited = await withSpaceDb(S, (db) =>
      updateProposal(db, p.id, { title: "Better title", draft: true }, { states: ["proposed"] }),
    );
    expect(edited).toMatchObject({
      state: "proposed",
      title: "Better title",
      draft: true,
      body: "Why and what.",
    });
    expect(
      await withSpaceDb(S, (db) => updateProposal(db, p.id, { title: "No" }, { states: ["open"] })),
    ).toBeNull();
    expect(
      await withSpaceDb(S, (db) => updateProposal(db, p.id, { title: "No" }, { states: [] })),
    ).toBeNull();
    // The tip moved: back to proposed with the new pin, the decision cleared.
    await withSpaceDb(S, (db) =>
      setProposalState(db, p.id, "approved", { from: ["proposed"], by: "user_1" }),
    );
    const stale = await withSpaceDb(S, (db) =>
      setProposalState(db, p.id, "proposed", {
        from: ["approved"],
        patch: { tipSha: SHA("c"), decidedBy: null, decidedAt: null },
        note: "stale",
      }),
    );
    expect(stale).toMatchObject({
      state: "proposed",
      tipSha: SHA("c"),
      decidedBy: null,
      decidedAt: null,
      note: "stale",
    });
    await withSpaceDb(S, (db) => setProposalState(db, p.id, "withdrawn", { from: ["proposed"] }));
  });

  it("stacks: a child's proposal sits on the lead's; lists filter by lead, source, parent, state", async () => {
    const { thread, child } = await spawnChild("stacked");
    const bottom = await create({ branch: "agent/lead-stack", remoteBranch: "polvo/lead-stack" });
    const top = await create({
      sourceThreadId: thread.id,
      childId: child.id,
      parentId: bottom.id,
      branch: "agent/child-stack",
      remoteBranch: "polvo/child-stack",
      baseKind: "stack",
      baseBranch: "polvo/lead-stack",
      baseSha: SHA("b"),
      tipSha: SHA("d"),
      proposedBy: "owner",
    });
    expect(top).toMatchObject({ parentId: bottom.id, baseKind: "stack", childId: child.id });

    const stack = await withSpaceDb(S, (db) => listProposals(db, { leadThreadId: lead.id }));
    expect(stack.map((p) => p.id)).toEqual([bottom.id, top.id]);
    expect(
      (await withSpaceDb(S, (db) => listProposals(db, { parentId: bottom.id }))).map((p) => p.id),
    ).toEqual([top.id]);
    expect(
      (await withSpaceDb(S, (db) => listProposals(db, { sourceThreadId: thread.id }))).map(
        (p) => p.id,
      ),
    ).toEqual([top.id]);
    expect(await withSpaceDb(S, (db) => listProposals(db, { states: [] }))).toEqual([]);
    // Closed rows are left out by default and listed when asked.
    const all = await withSpaceDb(S, (db) =>
      listProposals(db, { leadThreadId: lead.id, states: PROPOSAL_STATES }),
    );
    expect(all.length).toBeGreaterThan(stack.length);
    expect(all.every((p) => p.leadThreadId === lead.id)).toBe(true);

    // Retarget after the lower half merged: the top moves onto the folder base.
    await withSpaceDb(S, (db) => setProposalState(db, bottom.id, "merged", { from: ["proposed"] }));
    const retargeted = await withSpaceDb(S, (db) =>
      updateProposal(
        db,
        top.id,
        { parentId: null, baseKind: "folder", baseBranch: "main" },
        { states: LIVE_PROPOSAL_STATES },
      ),
    );
    expect(retargeted).toMatchObject({ parentId: null, baseKind: "folder", baseBranch: "main" });

    // Deleting the parent row leaves the child row, unlinked.
    const lower = await create({ branch: "agent/lead-stack", remoteBranch: "polvo/lead-stack" });
    await withSpaceDb(S, (db) =>
      updateProposal(
        db,
        top.id,
        { parentId: lower.id, baseKind: "stack" },
        { states: ["proposed"] },
      ),
    );
    await withSpaceDb(S, (db) => db.run(sql`delete from pr_proposals where id = ${lower.id}`));
    expect((await withSpaceDb(S, (db) => getProposal(db, top.id)))!.parentId).toBeNull();
    await withSpaceDb(S, (db) => setProposalState(db, top.id, "withdrawn", { from: ["proposed"] }));
  });

  it("counts live rows and the rows that wait on the owner", async () => {
    const before = await withSpaceDb(S, (db) => countProposalsWaiting(db));
    const beforeLive = await withSpaceDb(S, (db) =>
      countLiveProposals(db, { leadThreadId: lead.id }),
    );
    const a = await create();
    const b = await create({ workspaceId: other.id });
    expect(await withSpaceDb(S, (db) => countLiveProposals(db, { leadThreadId: lead.id }))).toBe(
      beforeLive + 2,
    );
    expect(await withSpaceDb(S, (db) => countProposalsWaiting(db))).toBe(before + 2);
    // Approved does not wait on the owner; an open one with everything pushed does not either.
    await withSpaceDb(S, (db) => setProposalState(db, a.id, "approved", { from: ["proposed"] }));
    await withSpaceDb(S, (db) =>
      setProposalState(db, b.id, "open", { from: ["proposed"], patch: { pushedSha: SHA("b") } }),
    );
    expect(await withSpaceDb(S, (db) => countProposalsWaiting(db))).toBe(before);
    // New commits on an open one: it waits again.
    await withSpaceDb(S, (db) =>
      updateProposal(db, b.id, { tipSha: SHA("e") }, { states: ["open"] }),
    );
    expect(await withSpaceDb(S, (db) => countProposalsWaiting(db))).toBe(before + 1);
    expect(await withSpaceDb(S, (db) => countProposalsWaiting(db, { leadThreadId: lead.id }))).toBe(
      before + 1,
    );
    await withSpaceDb(S, async (db) => {
      await setProposalState(db, a.id, "rejected", { from: ["approved"] });
      await setProposalState(db, b.id, "closed", { from: ["open"] });
    });
    expect(await withSpaceDb(S, (db) => countLiveProposals(db, { leadThreadId: lead.id }))).toBe(
      beforeLive,
    );
  });

  it("the table refuses values outside the closed sets and bad branch names", async () => {
    const bad = async (o: Partial<ProposalCreate>): Promise<string | undefined> =>
      pgErrorCode(
        await create(o).then(
          () => null,
          (e: unknown) => e,
        ),
      );
    expect(await bad({ baseKind: "elsewhere" as never })).toBe("23514");
    expect(await bad({ proposedBy: "someone" as never })).toBe("23514");
    expect(await bad({ textBy: "someone" as never })).toBe("23514");
    expect(await bad({ branch: "main" })).toBe("23514");
    expect(await bad({ remoteBranch: "main" })).toBe("23514");
    expect(await bad({ files: -1 })).toBe("23514");
    const p = await create();
    expect(
      pgErrorCode(
        await withSpaceDb(S, (db) =>
          setProposalState(db, p.id, "lost" as never, { from: ["proposed"] }),
        ).then(
          () => null,
          (e: unknown) => e,
        ),
      ),
    ).toBe("23514");
    expect(
      pgErrorCode(
        await withSpaceDb(S, (db) =>
          updateProposal(db, p.id, { parentId: p.id }, { states: ["proposed"] }),
        ).then(
          () => null,
          (e: unknown) => e,
        ),
      ),
    ).toBe("23514");
    await withSpaceDb(S, (db) => setProposalState(db, p.id, "withdrawn", { from: ["proposed"] }));
  });
});
