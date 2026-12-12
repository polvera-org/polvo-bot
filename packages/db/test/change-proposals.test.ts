import { expect, it } from "vitest";
import * as repo from "../src/index.js";
import { openTestDb, postgresReachable } from "./helpers.js";

it.skipIf(!(await postgresReachable()))(
  "filters proposals and decides each open row once",
  async () => {
    const t = await openTestDb();
    try {
      const { ctx } = await t.space("changes");
      const space = { id: ctx.spaceId, schemaName: ctx.schemaName };
      const row = await repo.createChangeProposal(space, {
        kind: "agent_prompt",
        title: "Revise",
        reason: "Clarify",
        payload: { instructions: "Hello" },
      });
      expect(await repo.getChangeProposal(space, row.id)).toEqual(row);
      expect(await repo.countOpenChangeProposals(space)).toBe(1);
      const input = { kind: "skill" as const, title: "Next", reason: "Revise", payload: {} };
      expect(await repo.submitChangeProposal(space, input, 1)).toEqual({ refused: "open_limit" });
      expect(await repo.listChangeProposals(space, { kind: "skill" })).toEqual([]);
      expect(await repo.listChangeProposals(space, { states: ["open"] })).toEqual([row]);
      expect(await repo.setChangeProposalState(space, row.id, ["open"], "approved")).toMatchObject({
        state: "approved",
      });
      expect(await repo.setChangeProposalState(space, row.id, ["open"], "rejected")).toBeNull();
      expect(await repo.countOpenChangeProposals(space)).toBe(0);
    } finally {
      await t.cleanup();
    }
  },
);
