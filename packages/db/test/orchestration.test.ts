import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// `shared` does not import `db`, and `db` has no dependency on `shared`: read the source.
import * as shared from "../../shared/src/orchestration.js";
import {
  CHECK_RESULTS,
  CHILD_KINDS,
  CHILD_STATES,
  REVIEW_KINDS,
  REVIEW_STATES,
  THREAD_ORIGINS,
  isUniqueViolation,
  pgErrorCode,
  schemaNameForSpace,
} from "../src/index.js";
import {
  dropSpaceSchema,
  migrateLandlord,
  migrateTenant,
  TENANT_MIGRATIONS,
} from "../src/pg/migrate.js";
import { sql } from "../src/sql.js";
import { pgDb } from "../src/pg/db.js";
import type { Agent, Child, Thread } from "../src/index.js";
import type { TenantContext } from "./helpers.js";
import {
  openTestDb,
  postgresReachable,
  SKIP_MESSAGE,
  BASE_URL,
  withSpaceDb,
  pgOnly,
} from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import { createAgent, updateAgent } from "../src/repos/agents.js";
import { bindChannel } from "../src/repos/channels.js";
import {
  childCost,
  countLiveChildren,
  createChild,
  listOrphanChildThreads,
  getChild,
  getChildByThread,
  listChildren,
  listChildrenInStates,
  listLeadThreadIds,
  listLeadsWithOpenChildren,
  listUndeliveredChildren,
  markChildrenDelivered,
  setChildState,
  storeChildReport,
} from "../src/repos/orchestration.js";
import {
  countOpenReviewItems,
  createReviewItem,
  getLiveReviewItem,
  getReviewItem,
  listReviewItems,
  setReviewState,
} from "../src/repos/review.js";
import { checkpointRunUsage, createRun, finishRun } from "../src/repos/runs.js";
import { getSpaceSettings, updateSpaceSettings } from "../src/repos/settings.js";
import {
  archiveAgentThreads,
  countOtherThreads,
  createThread,
  ensureCurrentSegment,
  getDefaultThread,
  getOrCreateAgentThread,
  getOrCreateDefaultThread,
  getThread,
  getThreadByAgent,
  getThreadByOriginKey,
  latestChannelBindingOfThread,
  listAgentThreads,
  listThreads,
  recordThreadActivity,
  setThreadArchived,
} from "../src/repos/threads.js";
import { createWorkspace, updateWorkspace } from "../src/repos/workspaces.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

const GRANTS = { tools: ["spawn"], credentials: [] as string[] };

/** The Postgres error code a promise rejects with. */
const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).not.toBeNull();
  return pgErrorCode(err);
};

describe("closed sets match @polvo/shared", () => {
  it("has the same values in both packages", () => {
    expect([...THREAD_ORIGINS]).toEqual([...shared.THREAD_ORIGINS]);
    expect([...CHILD_KINDS]).toEqual([...shared.CHILD_KINDS]);
    expect([...CHILD_STATES]).toEqual([...shared.CHILD_STATES]);
    expect([...CHECK_RESULTS]).toEqual([...shared.CHECK_RESULTS]);
    expect([...REVIEW_KINDS]).toEqual([...shared.REVIEW_KINDS]);
    expect([...REVIEW_STATES]).toEqual([...shared.REVIEW_STATES]);
  });
});

