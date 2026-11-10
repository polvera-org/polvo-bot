// Which agent made each version of a page: the run that deployed it knows its agent, and the
// agent has one thread. Handed to the pages routes so the screens can link to that chat.
import { runs as runsTable, threads as threadsTable, withSpaceDb } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import type { PageMaker } from "@polvo/pages";
import { inArray } from "drizzle-orm";

export async function pageMakers(space: SpaceRef, runIds: string[]): Promise<Map<string, PageMaker>> {
  if (runIds.length === 0) return new Map();
  return withSpaceDb({ spaceId: space.id, schemaName: space.schemaName }, async (db) => {
    const found = await db
      .select({ id: runsTable.id, agentId: runsTable.agentId })
      .from(runsTable)
      .where(inArray(runsTable.id, runIds));
    const agentIds = [...new Set(found.map((r) => r.agentId))];
    const chats =
      agentIds.length === 0
        ? []
        : await db
            .select({ id: threadsTable.id, agentId: threadsTable.agentId })
            .from(threadsTable)
            .where(inArray(threadsTable.agentId, agentIds));
    const threadOf = new Map(chats.map((t) => [t.agentId, t.id]));
    return new Map(found.map((r) => [r.id, { agentId: r.agentId, threadId: threadOf.get(r.agentId) ?? null }]));
  });
}
