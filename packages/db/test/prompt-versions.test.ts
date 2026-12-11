import { expect, it } from "vitest";
import * as repo from "../src/index.js";
import { openTestDb, postgresReachable } from "./helpers.js";

it.skipIf(!(await postgresReachable()))(
  "numbers an agent's prompts 1, 2, 3 and snapshots the first prompt as initial",
  async () => {
    const t = await openTestDb();
    try {
      const { ctx } = await t.space("prompts");
      const space = { id: ctx.spaceId, schemaName: ctx.schemaName };
      const agent = await repo.createAgent(space, { name: "A", slug: "a", instructions: "one" });
      const other = await repo.createAgent(space, { name: "B", slug: "b", instructions: "x" });
      expect(await repo.listPromptVersions(space, agent.id)).toEqual([]);

      const second = await repo.inAgentsTx(space, (tx) =>
        tx.recordPromptVersion({
          agentId: agent.id,
          previousInstructions: "one",
          nextInstructions: "two",
          source: "owner",
          createdBy: "u1",
          note: "n",
        }),
      );
      expect(second).toMatchObject({ version: 2, instructions: "two", source: "owner", createdBy: "u1", note: "n" });
      expect(second.contentHash).toBe(repo.promptHash("two"));
      const third = await repo.inAgentsTx(space, (tx) =>
        tx.recordPromptVersion({
          agentId: agent.id,
          previousInstructions: "two",
          nextInstructions: "three",
          source: "rollback",
        }),
      );
      expect(third.version).toBe(3);
      const list = await repo.listPromptVersions(space, agent.id);
      expect(list.map((v) => [v.version, v.source, v.instructions])).toEqual([
        [3, "rollback", "three"],
        [2, "owner", "two"],
        [1, "initial", "one"],
      ]);
      expect((await repo.listPromptVersions(space, agent.id, 1)).map((v) => v.version)).toEqual([3]);
      // A version of another agent is not found.
      expect(await repo.getPromptVersion(space, other.id, list[2]!.id)).toBeNull();
      expect(await repo.getPromptVersion(space, agent.id, list[2]!.id)).toEqual(list[2]);
      expect(await repo.listPromptVersions(space, other.id)).toEqual([]);
    } finally {
      await t.cleanup();
    }
  },
);

it.skipIf(!(await postgresReachable()))(
  "keeps the prompt held now when the history missed a change",
  async () => {
    const t = await openTestDb();
    try {
      const { ctx } = await t.space("prompts-gap");
      const space = { id: ctx.spaceId, schemaName: ctx.schemaName };
      const agent = await repo.createAgent(space, { name: "A", slug: "a", instructions: "one" });
      const record = (previousInstructions: string, nextInstructions: string) =>
        repo.inAgentsTx(space, (tx) =>
          tx.recordPromptVersion({ agentId: agent.id, previousInstructions, nextInstructions, source: "owner" }),
        );
      await record("one", "two");
      // Something that keeps no history changed "two" to "edited elsewhere".
      await record("edited elsewhere", "next");
      const list = await repo.listPromptVersions(space, agent.id);
      expect(list.map((v) => [v.version, v.instructions, v.note])).toEqual([
        [4, "next", null],
        [3, "edited elsewhere", "Saved outside the history"],
        [2, "two", null],
        [1, "one", null],
      ]);
    } finally {
      await t.cleanup();
    }
  },
);

it.skipIf(!(await postgresReachable()))(
  "locks the agent before reading its prompt: a second writer waits and then sees the first one's text",
  async () => {
    const t = await openTestDb();
    try {
      const { ctx } = await t.space("prompts-lock");
      const space = { id: ctx.spaceId, schemaName: ctx.schemaName };
      const agent = await repo.createAgent(space, { name: "A", slug: "a", instructions: "one" });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const first = new Promise<void>((resolve) => (locked = resolve));
      const a = repo.inAgentsTx(space, async (tx) => {
        await tx.lockAgent(agent.id);
        locked();
        await gate;
        await tx.recordPromptVersion({ agentId: agent.id, previousInstructions: "one", nextInstructions: "two", source: "owner" });
        await tx.updateAgent(agent.id, { instructions: "two" });
      });
      await first;
      let bRead: string | null = null;
      const b = repo.inAgentsTx(space, async (tx) => {
        await tx.lockAgent(agent.id);
        bRead = (await tx.getAgent(agent.id))!.instructions;
      });
      // B is held behind A's lock until A commits.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(bRead).toBeNull();
      release();
      await Promise.all([a, b]);
      expect(bRead).toBe("two");
    } finally {
      await t.cleanup();
    }
  },
);
