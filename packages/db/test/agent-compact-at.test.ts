// An agent's own compaction target (#644): null unless set, kept through a patch that does not
// name it, cleared with null, and the database itself refuses a value outside 1 to 100.
import { expect, it } from "vitest";

import * as repo from "../src/index.js";
import { openTestDb, postgresReachable } from "./helpers.js";

it.skipIf(!(await postgresReachable()))(
  "stores an agent's compaction target, 1 to 100 or null",
  async () => {
    const t = await openTestDb();
    try {
      const { ctx } = await t.space("compact-at");
      const space = { id: ctx.spaceId, schemaName: ctx.schemaName };
      const plain = await repo.createAgent(space, { name: "A", slug: "a" });
      expect(plain.compactAtPct).toBeNull();

      const set = await repo.createAgent(space, { name: "B", slug: "b", compactAtPct: 40 });
      expect(set.compactAtPct).toBe(40);
      expect((await repo.getAgent(space, set.id))?.compactAtPct).toBe(40);

      // A patch that does not name it keeps it; null clears it.
      expect((await repo.updateAgent(space, set.id, { name: "B2" }))?.compactAtPct).toBe(40);
      expect((await repo.updateAgent(space, set.id, { compactAtPct: 100 }))?.compactAtPct).toBe(
        100,
      );
      expect((await repo.updateAgent(space, set.id, { compactAtPct: 1 }))?.compactAtPct).toBe(1);
      expect(
        (await repo.updateAgent(space, set.id, { compactAtPct: null }))?.compactAtPct,
      ).toBeNull();

      // The column's own check, on both backends: the API's validation is not the only guard.
      for (const bad of [0, 101, -1]) {
        const err = await repo.updateAgent(space, set.id, { compactAtPct: bad }).then(
          () => null,
          (e: unknown) => e,
        );
        expect(repo.pgErrorCode(err), String(bad)).toBe("23514");
      }
      expect((await repo.getAgent(space, set.id))?.compactAtPct).toBeNull();
    } finally {
      await t.cleanup();
    }
  },
);
