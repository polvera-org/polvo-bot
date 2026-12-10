import { afterAll, beforeAll, describe, expect, it } from "vitest";

// `shared` does not import `db`, and `db` has no dependency on `shared`: read the source.
import * as shared from "../../shared/src/work.js";
import { EGRESS_REFUSALS, WORK_CHECKS_STATES, WORK_PR_STATES } from "../src/index.js";
import type { RunEgressCount, Session, Workspace } from "../src/index.js";
import type { TenantContext } from "./helpers.js";
import { openTestDb, postgresReachable, SKIP_MESSAGE, withSpaceDb } from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import { sql } from "../src/sql.js";
import { createAgent } from "../src/repos/agents.js";
import {
  addRunEgress,
  deleteRunEgressBefore,
  listRunEgress,
  listSpaceEgress,
} from "../src/repos/egress.js";
import { createRun } from "../src/repos/runs.js";
import { createSession, updateSession, upsertSessionWorkspace } from "../src/repos/sessions.js";
import {
  getSessionWork,
  listActiveSessionWorkOnPr,
  listDueSessionWork,
  listSessionWork,
  markSessionWorkTried,
  upsertSessionWork,
} from "../src/repos/work.js";
import { createWorkspace } from "../src/repos/workspaces.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

describe("agent computer closed sets match @polvo/shared", () => {
  it("has the same values in both packages", () => {
    expect([...WORK_PR_STATES]).toEqual([...shared.WORK_PR_STATES]);
    expect([...WORK_CHECKS_STATES]).toEqual([...shared.WORK_CHECKS_STATES]);
    expect([...EGRESS_REFUSALS]).toEqual([...shared.EGRESS_REFUSALS]);
  });
});

