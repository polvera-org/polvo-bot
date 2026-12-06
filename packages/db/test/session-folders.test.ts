import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TenantContext, TestSpaces } from "./helpers.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, withSpaceDb, withSpaceTx } from "./helpers.js";
import { createAgent } from "../src/repos/agents.js";
import { createWorkspace } from "../src/repos/workspaces.js";
import {
  createSession,
  getSession,
  getSessionWorkspace,
  listSessionFolders,
  replaceSessionFolders,
  updateSession,
  updateSessionWorkspace,
  upsertSessionWorkspace,
} from "../src/repos/sessions.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

/**
 * Tenant 0036 / space 0012 (workspace composer): a chat segment's own folder pick. Every new
 * column is nullable, so a segment from before keeps today's behaviour (nothing picked).
 */
describe.skipIf(!reachable)("tenant 0036 / space 0012: session folders", () => {
  let t: TestSpaces;
  let ctx: TenantContext;
  const ws: string[] = [];
  let agentId: string;

  beforeAll(async () => {
    t = await openTestDb();
    ctx = (await t.space("folders")).ctx;
    await withSpaceDb(ctx, async (db) => {
      agentId = (await createAgent(db, { name: "Ori", slug: "ori" })).id;
      for (const name of ["api", "web", "docs"])
        ws.push((await createWorkspace(db, { name, sourceKind: "path", sourcePath: `/x/${name}` })).id);
    });
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  const newSession = (): Promise<string> =>
    withSpaceDb(ctx, async (db) => (await createSession(db, { agentId, workspaceId: ws[0]! })).id);

  it("a session starts with nothing picked: no target override, no folder set", async () => {
    const id = await newSession();
    await withSpaceDb(ctx, async (db) => {
      expect(await getSession(db, id)).toMatchObject({ baseBranch: null, foldersPickedAt: null });
      expect(await listSessionFolders(db, id)).toEqual([]);
    });
  });

  it("the primary folder's target branch is set and cleared on the session", async () => {
    const id = await newSession();
    await withSpaceDb(ctx, async (db) => {
      expect((await updateSession(db, id, { baseBranch: "release/1.2" }))?.baseBranch).toBe("release/1.2");
      expect((await updateSession(db, id, { baseBranch: null }))?.baseBranch).toBeNull();
    });
  });

  it("replaces the picked extras in order, with their target branches, and marks the pick", async () => {
    const id = await newSession();
    const before = Date.now();
    await withSpaceTx(ctx, (db) =>
      replaceSessionFolders(db, id, [
        { workspaceId: ws[2]!, baseBranch: "dev" },
        { workspaceId: ws[1]!, baseBranch: null },
      ]),
    );
    await withSpaceDb(ctx, async (db) => {
      const rows = await listSessionFolders(db, id);
      expect(rows.map((r) => [r.workspaceId, r.baseBranch, r.position])).toEqual([
        [ws[2], "dev", 0],
        [ws[1], null, 1],
      ]);
      expect(rows[0]!.sessionId).toBe(id);
      const picked = (await getSession(db, id))?.foldersPickedAt;
      expect(picked).toBeInstanceOf(Date);
      expect(picked!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    });
    // Replaced, not added to.
    await withSpaceTx(ctx, (db) => replaceSessionFolders(db, id, [{ workspaceId: ws[1]!, baseBranch: "main" }]));
    await withSpaceDb(ctx, async (db) => {
      expect((await listSessionFolders(db, id)).map((r) => [r.workspaceId, r.baseBranch])).toEqual([
        [ws[1], "main"],
      ]);
    });
  });

  it("an empty pick is still a pick: no extras, and the agent's folders no longer apply", async () => {
    const id = await newSession();
    await withSpaceTx(ctx, (db) => replaceSessionFolders(db, id, [{ workspaceId: ws[1]!, baseBranch: null }]));
    await withSpaceTx(ctx, (db) => replaceSessionFolders(db, id, []));
    await withSpaceDb(ctx, async (db) => {
      expect(await listSessionFolders(db, id)).toEqual([]);
      expect((await getSession(db, id))?.foldersPickedAt).toBeInstanceOf(Date);
    });
  });

  it("leaves out the session's own primary folder and a folder named twice (first one wins)", async () => {
    const id = await newSession();
    await withSpaceTx(ctx, (db) =>
      replaceSessionFolders(db, id, [
        { workspaceId: ws[0]!, baseBranch: null },
        { workspaceId: ws[1]!, baseBranch: "a" },
        { workspaceId: ws[1]!, baseBranch: "b" },
      ]),
    );
    await withSpaceDb(ctx, async (db) => {
      expect((await listSessionFolders(db, id)).map((r) => [r.workspaceId, r.baseBranch, r.position])).toEqual([
        [ws[1], "a", 0],
      ]);
    });
  });

  it("an unknown folder is refused and the earlier pick stays", async () => {
    const id = await newSession();
    await withSpaceTx(ctx, (db) => replaceSessionFolders(db, id, [{ workspaceId: ws[1]!, baseBranch: null }]));
    await expect(
      withSpaceTx(ctx, (db) =>
        replaceSessionFolders(db, id, [{ workspaceId: "99999999-9999-4999-8999-999999999999", baseBranch: null }]),
      ),
    ).rejects.toThrow();
    await withSpaceDb(ctx, async (db) => {
      expect((await listSessionFolders(db, id)).map((r) => r.workspaceId)).toEqual([ws[1]]);
    });
  });

  it("an extra checkout records the base it was cut from", async () => {
    const id = await newSession();
    await withSpaceDb(ctx, async (db) => {
      const legacy = await upsertSessionWorkspace(db, {
        sessionId: id,
        workspaceId: ws[1]!,
        slug: "x-aaaaaa",
        branch: "agent/x-aaaaaa",
        baseSha: "a".repeat(40),
        checkoutPath: "/c/x",
      });
      expect(legacy.baseBranch).toBeNull();
      const cut = await upsertSessionWorkspace(db, {
        sessionId: id,
        workspaceId: ws[2]!,
        slug: "y-bbbbbb",
        branch: "agent/y-bbbbbb",
        baseSha: "b".repeat(40),
        checkoutPath: "/c/y",
        baseBranch: "release/1.2",
      });
      expect(cut.baseBranch).toBe("release/1.2");
      await updateSessionWorkspace(db, id, ws[1]!, { baseBranch: "dev" });
      expect((await getSessionWorkspace(db, id, ws[1]!))?.baseBranch).toBe("dev");
    });
  });
});
