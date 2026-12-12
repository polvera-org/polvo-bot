import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ts } from "../src/codec.js";
import { createAgent, createRun, createSession, listScorecardRunIntervals } from "../src/index.js";
import { sql } from "../src/sql.js";
import { openTestDb, postgresReachable, withSpaceDb } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";

describe.skipIf(!(await postgresReachable()))("scorecard run intervals", () => {
  let db: TestSpaces;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.cleanup();
  });

  it("reads older overlapping runs and excludes unrelated sessions and agents", async () => {
    const { ctx } = await db.space("scorecard-runs");
    const space = { id: ctx.spaceId, schemaName: ctx.schemaName };
    const builder = await createAgent(space, { name: "Builder", slug: "builder" });
    const reviewer = await createAgent(space, { name: "Reviewer", slug: "reviewer" });
    const session = await createSession(space, { agentId: builder.id });
    const other = await createSession(space, { agentId: builder.id });
    const date = (day: string) => new Date(`2026-11-${day}T00:00:00Z`);
    const store = async (sessionId: string, agentId: string, start: Date, end: Date) => {
      const created = await createRun(space, { sessionId, agentId, harness: "fake" });
      if (!created.ok) throw new Error("Fixture run was not created.");
      const { id } = created.run;
      await withSpaceDb(ctx, (conn) =>
        conn.run(sql`UPDATE runs SET status = 'succeeded',
        created_at = ${ts.enc(start, conn.kind)}, started_at = ${ts.enc(start, conn.kind)},
        finished_at = ${ts.enc(end, conn.kind)} WHERE id = ${id}`),
      );
      return { id, startedAt: start, finishedAt: end };
    };
    const before = await store(session.id, builder.id, date("01"), date("06"));
    const after = await store(session.id, builder.id, date("09"), date("13"));
    await store(session.id, builder.id, date("02"), date("03"));
    await store(session.id, builder.id, date("10"), date("11"));
    await store(other.id, builder.id, date("07"), date("08"));
    await store(session.id, reviewer.id, date("07"), date("08"));
    expect(
      await listScorecardRunIntervals(space, {
        agentId: builder.id,
        sessionIds: [session.id],
        from: date("05"),
        to: date("10"),
      }),
    ).toEqual([before, after]);
  });
});