describe.skipIf(!reachable)("session_work and run_egress (tenant 0017)", () => {
  let t: TestSpaces;
  let S: TenantContext;
  let agentId: string;
  let folder: Workspace;
  let session: Session;

  /** A run on a fresh session (one live run per session). */
  const newRun = async (): Promise<string> =>
    withSpaceDb(S, async (db) => {
      const s = await createSession(db, { agentId });
      const created = await createRun(db, { sessionId: s.id, agentId, harness: "fake" });
      if (!created.ok) throw new Error("not created");
      return created.run.id;
    });

  const count = (o: Partial<RunEgressCount> & { runId: string }): RunEgressCount => ({
    host: "github.com",
    port: 443,
    allowed: true,
    reason: null,
    connects: 1,
    firstAt: new Date("2026-11-22T10:00:00Z"),
    lastAt: new Date("2026-11-22T10:00:00Z"),
    ...o,
  });

  beforeAll(async () => {
    t = await openTestDb({ max: 4 });
    S = (await t.space("cmp")).ctx;
    [agentId, folder, session] = await withSpaceDb(S, async (db) => {
      const agent = await createAgent(db, { name: "Ada", slug: "ada" });
      return [
        agent.id,
        await createWorkspace(db, { name: "api", sourceKind: "path", sourcePath: "/x" }),
        await createSession(db, { agentId: agent.id }),
      ] as const;
    });
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it("creates a work row with defaults, then updates only the named columns", async () => {
    const first = await withSpaceDb(S, (db) =>
      upsertSessionWork(db, session.id, folder.id, { remoteBranch: "polvo/x", unpushed: 2 }),
    );
    expect(first).toMatchObject({
      remoteBranch: "polvo/x",
      unpushed: 2,
      prNumber: null,
      prDraft: false,
      checksState: "unknown",
      rewrittenAt: null,
    });
    const next = await withSpaceDb(S, (db) =>
      upsertSessionWork(db, session.id, folder.id, {
        prNumber: 42,
        prState: "open",
        prDraft: true,
        checksState: "passing",
      }),
    );
    expect(next).toMatchObject({
      remoteBranch: "polvo/x",
      unpushed: 2,
      prNumber: 42,
      prDraft: true,
    });
    expect(await withSpaceDb(S, (db) => getSessionWork(db, session.id, folder.id))).toMatchObject({
      prState: "open",
      checksState: "passing",
    });
    expect(await withSpaceDb(S, (db) => listSessionWork(db, [session.id]))).toHaveLength(1);
    expect(await withSpaceDb(S, (db) => listSessionWork(db, []))).toEqual([]);
  });

  it("lists pushed rows with no pull request or an open one, not read lately, oldest read first", async () => {
    const at = new Date("2026-11-22T10:00:00Z");
    const ids = await withSpaceDb(S, async (db) => {
      // Chats whose default folder is `folder`, on a branch: the folders the watcher reads.
      const mk = async () => {
        const s = await createSession(db, { agentId, workspaceId: folder.id });
        await updateSession(db, s.id, { branch: "agent/x" });
        return s.id;
      };
      const [never, old, fresh, merged, local] = [
        await mk(),
        await mk(),
        await mk(),
        await mk(),
        await mk(),
      ];
      await upsertSessionWork(db, never, folder.id, { remoteBranch: "polvo/a" });
      await upsertSessionWork(db, old, folder.id, {
        remoteBranch: "polvo/b",
        prNumber: 1,
        prState: "open",
        seenAt: new Date(at.getTime() - 120_000),
      });
      await upsertSessionWork(db, fresh, folder.id, { remoteBranch: "polvo/c", seenAt: at });
      await upsertSessionWork(db, merged, folder.id, {
        remoteBranch: "polvo/d",
        prNumber: 2,
        prState: "merged",
      });
      await upsertSessionWork(db, local, folder.id, { unpushed: 3 });
      return { never, old };
    });
    const due = await withSpaceDb(S, (db) =>
      listDueSessionWork(db, { triedBefore: new Date(at.getTime() - 60_000), limit: 10 }),
    );
    const mine = due.filter((r) => r.sessionId === ids.never || r.sessionId === ids.old);
    expect(mine.map((r) => r.sessionId)).toEqual([ids.never, ids.old]);
    expect(due.map((r) => r.remoteBranch)).not.toContain("polvo/c");
    expect(due.map((r) => r.remoteBranch)).not.toContain("polvo/d");
    expect(due.every((r) => r.remoteBranch !== null)).toBe(true);
  });

  it("lists a row with an ended pull request while it still counts commits not pushed (#222)", async () => {
    const at = new Date("2026-11-22T10:00:00Z");
    const ids = await withSpaceDb(S, async (db) => {
      const mk = async () => {
        const s = await createSession(db, { agentId, workspaceId: folder.id });
        await updateSession(db, s.id, { branch: "agent/x" });
        return s.id;
      };
      const [stale, healed, closed] = [await mk(), await mk(), await mk()];
      // Its count was taken against an earlier, merged pull request's head: read it again.
      await upsertSessionWork(db, stale, folder.id, {
        remoteBranch: "polvo/old",
        prNumber: 5,
        prState: "merged",
        unpushed: 132,
      });
      // Nothing left to push: its pull request ended, nothing more to read.
      await upsertSessionWork(db, healed, folder.id, {
        remoteBranch: "polvo/old",
        prNumber: 6,
        prState: "merged",
        unpushed: 0,
      });
      await upsertSessionWork(db, closed, folder.id, {
        remoteBranch: "polvo/shut",
        prNumber: 7,
        prState: "closed",
        unpushed: 1,
      });
      return { stale, healed, closed };
    });
    const due = await withSpaceDb(S, (db) =>
      listDueSessionWork(db, { triedBefore: new Date(at.getTime() - 60_000), limit: 100 }),
    );
    const sessions = due.map((r) => r.sessionId);
    expect(sessions).toContain(ids.stale);
    expect(sessions).toContain(ids.closed);
    expect(sessions).not.toContain(ids.healed);
  });

  it("does not list a row of a folder its chat no longer has: it would come first every round (#344)", async () => {
    const at = new Date("2026-11-22T10:00:00Z");
    const ids = await withSpaceDb(S, async (db) => {
      const other = await createWorkspace(db, {
        name: "web",
        sourceKind: "path",
        sourcePath: "/y",
      });
      // A chat with no folder at all, a chat whose default folder is another one, a chat whose
      // default folder has no branch: none has `folder`. A chat with `folder` as an extra one does.
      const bare = (await createSession(db, { agentId })).id;
      const moved = (await createSession(db, { agentId, workspaceId: other.id })).id;
      await updateSession(db, moved, { branch: "agent/y" });
      const unbranched = (await createSession(db, { agentId, workspaceId: folder.id })).id;
      const extra = (await createSession(db, { agentId, workspaceId: other.id })).id;
      await upsertSessionWorkspace(db, {
        sessionId: extra,
        workspaceId: folder.id,
        slug: "x",
        branch: "agent/x",
        baseSha: "a".repeat(40),
        checkoutPath: "/c",
      });
      for (const id of [bare, moved, unbranched, extra])
        await upsertSessionWork(db, id, folder.id, {
          remoteBranch: "polvo/z",
          prState: "open",
          prNumber: 3,
        });
      return { bare, moved, unbranched, extra };
    });
    const due = await withSpaceDb(S, (db) =>
      listDueSessionWork(db, { triedBefore: new Date(at.getTime() - 60_000), limit: 100 }),
    );
    const sessions = due.map((r) => r.sessionId);
    expect(sessions).toContain(ids.extra);
    expect(sessions).not.toContain(ids.bare);
    expect(sessions).not.toContain(ids.moved);
    expect(sessions).not.toContain(ids.unbranched);
  });

  it("lists the chats with a live run on a pull request or its head branch, in that repo only (#456)", async () => {
    const got = await withSpaceDb(S, async (db) => {
      const repoA = await createWorkspace(db, { name: "ra", sourceKind: "clone", cloneUrl: "https://github.com/Acme/Widgets.git" });
      const repoB = await createWorkspace(db, { name: "rb", sourceKind: "clone", cloneUrl: "https://github.com/acme/other.git" });
      const mk = async (ws: Workspace, work: Parameters<typeof upsertSessionWork>[3], run: "live" | "done" | "none") => {
        const s = await createSession(db, { agentId, workspaceId: ws.id });
        await upsertSessionWork(db, s.id, ws.id, work);
        if (run !== "none") {
          const c = await createRun(db, { sessionId: s.id, agentId, harness: "fake" });
          if (!c.ok) throw new Error("not created");
          if (run === "done") await db.run(sql`UPDATE runs SET status = 'succeeded' WHERE id = ${c.run.id}`);
        }
        return s.id;
      };
      const byPr = await mk(repoA, { prNumber: 77, prState: "open" }, "live");
      const byBranch = await mk(repoA, { remoteBranch: "agent/feat" }, "live");
      const gitlab = await createWorkspace(db, { name: "rg", sourceKind: "clone", cloneUrl: "https://gitlab.com/acme/widgets.git" });
      const local = await createWorkspace(db, { name: "rl", sourceKind: "path", sourcePath: "/acme/widgets" });
      await mk(gitlab, { prNumber: 77, prState: "open" }, "live");
      await mk(local, { prNumber: 77, prState: "open" }, "live");
      await mk(repoA, { prNumber: 77, prState: "open" }, "done");
      await mk(repoA, { prNumber: 77, prState: "open" }, "none");
      await mk(repoA, { prNumber: 77, prState: "merged" }, "live");
      await mk(repoA, { prNumber: 78, remoteBranch: "agent/else" }, "live");
      await mk(repoB, { prNumber: 77, remoteBranch: "agent/feat" }, "live");
      const rows = await listActiveSessionWorkOnPr(db, { repo: "acme/widgets", prNumber: 77, headRef: "agent/feat" });
      return { rows, byPr, byBranch };
    });
    expect(got.rows.map((r) => r.sessionId).sort()).toEqual([got.byPr, got.byBranch].sort());
    expect(got.rows.every((r) => r.runId.length > 0)).toBe(true);
  });

  it("lists by the last try, not the last read: a row tried lately waits its turn, its last read kept (#344)", async () => {
    const at = new Date("2026-11-22T10:00:00Z");
    const ids = await withSpaceDb(S, async (db) => {
      const mk = async () => {
        const s = await createSession(db, { agentId, workspaceId: folder.id });
        await updateSession(db, s.id, { branch: "agent/x" });
        return s.id;
      };
      const [failing, stale] = [await mk(), await mk()];
      // Never read, tried just now (its read failed).
      await upsertSessionWork(db, failing, folder.id, { remoteBranch: "polvo/f", prState: "open" });
      await markSessionWorkTried(db, failing, folder.id, at);
      // Read, and so tried, two minutes before.
      await upsertSessionWork(db, stale, folder.id, {
        remoteBranch: "polvo/s",
        seenAt: new Date(at.getTime() - 120_000),
      });
      // A try at a folder with no row writes none.
      const none = await createWorkspace(db, { name: "none", sourceKind: "path", sourcePath: "/n" });
      await markSessionWorkTried(db, failing, none.id, at);
      expect(await getSessionWork(db, failing, none.id)).toBeNull();
      return { failing, stale };
    });
    const mine = (rows: { sessionId: string }[]) =>
      rows.map((r) => r.sessionId).filter((s) => s === ids.failing || s === ids.stale);
    const due = await withSpaceDb(S, (db) =>
      listDueSessionWork(db, { triedBefore: new Date(at.getTime() - 60_000), limit: 100 }),
    );
    expect(mine(due)).toEqual([ids.stale]);
    expect(await withSpaceDb(S, (db) => getSessionWork(db, ids.failing, folder.id))).toMatchObject({
      seenAt: null,
      triedAt: at,
    });
    // Once its try is old enough it is due again, after the rows tried before it.
    const later = await withSpaceDb(S, (db) =>
      listDueSessionWork(db, { triedBefore: at, limit: 100 }),
    );
    expect(mine(later)).toEqual([ids.stale, ids.failing]);
    // A read stamps both.
    const read = await withSpaceDb(S, (db) =>
      upsertSessionWork(db, ids.failing, folder.id, { seenAt: new Date(at.getTime() + 1000) }),
    );
    expect(read.triedAt).toEqual(read.seenAt);
  });

  it("refuses values outside the closed sets", async () => {
    await expect(
      withSpaceDb(S, (db) => upsertSessionWork(db, session.id, folder.id, { unpushed: -1 })),
    ).rejects.toThrow();
    await expect(
      withSpaceDb(S, (db) => upsertSessionWork(db, session.id, folder.id, { prState: "draft" })),
    ).rejects.toThrow();
    await expect(
      withSpaceDb(S, (db) => upsertSessionWork(db, session.id, folder.id, { prNumber: 0 })),
    ).rejects.toThrow();
  });

  it("adds egress counts, lower-cases hosts and widens the times", async () => {
    const runId = await newRun();
    await withSpaceDb(S, (db) =>
      addRunEgress(db, [
        count({ runId, host: "GitHub.com", connects: 3 }),
        count({ runId, host: "10.0.0.5", allowed: false, reason: "private_address" }),
      ]),
    );
    await withSpaceDb(S, (db) =>
      addRunEgress(db, [
        count({
          runId,
          connects: 2,
          firstAt: new Date("2026-11-22T09:00:00Z"),
          lastAt: new Date("2026-11-22T11:00:00Z"),
        }),
      ]),
    );
    const rows = await withSpaceDb(S, (db) => listRunEgress(db, runId));
    expect(rows.map((r) => [r.host, r.allowed, r.reason, r.connects])).toEqual([
      ["github.com", true, null, 5],
      ["10.0.0.5", false, "private_address", 1],
    ]);
    expect(rows[0]!.firstAt.toISOString()).toBe("2026-11-22T09:00:00.000Z");
    expect(rows[0]!.lastAt.toISOString()).toBe("2026-11-22T11:00:00.000Z");
  });

  it("refuses a refusal without a reason and an allowed row with one", async () => {
    const runId = await newRun();
    await expect(
      withSpaceDb(S, (db) => addRunEgress(db, [count({ runId, allowed: false, reason: null })])),
    ).rejects.toThrow();
    await expect(
      withSpaceDb(S, (db) => addRunEgress(db, [count({ runId, allowed: true, reason: "port" })])),
    ).rejects.toThrow();
  });

  it("sums the space's hosts across runs, filters refusals, and sweeps old rows", async () => {
    const [a, b] = [await newRun(), await newRun()];
    const at = new Date("2026-11-21T00:00:00Z");
    const old = new Date("2026-10-01T00:00:00Z");
    await withSpaceDb(S, (db) =>
      addRunEgress(db, [
        count({ runId: a, host: "registry.npmjs.org", connects: 4, firstAt: at, lastAt: at }),
        count({ runId: b, host: "registry.npmjs.org", connects: 6, firstAt: at, lastAt: at }),
        count({
          runId: b,
          host: "nas.local",
          allowed: false,
          reason: "local_name",
          firstAt: at,
          lastAt: at,
        }),
        count({ runId: b, host: "old.example", firstAt: old, lastAt: old }),
      ]),
    );
    const since = new Date("2026-11-15T00:00:00Z");
    const all = await withSpaceDb(S, (db) => listSpaceEgress(db, { since }));
    expect(all.find((r) => r.host === "registry.npmjs.org")).toMatchObject({
      connects: 10,
      runs: 2,
    });
    expect(all.some((r) => r.host === "old.example")).toBe(false);
    const refused = await withSpaceDb(S, (db) => listSpaceEgress(db, { since, refusedOnly: true }));
    expect(refused.every((r) => !r.allowed)).toBe(true);
    expect(refused.map((r) => [r.host, r.reason])).toContainEqual(["nas.local", "local_name"]);
    expect(await withSpaceDb(S, (db) => deleteRunEgressBefore(db, since))).toBe(1);
  });
});