describe.skipIf(!reachable)("orchestration: many chats per agent", () => {
  let t: TestSpaces;
  let S: TenantContext;
  let ada: Agent;
  let bob: Agent;

  beforeAll(async () => {
    t = await openTestDb({ max: 6 });
    S = (await t.space("chats")).ctx;
    [ada, bob] = await withSpaceDb(S, async (db) => [
      await createAgent(db, { name: "Ada", slug: "ada" }),
      await createAgent(db, { name: "Bob", slug: "bob" }),
    ]);
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it("one default chat per agent, even under concurrency; the old name is the same function", async () => {
    expect(getOrCreateAgentThread).toBe(getOrCreateDefaultThread);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => withSpaceDb(S, (db) => getOrCreateDefaultThread(db, ada.id))),
    );
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results[0]).toMatchObject({ isDefault: true, origin: "owner", title: "Ada" });
    const again = await withSpaceDb(S, (db) => getThreadByAgent(db, ada.id));
    expect(again?.id).toBe(results[0]!.id);
    expect((await withSpaceDb(S, (db) => getDefaultThread(db, ada.id)))?.id).toBe(results[0]!.id);
  });

  it("refuses a second default chat for one agent", async () => {
    await withSpaceDb(S, (db) => getOrCreateDefaultThread(db, ada.id));
    const code = await codeOf(
      withSpaceDb(S, (db) =>
        db.run(
          sql`insert into threads (id, kind, agent_id, is_default) values (${randomUUID()}, 'agent', ${ada.id}, true)`,
        ),
      ),
    );
    expect(code).toBe("23505");
  });

  it("allows more chats for the same agent, and getThreadByAgent still means the default one", async () => {
    const def = await withSpaceDb(S, (db) => getOrCreateDefaultThread(db, ada.id));
    const a = await withSpaceDb(S, (db) =>
      createThread(db, { agentId: ada.id, origin: "owner", title: "Plan" }),
    );
    const b = await withSpaceDb(S, (db) => createThread(db, { agentId: ada.id, origin: "owner" }));
    expect(a).toMatchObject({
      isDefault: false,
      origin: "owner",
      title: "Plan",
      parentThreadId: null,
    });
    expect(b.title).toBe("");
    expect((await withSpaceDb(S, (db) => getThreadByAgent(db, ada.id)))?.id).toBe(def.id);
  });

  it("a channel key names one chat", async () => {
    const key = `slack:C1:${randomUUID()}`;
    const c = await withSpaceDb(S, (db) =>
      createThread(db, { agentId: bob.id, origin: "channel", originKey: key, title: "From Slack" }),
    );
    expect((await withSpaceDb(S, (db) => getThreadByOriginKey(db, key)))?.id).toBe(c.id);
    expect(await withSpaceDb(S, (db) => getThreadByOriginKey(db, "slack:nope"))).toBeNull();
    const err = await withSpaceDb(S, (db) =>
      createThread(db, { agentId: ada.id, origin: "channel", originKey: key }),
    ).catch((e: unknown) => e);
    expect(isUniqueViolation(err)).toBe(true);
  });

  it("checks reject a chat whose origin does not match its columns", async () => {
    const lead = await withSpaceDb(S, (db) => getOrCreateDefaultThread(db, ada.id));
    // A child without a lead, and a lead on an owner chat.
    expect(
      await codeOf(withSpaceDb(S, (db) => createThread(db, { agentId: bob.id, origin: "child" }))),
    ).toBe("23514");
    expect(
      await codeOf(
        withSpaceDb(S, (db) =>
          createThread(db, { agentId: bob.id, origin: "owner", parentThreadId: lead.id }),
        ),
      ),
    ).toBe("23514");
    // A channel chat without a key, and a key on an owner chat.
    expect(
      await codeOf(
        withSpaceDb(S, (db) => createThread(db, { agentId: bob.id, origin: "channel" })),
      ),
    ).toBe("23514");
    expect(
      await codeOf(
        withSpaceDb(S, (db) =>
          createThread(db, { agentId: bob.id, origin: "owner", originKey: "k" }),
        ),
      ),
    ).toBe("23514");
    // A default chat cannot be a child.
    expect(
      await codeOf(
        withSpaceDb(S, (db) =>
          db.run(
            sql`insert into threads (id, kind, agent_id, is_default, origin, parent_thread_id) values (${randomUUID()}, 'agent', ${bob.id}, true, 'child', ${lead.id})`,
          ),
        ),
      ),
    ).toBe("23514");
    // An origin outside the set.
    expect(
      await codeOf(
        withSpaceDb(S, (db) =>
          db.run(
            sql`insert into threads (id, kind, agent_id, origin) values (${randomUUID()}, 'agent', ${bob.id}, 'slack')`,
          ),
        ),
      ),
    ).toBe("23514");
  });

  it("lists, counts and archives one agent's chats", async () => {
    const T = (await t.space("list")).ctx;
    const cy = await withSpaceDb(T, (db) => createAgent(db, { name: "Cy", slug: "cy" }));
    const def = await withSpaceDb(T, (db) => getOrCreateDefaultThread(db, cy.id));
    const others: Thread[] = [];
    for (let i = 0; i < 7; i++) {
      const c = await withSpaceDb(T, (db) =>
        createThread(db, { agentId: cy.id, origin: "owner", title: `c${i}` }),
      );
      // Timestamps come from the app clock (milliseconds): keep each activity distinct.
      await new Promise((r) => setTimeout(r, 2));
      await withSpaceDb(T, (db) => recordThreadActivity(db, c.id, {}));
      others.push(c);
    }
    const child = await withSpaceDb(T, (db) =>
      createThread(db, { agentId: cy.id, origin: "child", parentThreadId: def.id }),
    );
    await withSpaceDb(T, (db) => setThreadArchived(db, others[0]!.id, true));

    expect(await withSpaceDb(T, (db) => countOtherThreads(db, cy.id))).toBe(6);

    const live = await withSpaceDb(T, (db) => listAgentThreads(db, cy.id));
    expect(live.map((x) => x.id)).not.toContain(child.id);
    expect(live.map((x) => x.id)).not.toContain(others[0]!.id);
    expect(live).toHaveLength(7); // default + 6 live others
    expect(live[0]!.id).toBe(others[6]!.id); // newest activity first
    const withChildren = await withSpaceDb(T, (db) =>
      listAgentThreads(db, cy.id, { children: true }),
    );
    expect(withChildren.map((x) => x.id)).toContain(child.id);
    const archived = await withSpaceDb(T, (db) => listAgentThreads(db, cy.id, { archived: true }));
    expect(archived.map((x) => x.id)).toEqual([others[0]!.id]);

    const page1 = await withSpaceDb(T, (db) => listAgentThreads(db, cy.id, { limit: 3 }));
    const last = page1.at(-1)!;
    const page2 = await withSpaceDb(T, (db) =>
      listAgentThreads(db, cy.id, { before: { lastActivityAt: last.lastActivityAt, id: last.id } }),
    );
    expect([...page1, ...page2].map((x) => x.id)).toEqual(live.map((x) => x.id));

    // The sidebar: the default chat and the five newest other live chats, never children.
    const sidebar = (await withSpaceDb(T, (db) => listThreads(db))).map((x) => x.thread.id);
    expect(sidebar).toContain(def.id);
    expect(sidebar).not.toContain(child.id);
    expect(sidebar.filter((id) => others.some((o) => o.id === id))).toEqual(
      others
        .slice(2)
        .reverse()
        .map((o) => o.id),
    );
    // `all` lists every thread (recovery).
    const all = (
      await withSpaceDb(T, (db) => listThreads(db, { all: true, includeArchived: true }))
    ).map((x) => x.thread.id);
    expect(all).toHaveLength(9);

    expect(await withSpaceDb(T, (db) => archiveAgentThreads(db, cy.id))).toBe(8);
    expect(await withSpaceDb(T, (db) => archiveAgentThreads(db, cy.id))).toBe(0);
    expect((await withSpaceDb(T, (db) => getThread(db, def.id)))!.archivedAt).not.toBeNull();
  });

  it("finds the newest channel binding of any segment of a chat", async () => {
    const chat = await withSpaceDb(S, (db) =>
      createThread(db, {
        agentId: bob.id,
        origin: "channel",
        originKey: `slack:C2:${randomUUID()}`,
      }),
    );
    expect(await withSpaceDb(S, (db) => latestChannelBindingOfThread(db, chat.id))).toBeNull();
    const seg = await withSpaceDb(S, (db) => ensureCurrentSegment(db, chat.id));
    await withSpaceDb(S, (db) =>
      bindChannel(db, { channelId: "slack", conversationKey: "C2:1", sessionId: seg.id }),
    );
    await new Promise((r) => setTimeout(r, 5));
    await withSpaceDb(S, (db) =>
      bindChannel(db, {
        channelId: "slack",
        conversationKey: "C2:2",
        sessionId: seg.id,
        placeId: "C2",
      }),
    );
    const b = await withSpaceDb(S, (db) => latestChannelBindingOfThread(db, chat.id));
    expect(b).toMatchObject({ conversationKey: "C2:2", placeId: "C2" });
  });

  it("new fields: an agent may lead, a folder has a check command, the space has limits", async () => {
    expect(ada.canLead).toBe(false);
    const lead = await withSpaceDb(S, (db) =>
      createAgent(db, { name: "Lead", slug: "lead", canLead: true }),
    );
    expect(lead.canLead).toBe(true);
    expect(
      (await withSpaceDb(S, (db) => updateAgent(db, lead.id, { canLead: false })))!.canLead,
    ).toBe(false);

    const w = await withSpaceDb(S, (db) =>
      createWorkspace(db, { name: "api", sourceKind: "path", sourcePath: "/x" }),
    );
    expect(w.checkCommand).toBeNull();
    const w2 = await withSpaceDb(S, (db) =>
      updateWorkspace(db, w.id, { checkCommand: "pnpm test" }),
    );
    expect(w2!.checkCommand).toBe("pnpm test");
    // "Open pull requests without asking": off by default, kept on, and left alone by other fields.
    expect(w.openPrsUnasked).toBe(false);
    const on = await withSpaceDb(S, (db) => updateWorkspace(db, w.id, { openPrsUnasked: true }));
    expect(on!.openPrsUnasked).toBe(true);
    const renamed = await withSpaceDb(S, (db) => updateWorkspace(db, w.id, { name: "api-2" }));
    expect(renamed).toMatchObject({ openPrsUnasked: true, checkCommand: "pnpm test" });
    const off = await withSpaceDb(S, (db) => updateWorkspace(db, w.id, { openPrsUnasked: false }));
    expect(off!.openPrsUnasked).toBe(false);

    expect(await withSpaceDb(S, getSpaceSettings)).toMatchObject({
      mergeMaxLines: 1000,
      mergeMaxFiles: 25,
      mergeMaxConflictFiles: 5,
      maxChildren: 5,
    });
    expect(await withSpaceDb(S, (db) => updateSpaceSettings(db, { maxChildren: 0 }))).toMatchObject(
      {
        maxChildren: 0,
        mergeMaxLines: 1000,
      },
    );
    expect(
      await codeOf(withSpaceDb(S, (db) => updateSpaceSettings(db, { mergeMaxFiles: -1 }))),
    ).toBe("23514");
  });
});

