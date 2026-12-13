import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAgent, updateAgent } from "../src/repos/agents.js";
import { createRun, listRuns } from "../src/repos/runs.js";
import { createSession } from "../src/repos/sessions.js";
import { openTestDb, postgresReachable, withSpaceDb } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";

describe.skipIf(!(await postgresReachable()))("diagnostics storage", () => {
  let test: TestSpaces;
  beforeAll(async () => {
    test = await openTestDb();
  });
  afterAll(async () => {
    await test.cleanup();
  });

  it("defaults to no grant, persists opt-in, and pages only local matching runs", async () => {
    const first = await test.space("diagnostics");
    const other = await test.space("other");
    const ids = await withSpaceDb(first.ctx, async (db) => {
      const agent = await createAgent(db, { name: "Ada", slug: "ada" });
      expect(agent.canReadDiagnostics).toBe(false);
      expect(await updateAgent(db, agent.id, { canReadDiagnostics: true })).toMatchObject({
        canReadDiagnostics: true,
      });
      const runs = [];
      for (const origin of ["owner", "automation", "owner"] as const) {
        const session = await createSession(db, { agentId: agent.id });
        const result = await createRun(db, {
          sessionId: session.id,
          agentId: agent.id,
          harness: "fake",
          origin,
        });
        if (!result.ok) throw new Error("Run did not start");
        runs.push(result.run);
      }
      const [page] = await listRuns(db, { origin: "owner", limit: 1 });
      expect(page?.id).toBe(runs[2]?.id);
      expect(
        (
          await listRuns(db, {
            origin: "owner",
            cursor: { at: page!.createdAt, id: page!.id },
          })
        ).map((r) => r.id),
      ).toEqual([runs[0]!.id]);
      return agent.id;
    });
    expect(await withSpaceDb(other.ctx, (db) => listRuns(db, { agentId: ids }))).toEqual([]);
  });
});
