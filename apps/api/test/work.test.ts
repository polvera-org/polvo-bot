// The Work strip and the network log over HTTP (agent-computer design 8.5, 10): a chat's rows as the
// work watcher recorded them, its children's after; a run's hosts; the space's hosts for the last
// days (7 by default, 30 at most), refused ones only on request. Reads, open to a member.
import {
  addMember,
  addRunEgress,
  createAgent,
  createRun,
  createWorkspace,
  ensureCurrentSegment,
  getOrCreateDefaultThread,
  upsertSessionWork,
  withLandlordDb,
  withSpaceDb,
} from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { runEgressListSchema, sessionWorkListSchema, spaceEgressListSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const NONE = "00000000-0000-4000-8000-000000000000";
const sha = (c: string) => c.repeat(40);

describe.skipIf(!reachable)("work and egress routes", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let userId: string;
  let ref: SpaceRef;
  let threadId: string;
  let runId: string;
  let sessionId: string;
  let folderId: string;

  const call = (url: string) => w.call("GET", url, { cookie, space });
  const tenant = () => ({ spaceId: ref.id, schemaName: ref.schemaName });

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    userId = s.userId;
    ref = await w.spaceRef(space);
    ({ threadId, runId, sessionId, folderId } = await withSpaceDb(tenant(), async (db) => {
      const agent = await createAgent(db, { name: "Worker", slug: "worker" });
      const thread = await getOrCreateDefaultThread(db, agent.id);
      const session = await ensureCurrentSegment(db, thread.id);
      const folder = await createWorkspace(db, {
        name: "app",
        sourceKind: "path",
        sourcePath: "/x",
        remoteUrl: "https://github.com/acme/app.git",
      });
      const other = await createWorkspace(db, { name: "docs", sourceKind: "path", sourcePath: "/y" });
      await upsertSessionWork(db, session.id, folder.id, {
        remoteBranch: "feature/login",
        remoteSha: sha("b"),
        tipSha: sha("c"),
        unpushed: 1,
        prNumber: 42,
        prUrl: "https://github.com/acme/app/pull/42",
        prState: "open",
        prDraft: true,
        prTitle: "Fix login",
        prBase: "main",
        checksState: "passing",
        seenAt: new Date(),
      });
      // Nothing pushed, nothing to push: not on the strip.
      await upsertSessionWork(db, session.id, other.id, {});
      const created = await createRun(db, { sessionId: session.id, agentId: agent.id, harness: "fake" });
      if (!created.ok) throw new Error("no run");
      const now = new Date();
      const old = new Date(Date.now() - 10 * 24 * 60 * 60_000);
      await addRunEgress(db, [
        { runId: created.run.id, host: "registry.npmjs.org", port: 443, allowed: true, reason: null, connects: 9, firstAt: now, lastAt: now },
        { runId: created.run.id, host: "10.0.0.5", port: 443, allowed: false, reason: "private_address", connects: 2, firstAt: now, lastAt: now },
        { runId: created.run.id, host: "old.example", port: 443, allowed: true, reason: null, connects: 1, firstAt: old, lastAt: old },
      ]);
      return { threadId: thread.id, runId: created.run.id, sessionId: session.id, folderId: folder.id };
    }));
  });
  afterAll(async () => {
    await w?.close();
  });

  it("lists the chat's work rows with the folder's name, the pull request and the flags", async () => {
    const r = await call(`/api/threads/${threadId}/work`);
    expect(r.statusCode).toBe(200);
    const { items } = sessionWorkListSchema.parse(r.json());
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      threadId,
      workspaceName: "app",
      remoteBranch: "feature/login",
      unpushed: 1,
      outsidePrefix: true,
      pr: { number: 42, state: "open", draft: true, title: "Fix login", base: "main" },
      checks: { state: "passing", url: null },
      rewrittenAt: null,
    });
    expect((await call(`/api/threads/${NONE}/work`)).statusCode).toBe(404);
  });

  it("refuses a work diff for a folder that is not the chat's, or without one named", async () => {
    // The row exists, but the session is not on that folder: nothing to read from a mirror.
    expect((await call(`/api/sessions/${sessionId}/work/diff?workspaceId=${folderId}`)).statusCode).toBe(404);
    expect((await call(`/api/sessions/${NONE}/work/diff?workspaceId=${folderId}`)).statusCode).toBe(404);
    expect((await call(`/api/sessions/${sessionId}/work/diff`)).statusCode).toBe(400);
  });

  it("lists a run's hosts, most connections first", async () => {
    const r = await call(`/api/runs/${runId}/egress`);
    expect(r.statusCode).toBe(200);
    const { items } = runEgressListSchema.parse(r.json());
    expect(items.map((e) => [e.host, e.allowed, e.reason])).toEqual([
      ["registry.npmjs.org", true, null],
      ["10.0.0.5", false, "private_address"],
      ["old.example", true, null],
    ]);
    expect((await call(`/api/runs/${NONE}/egress`)).statusCode).toBe(404);
  });

  it("lists the space's hosts for the last 7 days by default, refused only on request, 30 days at most", async () => {
    const week = spaceEgressListSchema.parse((await call("/api/space/egress")).json()).items;
    expect(week.map((e) => e.host)).toEqual(["registry.npmjs.org", "10.0.0.5"]);
    expect(week[0]).toMatchObject({ connects: 9, runs: 1 });
    const fortnight = spaceEgressListSchema.parse((await call("/api/space/egress?days=14")).json()).items;
    expect(fortnight.map((e) => e.host)).toContain("old.example");
    const refused = spaceEgressListSchema.parse((await call("/api/space/egress?refused=true")).json()).items;
    expect(refused.map((e) => e.host)).toEqual(["10.0.0.5"]);
    expect((await call("/api/space/egress?days=31")).statusCode).toBe(400);
    expect((await call("/api/space/egress?days=0")).statusCode).toBe(400);
  });

  it("is open to a plain member of the space", async () => {
    await withLandlordDb((db) => addMember(db, { spaceId: space, userId, role: "member" }));
    try {
      expect((await call(`/api/threads/${threadId}/work`)).statusCode).toBe(200);
      expect((await call("/api/space/egress")).statusCode).toBe(200);
    } finally {
      await withLandlordDb((db) => addMember(db, { spaceId: space, userId, role: "owner" }));
    }
  });
});