describe.skipIf(!reachable)("orchestration: children and the review queue", () => {
  let t: TestSpaces;
  let S: TenantContext;
  let lead: Thread;
  let leadAgent: Agent;
  let helper: Agent;

  /** A child chat of the lead and its row. */
  const spawnChild = async (title = "task"): Promise<{ thread: Thread; child: Child }> =>
    withSpaceDb(S, async (db) => {
      const thread = await createThread(db, {
        agentId: helper.id,
        origin: "child",
        parentThreadId: lead.id,
        title,
      });
      const child = await createChild(db, {
        parentThreadId: lead.id,
        childThreadId: thread.id,
        kind: "stacked",
        title,
        task: `Do ${title}`,
        baseSha: "a".repeat(40),
        grants: GRANTS,
        spawnedByRunId: null,
      });
      return { thread, child };
    });

  beforeAll(async () => {
    t = await openTestDb({ max: 6 });
    S = (await t.space("orch")).ctx;
    [leadAgent, helper] = await withSpaceDb(S, async (db) => [
      await createAgent(db, { name: "Lead", slug: "lead", canLead: true }),
      await createAgent(db, { name: "Helper", slug: "helper" }),
    ]);
    lead = await withSpaceDb(S, (db) => getOrCreateDefaultThread(db, leadAgent.id));
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it("creates a child and reads it back by id, by thread and by lead", async () => {
    const { thread, child } = await spawnChild("read");
    expect(child).toMatchObject({
      state: "queued",
      kind: "stacked",
      checks: "not_run",
      grants: GRANTS,
      report: null,
      closedAt: null,
    });
    expect((await withSpaceDb(S, (db) => getChild(db, child.id)))?.id).toBe(child.id);
    expect((await withSpaceDb(S, (db) => getChildByThread(db, thread.id)))?.id).toBe(child.id);
    expect((await withSpaceDb(S, (db) => listChildren(db, lead.id))).map((c) => c.id)).toContain(
      child.id,
    );
    expect(await withSpaceDb(S, (db) => listLeadThreadIds(db))).toEqual([lead.id]);
    // One row per child chat.
    const again = await withSpaceDb(S, (db) =>
      createChild(db, {
        parentThreadId: lead.id,
        childThreadId: thread.id,
        kind: "stacked",
        title: "x",
        task: "x",
        baseSha: null,
        grants: GRANTS,
        spawnedByRunId: null,
      }),
    ).catch((e: unknown) => e);
    expect(isUniqueViolation(again)).toBe(true);
  });

  it("setChildState with `from` does not move a row in another state", async () => {
    const { child } = await spawnChild("state");
    const moved = await withSpaceDb(S, (db) =>
      setChildState(db, child.id, "running", {
        from: ["queued"],
        patch: { lastRunId: randomUUID() },
      }),
    );
    expect(moved).toMatchObject({ state: "running" });
    expect(moved!.lastRunId).not.toBeNull();
    expect(
      await withSpaceDb(S, (db) => setChildState(db, child.id, "merged", { from: ["reported"] })),
    ).toBeNull();
    expect((await withSpaceDb(S, (db) => getChild(db, child.id)))!.state).toBe("running");
    const forced = await withSpaceDb(S, (db) =>
      setChildState(db, child.id, "failed", {
        patch: { checks: "failed", checksSha: "b".repeat(40) },
      }),
    );
    expect(forced).toMatchObject({ state: "failed", checks: "failed", checksSha: "b".repeat(40) });
    expect(
      (await withSpaceDb(S, (db) => listChildrenInStates(db, ["failed"]))).map((c) => c.id),
    ).toContain(child.id);
    expect(
      await codeOf(
        withSpaceDb(S, (db) =>
          db.run(sql`update children set state = 'gone' where id = ${child.id}`),
        ),
      ),
    ).toBe("23514");
  });

  it("counts live children: not closed, not pr_open or done, chat not archived", async () => {
    const T = await t.space("live");
    const L = T.ctx;
    const [la, ha] = await withSpaceDb(L, async (db) => [
      await createAgent(db, { name: "L", slug: "l" }),
      await createAgent(db, { name: "H", slug: "h" }),
    ]);
    const leadThread = await withSpaceDb(L, (db) => getOrCreateDefaultThread(db, la.id));
    const make = (kind: "independent" | "scratch" = "independent") =>
      withSpaceDb(L, async (db) => {
        const th = await createThread(db, {
          agentId: ha.id,
          origin: "child",
          parentThreadId: leadThread.id,
        });
        return createChild(db, {
          parentThreadId: leadThread.id,
          childThreadId: th.id,
          kind,
          title: "",
          task: "t",
          baseSha: null,
          grants: GRANTS,
          spawnedByRunId: null,
        });
      });
    const [a, b, c, d, e] = [
      await make(),
      await make(),
      await make(),
      await make(),
      await make("scratch"),
    ];
    expect(await withSpaceDb(L, (db) => countLiveChildren(db, leadThread.id))).toBe(5);
    await withSpaceDb(L, (db) => setChildState(db, a.id, "pr_open"));
    await withSpaceDb(L, (db) => setChildState(db, e.id, "done"));
    await withSpaceDb(L, (db) =>
      setChildState(db, b.id, "merged", { patch: { closedAt: new Date() } }),
    );
    await withSpaceDb(L, (db) => setThreadArchived(db, c.childThreadId, true));
    expect(await withSpaceDb(L, (db) => countLiveChildren(db, leadThread.id))).toBe(1);
    expect(
      (await withSpaceDb(L, (db) => listChildren(db, leadThread.id, { open: true }))).map(
        (x) => x.id,
      ),
    ).toEqual([a.id, c.id, d.id, e.id]);
  });

  it("names the lead chats that have a child not closed", async () => {
    const T = await t.space("leads");
    const L = T.ctx;
    const [la, ha] = await withSpaceDb(L, async (db) => [
      await createAgent(db, { name: "L", slug: "l" }),
      await createAgent(db, { name: "H", slug: "h" }),
    ]);
    const [open, closed, none] = await withSpaceDb(L, async (db) => [
      await createThread(db, { agentId: la.id, origin: "owner", title: "open" }),
      await createThread(db, { agentId: la.id, origin: "owner", title: "closed" }),
      await createThread(db, { agentId: la.id, origin: "owner", title: "none" }),
    ]);
    const make = (leadId: string) =>
      withSpaceDb(L, async (db) => {
        const th = await createThread(db, { agentId: ha.id, origin: "child", parentThreadId: leadId });
        return createChild(db, {
          parentThreadId: leadId,
          childThreadId: th.id,
          kind: "scratch",
          title: "",
          task: "t",
          baseSha: null,
          grants: GRANTS,
          spawnedByRunId: null,
        });
      });
    await make(open.id);
    await withSpaceDb(L, async (db) => setChildState(db, (await make(open.id)).id, "merged", { patch: { closedAt: new Date() } }));
    await withSpaceDb(L, async (db) => setChildState(db, (await make(closed.id)).id, "stopped", { patch: { closedAt: new Date() } }));
    const ids = [open.id, closed.id, none.id];
    expect(await withSpaceDb(L, (db) => listLeadsWithOpenChildren(db, ids))).toEqual(new Set([open.id]));
    expect(await withSpaceDb(L, (db) => listLeadsWithOpenChildren(db, []))).toEqual(new Set());
  });

  it("stores reports, appends to an undelivered one, and lists what waits", async () => {
    const { child } = await spawnChild("report");
    const first = await withSpaceDb(S, (db) => storeChildReport(db, child.id, "one"));
    expect(first).toMatchObject({ report: "one", deliveredAt: null });
    expect(first.reportedAt).not.toBeNull();
    const second = await withSpaceDb(S, (db) =>
      storeChildReport(db, child.id, "two", { append: true }),
    );
    expect(second.report).toBe("one\n\ntwo");
    expect(second.reportedAt!.getTime()).toBeGreaterThan(first.reportedAt!.getTime());
    const waiting = await withSpaceDb(S, (db) => listUndeliveredChildren(db, lead.id));
    expect(waiting.map((c) => c.id)).toContain(child.id);
    expect((await withSpaceDb(S, (db) => listUndeliveredChildren(db))).map((c) => c.id)).toContain(
      child.id,
    );

    // Delivered: the next append starts over.
    expect(
      await withSpaceDb(S, (db) =>
        markChildrenDelivered(db, [{ id: child.id, reportedAt: second.reportedAt! }]),
      ),
    ).toEqual([child.id]);
    const third = await withSpaceDb(S, (db) =>
      storeChildReport(db, child.id, "three", { append: true }),
    );
    expect(third.report).toBe("three");
  });

  it("markChildrenDelivered leaves a row whose report was replaced or appended after it was read", async () => {
    const x = (await spawnChild("race-x")).child;
    const y = (await spawnChild("race-y")).child;
    await withSpaceDb(S, (db) => storeChildReport(db, x.id, "x1"));
    await withSpaceDb(S, (db) => storeChildReport(db, y.id, "y1"));
    // `flush` reads the rows...
    const read = (await withSpaceDb(S, (db) => listUndeliveredChildren(db, lead.id))).filter(
      (c) => c.id === x.id || c.id === y.id,
    );
    expect(read).toHaveLength(2);
    // ...then a note is appended to x and y's report is replaced, before it marks them.
    await withSpaceDb(S, (db) => storeChildReport(db, x.id, "note", { append: true }));
    await withSpaceDb(S, (db) => storeChildReport(db, y.id, "y2"));
    const marked = await withSpaceDb(S, (db) =>
      markChildrenDelivered(
        db,
        read.map((c) => ({ id: c.id, reportedAt: c.reportedAt! })),
      ),
    );
    expect(marked).toEqual([]);
    const still = (await withSpaceDb(S, (db) => listUndeliveredChildren(db, lead.id))).map(
      (c) => c.id,
    );
    expect(still).toEqual(expect.arrayContaining([x.id, y.id]));
    // Marking with what is there now works.
    const now = (await withSpaceDb(S, (db) => getChild(db, x.id)))!;
    expect(
      await withSpaceDb(S, (db) =>
        markChildrenDelivered(db, [{ id: x.id, reportedAt: now.reportedAt! }]),
      ),
    ).toEqual([x.id]);
    expect(now.report).toBe("x1\n\nnote");
  });

  it("finds child chats no row points at", async () => {
    const orphan = await withSpaceDb(S, (db) =>
      createThread(db, { agentId: helper.id, origin: "child", parentThreadId: lead.id }),
    );
    const { thread: adopted } = await spawnChild("adopted");
    const ids = (await withSpaceDb(S, listOrphanChildThreads)).map((x) => x.id);
    expect(ids).toContain(orphan.id);
    expect(ids).not.toContain(adopted.id);
    await withSpaceDb(S, (db) => setThreadArchived(db, orphan.id, true));
    expect((await withSpaceDb(S, listOrphanChildThreads)).map((x) => x.id)).not.toContain(
      orphan.id,
    );
  });

  it("sums the cost of the child chat's runs", async () => {
    const { thread } = await spawnChild("cost");
    expect(await withSpaceDb(S, (db) => childCost(db, thread.id))).toBe(0);
    const seg = await withSpaceDb(S, (db) => ensureCurrentSegment(db, thread.id));
    for (const cost of [1_500, 2_500]) {
      const created = await withSpaceDb(S, (db) =>
        createRun(db, { sessionId: seg.id, agentId: helper.id, harness: "fake" }),
      );
      if (!created.ok) throw new Error("run not created");
      await withSpaceDb(S, (db) => checkpointRunUsage(db, created.run.id, { costMicrousd: cost }));
      await withSpaceDb(S, (db) => finishRun(db, created.run.id, { status: "succeeded" }));
    }
    expect(await withSpaceDb(S, (db) => childCost(db, thread.id))).toBe(4_000);
  });

  it("review items: one live item per child and kind, decisions are compare-and-set", async () => {
    const { child } = await spawnChild("review");
    const before = await withSpaceDb(S, countOpenReviewItems);
    const item = await withSpaceDb(S, (db) =>
      createReviewItem(db, {
        kind: "child_merge",
        childId: child.id,
        reasons: ["lines", "ci"],
        files: 30,
        lines: 1200,
        childSha: "c".repeat(40),
        leadSha: "d".repeat(40),
      }),
    );
    expect(item).toMatchObject({ state: "open", reasons: ["lines", "ci"], decidedAt: null });
    expect(await withSpaceDb(S, countOpenReviewItems)).toBe(before + 1);
    expect((await withSpaceDb(S, (db) => getLiveReviewItem(db, child.id)))?.id).toBe(item.id);
    expect(
      await withSpaceDb(S, (db) => getLiveReviewItem(db, child.id, "pull_request")),
    ).toBeNull();

    // A second live item for the same child and kind is refused; another kind is fine.
    const dup = await withSpaceDb(S, (db) =>
      createReviewItem(db, {
        kind: "child_merge",
        childId: child.id,
        reasons: [],
        files: 0,
        lines: 0,
        childSha: null,
        leadSha: null,
      }),
    ).catch((e: unknown) => e);
    expect(isUniqueViolation(dup)).toBe(true);
    const pr = await withSpaceDb(S, (db) =>
      createReviewItem(db, {
        kind: "pull_request",
        childId: child.id,
        reasons: ["pull_request"],
        files: 1,
        lines: 2,
        childSha: null,
        leadSha: null,
      }),
    );
    expect((await withSpaceDb(S, (db) => listReviewItems(db))).map((i) => i.id)).toEqual(
      expect.arrayContaining([item.id, pr.id]),
    );

    // Two decisions: only the first moves it.
    const approved = await withSpaceDb(S, (db) =>
      setReviewState(db, item.id, "approved", { from: ["open"], by: "user_1" }),
    );
    expect(approved).toMatchObject({ state: "approved", decidedBy: "user_1" });
    expect(approved!.decidedAt).not.toBeNull();
    expect(
      await withSpaceDb(S, (db) =>
        setReviewState(db, item.id, "rejected", { from: ["open"], by: "user_2" }),
      ),
    ).toBeNull();
    const done = await withSpaceDb(S, (db) =>
      setReviewState(db, item.id, "done", { from: ["approved"], note: "Merged." }),
    );
    expect(done).toMatchObject({ state: "done", note: "Merged.", decidedBy: "user_1" });
    expect((await withSpaceDb(S, (db) => getReviewItem(db, item.id)))!.state).toBe("done");
    expect(
      (await withSpaceDb(S, (db) => listReviewItems(db, { states: ["done"] }))).map((i) => i.id),
    ).toContain(item.id);

    // Once it is not live, a new item for the same child may open.
    const next = await withSpaceDb(S, (db) =>
      createReviewItem(db, {
        kind: "child_merge",
        childId: child.id,
        reasons: ["owner"],
        files: 0,
        lines: 0,
        childSha: null,
        leadSha: null,
      }),
    );
    expect(next.state).toBe("open");
    // An item made already decided carries its time.
    const preChild = (await spawnChild("pre")).child;
    const pre = await withSpaceDb(S, (db) =>
      createReviewItem(db, {
        kind: "child_merge",
        childId: preChild.id,
        reasons: ["owner"],
        files: 0,
        lines: 0,
        childSha: null,
        leadSha: null,
        state: "approved",
        decidedBy: "user_1",
      }),
    );
    expect(pre.decidedAt).not.toBeNull();
  });
});

/**
 * Tenant 0009: a space at 0008 with agent and routine threads is migrated. Every agent chat
 * becomes its agent's default chat; nothing else changes.
 */
describe.skipIf(!reachable || pgOnly)("tenant 0009: orchestration migration", () => {
  const schemaName = schemaNameForSpace(randomUUID());
  const client = new pg.Client({ connectionString: BASE_URL });
  let tmp: string;

  const upTo0008 = (): string => {
    tmp = mkdtempSync(join(tmpdir(), "polvo-0009-"));
    mkdirSync(join(tmp, "meta"));
    const journal = JSON.parse(
      readFileSync(join(TENANT_MIGRATIONS, "meta/_journal.json"), "utf8"),
    ) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter((e) => e.idx <= 8);
    expect(journal.entries.map((e) => e.tag).at(-1)).toBe("0008_workspace_name_live");
    writeFileSync(join(tmp, "meta/_journal.json"), JSON.stringify(journal));
    for (const e of journal.entries)
      copyFileSync(join(TENANT_MIGRATIONS, `${e.tag}.sql`), join(tmp, `${e.tag}.sql`));
    return tmp;
  };

  afterAll(async () => {
    await client.end().catch(() => undefined);
    if (BASE_URL) await dropSpaceSchema(schemaName, BASE_URL);
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it("marks every existing agent chat as default and owner-made", async () => {
    await migrateLandlord(BASE_URL);
    await client.connect();
    await client.query(`CREATE SCHEMA "${schemaName}"`);
    await client.query(`SET search_path TO "${schemaName}", public`);
    await migrate(drizzle(client), { migrationsFolder: upTo0008(), migrationsSchema: schemaName });
    const agentIds: string[] = [];
    for (const slug of ["a", "b"]) {
      const a = await client.query<{ id: string }>(
        `insert into agents (name, slug) values ($1, $1) returning id`,
        [slug],
      );
      agentIds.push(a.rows[0]!.id);
      await client.query(`insert into threads (kind, agent_id, title) values ('agent', $1, $2)`, [
        a.rows[0]!.id,
        slug,
      ]);
    }
    const auto = await client.query<{ id: string }>(
      `insert into automations (name) values ('r') returning id`,
    );
    await client.query(
      `insert into threads (kind, automation_id, title) values ('routine', $1, 'r')`,
      [auto.rows[0]!.id],
    );

    await migrateTenant(schemaName, BASE_URL);

    const rows = await client.query<{
      kind: string;
      is_default: boolean;
      origin: string;
      origin_key: string | null;
    }>(`select kind, is_default, origin, origin_key from threads order by kind`);
    expect(rows.rows).toEqual([
      { kind: "agent", is_default: true, origin: "owner", origin_key: null },
      { kind: "agent", is_default: true, origin: "owner", origin_key: null },
      { kind: "routine", is_default: false, origin: "owner", origin_key: null },
    ]);
    const db = pgDb(client);
    for (const id of agentIds)
      expect((await getDefaultThread(db as never, id))?.isDefault).toBe(true);
    const settings = await client.query(`select max_children, merge_max_lines from space_settings`);
    expect(settings.rows[0]).toEqual({ max_children: 5, merge_max_lines: 1000 });
  });
});
