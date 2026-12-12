import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from "vitest";

import {
  createAgent,
  createChild,
  createSession,
  createThread,
  createWorkspace,
  ensureCurrentSegment,
  listScorecardObservations,
  updateSession,
  upsertSessionWork,
  upsertSessionWorkspace,
} from "../src/index.js";
import type { ScorecardObservation, SpaceRef } from "../src/index.js";
import { openTestDb, postgresReachable } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";

describe.skipIf(!(await postgresReachable()))("scorecard observations", () => {
  let db: TestSpaces;
  const old = new Date("2024-01-01T00:00:00.000Z");

  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.cleanup();
  });

  async function space(name: string): Promise<SpaceRef> {
    const { ctx } = await db.space(name);
    return { id: ctx.spaceId, schemaName: ctx.schemaName };
  }

  it("keeps old, competing, and fix-child observations for space-wide attribution", async () => {
    const s = await space("scorecard");
    const other = await space("other");
    const lead = await createAgent(s, { name: "Lead", slug: "lead" });
    const builder = await createAgent(s, { name: "Builder", slug: "builder" });
    const fixer = await createAgent(s, { name: "Fixer", slug: "fixer" });
    const parent = await createThread(s, { agentId: lead.id, origin: "owner" });
    const ws = await createWorkspace(s, {
      name: "App",
      sourceKind: "clone",
      cloneUrl: "https://github.com/acme/app.git",
      remoteUrl: "https://github.com/acme/app.git",
    });
    const baseSha = "a".repeat(40);
    const evidence = async (agentId: string, extra = false, prNumber?: number) => {
      const t = await createThread(s, { agentId, origin: "child", parentThreadId: parent.id });
      const child = await createChild(s, {
        parentThreadId: parent.id,
        childThreadId: t.id,
        kind: "independent",
        title: "Work",
        task: "Synthetic",
        baseSha,
        grants: { tools: [], credentials: [] },
        spawnedByRunId: null,
        ...(prNumber === undefined ? {} : { prNumber }),
      });
      const seg = await ensureCurrentSegment(s, t.id);
      if (extra) {
        await upsertSessionWorkspace(s, {
          sessionId: seg.id,
          workspaceId: ws.id,
          slug: "extra",
          branch: "agent/extra",
          baseSha,
          checkoutPath: "/synthetic/extra",
        });
      } else {
        await updateSession(s, seg.id, { workspaceId: ws.id, branch: "agent/work", baseSha });
      }
      await upsertSessionWork(s, seg.id, ws.id, {
        prNumber: 17,
        prUrl: "https://github.com/acme/app/pull/17",
        prState: "open",
        remoteBranch: "polvo/work",
        seenAt: old,
      });
      return { child, seg, t };
    };
    const original = await evidence(builder.id);
    const competing = await evidence(lead.id, true);
    const fix = await evidence(fixer.id, false, 17);
    await upsertSessionWork(s, (await ensureCurrentSegment(s, parent.id)).id, ws.id, {
      prNumber: 20,
      prUrl: "https://github.com/acme/app/pull/20",
    });

    const all = await listScorecardObservations(s);
    expect(all.truncated).toBe(false);
    expect(all.rows).toHaveLength(3);
    expect(all.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          agentId: builder.id,
          sessionId: original.seg.id,
          threadId: original.t.id,
          childId: original.child.id,
          childPrNumber: null,
          childCreatedAt: original.child.createdAt,
          workspaceId: ws.id,
          remoteUrl: ws.remoteUrl,
          branch: "agent/work",
          remoteBranch: "polvo/work",
          baseSha,
          prNumber: 17,
          prUrl: "https://github.com/acme/app/pull/17",
          seenAt: old,
        }),
        expect.objectContaining({
          agentId: lead.id,
          childId: competing.child.id,
          branch: "agent/extra",
          baseSha,
        }),
        expect.objectContaining({ agentId: fixer.id, childId: fix.child.id, childPrNumber: 17 }),
      ]),
    );
    expect(await listScorecardObservations(other)).toEqual({ rows: [], truncated: false });
    expect(await listScorecardObservations(s, 2)).toEqual({
      rows: all.rows.slice(0, 2),
      truncated: true,
    });
  });

  it("keeps a routine observation with no agent as competing evidence", async () => {
    expectTypeOf<ScorecardObservation["agentId"]>().toEqualTypeOf<string | null>();
    const s = await space("routine-scorecard");
    const ws = await createWorkspace(s, {
      name: "Routine workspace",
      sourceKind: "clone",
      cloneUrl: "https://github.com/acme/app.git",
    });
    const routine = await createSession(s, {
      kind: "routine",
      originKind: "automation",
      agentId: null,
      workspaceId: ws.id,
    });
    await upsertSessionWork(s, routine.id, ws.id, {
      prNumber: 17,
      prUrl: "https://github.com/acme/app/pull/17",
      seenAt: old,
    });
    expect(await listScorecardObservations(s)).toMatchObject({
      rows: [{ sessionId: routine.id, agentId: null, threadId: null, childId: null, prNumber: 17 }],
      truncated: false,
    });
  });
});
