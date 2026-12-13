import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { dayStart, isUniqueViolation, runSpend, weekStart } from "../src/index.js";
import { bool } from "../src/codec.js";
import { insertValues } from "../src/repos/rows.js";
import { sql } from "../src/sql.js";
import type { Agent, Session } from "../src/index.js";
import type { TenantContext } from "./helpers.js";
import {
  openTestDb,
  postgresReachable,
  SKIP_MESSAGE,
  spaceQ,
  withSpaceDb,
  withSpaceTx,
  violates,
  SQLITE,
} from "./helpers.js";
import type { TestSpaces } from "./helpers.js";
import {
  addDelegationEdge,
  createAgent,
  deleteAgent,
  getAgentBySlug,
  getAgentWithGrants,
  getAttachedSkillBody,
  hasDelegationEdge,
  listAgentSkills,
  listDelegates,
  listGrantedCredentialIds,
  setAgentCredentials,
  setAgentSkills,
  updateAgent,
} from "../src/repos/agents.js";
import {
  cancelApprovals,
  consumeApproval,
  createApproval,
  decideApproval,
  expireDueApprovals,
} from "../src/repos/approvals.js";
import { listAudit, writeAudit } from "../src/repos/audit.js";
import {
  automationSpendSince,
  createAutomation,
  createNodeRuns,
  disableAutomationsRequiring,
  finishAutomationRun,
  fireAutomation,
  listDueNodeRetries,
  listWaitingNodeRuns,
  setAutomationEnabled,
  startAutomationRun,
  updateAutomation,
  updateNodeRun,
} from "../src/repos/automations.js";
import { bindChannel, claimInbound, getChannelBinding } from "../src/repos/channels.js";
import {
  createCredential,
  getCredential,
  getCredentialSecret,
  listCredentials,
  upsertSlotCredential,
} from "../src/repos/credentials.js";
import { appendMessage, listQueuedMessages, settleQueuedMessage } from "../src/repos/messages.js";
import {
  createDeployment,
  createPage,
  getPage,
  setPageLive,
  unpublishPage,
} from "../src/repos/pages.js";
import {
  getPluginState,
  listPluginStates,
  savePluginData,
  savePluginState,
  setPluginError,
} from "../src/repos/plugin-state.js";
import {
  addDelegatedCost,
  addRunToolCost,
  appendRunEvents,
  checkpointRunUsage,
  createRun,
  finishRun,
  getActiveRun,
  getRun,
  lastRunCompacted,
  listRunEvents,
  markRunRunning,
  setRunMemory,
  setRunMemoryUndo,
} from "../src/repos/runs.js";
import { createSession } from "../src/repos/sessions.js";
import { getSpaceSettings, updateSpaceSettings } from "../src/repos/settings.js";
import { createSkill } from "../src/repos/skills.js";
import { agentSpendSince, recordSpend, spaceSpendSince } from "../src/repos/spend.js";
import { ensureCurrentSegment, getOrCreateAgentThread } from "../src/repos/threads.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(`\n[@polvo/db] ${SKIP_MESSAGE}\n`);

const secretBag = () => ({
  ciphertext: Buffer.from("c"),
  iv: Buffer.from("i"),
  authTag: Buffer.from("t"),
});

/** Expects `fn` to fail with a unique violation on `constraint`. */
async function expectDuplicate(constraint: string, fn: () => Promise<unknown>): Promise<void> {
  let err: unknown;
  try {
    await fn();
  } catch (e) {
    err = e;
  }
  expect(
    isUniqueViolation(err, constraint),
    `expected 23505 on ${constraint}, got ${String(err)}`,
  ).toBe(true);
}

describe.skipIf(!reachable)("repositories", () => {
  let t: TestSpaces;
  let S: TenantContext;
  let agent: Agent;
  let child: Agent;
  let session: Session;

  beforeAll(async () => {
    t = await openTestDb({ max: 8 });
    S = (await t.space("repos")).ctx;
    [agent, child] = await withSpaceDb(S, async (db) => [
      await createAgent(db, { name: "Lead", slug: "lead", allowedTools: ["pages_deploy"] }),
      await createAgent(db, { name: "Helper", slug: "helper" }),
    ]);
    session = await withSpaceDb(S, async (db) =>
      ensureCurrentSegment(db, (await getOrCreateAgentThread(db, agent.id)).id),
    );
  });
  afterAll(async () => {
    await t.cleanup();
  });

  describe("settings", () => {
    it("the singleton exists with integer micro-USD defaults and can be patched", async () => {
      const s = await withSpaceDb(S, (db) => getSpaceSettings(db));
      expect(s).toMatchObject({
        id: 1,
        runCapMicrousd: 5_000_000,
        staleAfterDays: 14,
        chatApprovalMinutes: 15,
      });
      const u = await withSpaceDb(S, (db) =>
        updateSpaceSettings(db, { weekCapMicrousd: 7_500_000, defaultAgentId: agent.id }),
      );
      expect(u).toMatchObject({
        weekCapMicrousd: 7_500_000,
        defaultAgentId: agent.id,
        runCapMicrousd: 5_000_000,
      });
    });
  });

  describe("agents, skills, grants, delegation", () => {
    it("skills attach in order; grants and edges round-trip; soft delete frees the slug", async () => {
      const [s1, s2] = await withSpaceDb(S, async (db) => [
        await createSkill(db, {
          name: "build-site",
          description: "Builds a site",
          body: "# steps",
        }),
        await createSkill(db, { name: "write-copy", description: "Writes copy" }),
      ]);
      const cred = await withSpaceDb(S, (db) =>
        createCredential(db, { label: "gh", type: "token", ...secretBag() }),
      );
      await withSpaceTx(S, async (db) => {
        await setAgentSkills(db, agent.id, [s2.id, s1.id, s2.id]);
        await setAgentCredentials(db, agent.id, [cred.id]);
      });
      expect(
        (await withSpaceDb(S, (db) => listAgentSkills(db, agent.id))).map((s) => s.name),
      ).toEqual(["write-copy", "build-site"]);
      expect(await withSpaceDb(S, (db) => getAttachedSkillBody(db, agent.id, "build-site"))).toBe(
        "# steps",
      );
      expect(
        await withSpaceDb(S, (db) => getAttachedSkillBody(db, child.id, "build-site")),
      ).toBeNull();
      const g = await withSpaceDb(S, (db) => getAgentWithGrants(db, agent.id));
      expect(g).toMatchObject({ skillIds: [s2.id, s1.id], credentialIds: [cred.id] });
      // Granted to two agents, listed once.
      await withSpaceTx(S, (db) => setAgentCredentials(db, child.id, [cred.id]));
      expect(await withSpaceDb(S, (db) => listGrantedCredentialIds(db))).toEqual([cred.id]);
      await withSpaceTx(S, (db) => setAgentCredentials(db, child.id, []));

      await withSpaceDb(S, (db) => addDelegationEdge(db, agent.id, child.id));
      await withSpaceDb(S, (db) => addDelegationEdge(db, agent.id, child.id));
      expect(await withSpaceDb(S, (db) => hasDelegationEdge(db, agent.id, child.id))).toBe(true);
      expect(await withSpaceDb(S, (db) => hasDelegationEdge(db, child.id, agent.id))).toBe(false);
      expect(
        (await withSpaceDb(S, (db) => listDelegates(db, agent.id))).map((a) => a.slug),
      ).toEqual(["helper"]);
      await expect(
        withSpaceDb(S, (db) => addDelegationEdge(db, agent.id, agent.id)),
      ).rejects.toSatisfy(violates("delegation_edges_self_check"));

      const temp = await withSpaceDb(S, (db) => createAgent(db, { name: "Temp", slug: "temp" }));
      await withSpaceDb(S, (db) => addDelegationEdge(db, agent.id, temp.id));
      expect(await withSpaceDb(S, (db) => deleteAgent(db, temp.id))).toMatchObject({
        slug: "temp",
      });
      expect(await withSpaceDb(S, (db) => deleteAgent(db, temp.id))).toBeNull();
      expect(await withSpaceDb(S, (db) => getAgentBySlug(db, "temp"))).toBeNull();
      expect(await withSpaceDb(S, (db) => hasDelegationEdge(db, agent.id, temp.id))).toBe(false);
      const again = await withSpaceDb(S, (db) => createAgent(db, { name: "Temp 2", slug: "temp" }));
      expect(again.id).not.toBe(temp.id);

      const patched = await withSpaceDb(S, (db) =>
        updateAgent(db, child.id, { description: "Helps", model: undefined }),
      );
      expect(patched).toMatchObject({ description: "Helps", slug: "helper" });
    });

    it("tenant 0030 / space 0006: character style, look and voice are null until set", async () => {
      const none = { characterStyle: null, characterLook: null, voiceId: null };
      expect(agent).toMatchObject(none);
      const look = { hue: 210, eyes: "round", parts: ["hat"] };
      const made = await withSpaceDb(S, (db) =>
        createAgent(db, {
          name: "Talker",
          slug: "talker",
          characterStyle: "dither",
          characterLook: look,
          voiceId: "voice-1",
        }),
      );
      expect(made).toMatchObject({
        characterStyle: "dither",
        characterLook: look,
        voiceId: "voice-1",
      });
      // A patch leaves out what it does not name, and null clears.
      const kept = await withSpaceDb(S, (db) => updateAgent(db, made.id, { voiceId: "voice-2" }));
      expect(kept).toMatchObject({
        characterStyle: "dither",
        characterLook: look,
        voiceId: "voice-2",
      });
      const cleared = await withSpaceDb(S, (db) =>
        updateAgent(db, made.id, { characterStyle: null, characterLook: null, voiceId: null }),
      );
      expect(cleared).toMatchObject(none);
      expect(await withSpaceDb(S, (db) => getAgentBySlug(db, "talker"))).toMatchObject(none);
    });
  });

  describe("credentials and plugin state", () => {
    it("read paths never return ciphertext; slots upsert per (plugin, slot)", async () => {
      const a = await withSpaceDb(S, (db) =>
        upsertSlotCredential(db, {
          pluginId: "slack",
          slot: "botToken",
          label: "slack bot",
          type: "token",
          ...secretBag(),
        }),
      );
      const b = await withSpaceDb(S, (db) =>
        upsertSlotCredential(db, {
          pluginId: "slack",
          slot: "botToken",
          label: "ignored",
          type: "token",
          ...secretBag(),
          hints: { last4: "abcd" },
        }),
      );
      expect(b.id).toBe(a.id);
      expect(b).toMatchObject({ label: "slack bot", hints: { last4: "abcd" } });
      const meta = await withSpaceDb(S, (db) => getCredential(db, a.id));
      expect(meta).not.toHaveProperty("ciphertext");
      expect(
        (await withSpaceDb(S, (db) => listCredentials(db, { pluginId: "slack" })))[0],
      ).not.toHaveProperty("iv");
      const secret = await withSpaceDb(S, (db) => getCredentialSecret(db, a.id));
      expect(Buffer.isBuffer(secret!.ciphertext)).toBe(true);
    });

    it("plugin state upserts and records errors", async () => {
      const on = await withSpaceDb(S, (db) =>
        savePluginState(db, { pluginId: "research", enabled: true, config: { k: 1 } }),
      );
      expect(on.enabledAt).not.toBeNull();
      await withSpaceDb(S, (db) => setPluginError(db, "research", "boom"));
      const again = await withSpaceDb(S, (db) =>
        savePluginState(db, { pluginId: "research", enabled: true, config: { k: 2 } }),
      );
      expect(again).toMatchObject({ error: null, config: { k: 2 } });
      expect(again.enabledAt!.getTime()).toBe(on.enabledAt!.getTime());
      const off = await withSpaceDb(S, (db) =>
        savePluginState(db, { pluginId: "research", enabled: false, config: {} }),
      );
      expect(off.enabledAt).toBeNull();
      expect((await withSpaceDb(S, (db) => listPluginStates(db))).map((p) => p.pluginId)).toContain(
        "research",
      );
    });

    it("plugin data is kept apart from the settings: a settings save never writes it", async () => {
      await withSpaceDb(S, (db) =>
        savePluginState(db, { pluginId: "cursor", enabled: true, config: { a: 1 } }),
      );
      await withSpaceDb(S, (db) => savePluginData(db, "cursor", { check: { passed: true } }));
      const saved = await withSpaceDb(S, (db) =>
        savePluginState(db, { pluginId: "cursor", enabled: true, config: { a: 2 } }),
      );
      expect(saved).toMatchObject({ config: { a: 2 }, data: { check: { passed: true } } });
      await withSpaceDb(S, (db) => savePluginData(db, "cursor", {}));
      expect(await withSpaceDb(S, (db) => getPluginState(db, "cursor"))).toMatchObject({
        config: { a: 2 },
        data: {},
      });
    });
  });

  describe("runs and events", () => {
    it("one active run per session; idempotency keys return the first run", async () => {
      const r1 = await withSpaceDb(S, (db) =>
        createRun(db, {
          sessionId: session.id,
          agentId: agent.id,
          harness: "claude",
          idempotencyKey: "k1",
        }),
      );
      expect(r1.ok).toBe(true);
      if (!r1.ok) return;
      expect(r1.run.rootRunId).toBe(r1.run.id);
      expect(r1.run.threadId).toBe(session.threadId);
      const busy = await withSpaceDb(S, (db) =>
        createRun(db, { sessionId: session.id, agentId: agent.id, harness: "claude" }),
      );
      expect(busy).toMatchObject({ ok: false, reason: "busy", activeRun: { id: r1.run.id } });
      const dup = await withSpaceDb(S, (db) =>
        createRun(db, {
          sessionId: session.id,
          agentId: agent.id,
          harness: "claude",
          idempotencyKey: "k1",
        }),
      );
      expect(dup).toMatchObject({
        ok: false, reason: "duplicate", run: { id: r1.run.id, agentVersionHash: null },
      });

      // Inside a transaction a busy result does not poison it.
      await withSpaceTx(S, async (db) => {
        const r = await createRun(db, {
          sessionId: session.id,
          agentId: agent.id,
          harness: "claude",
        });
        expect(r.ok).toBe(false);
        expect((await getActiveRun(db, session.id))!.id).toBe(r1.run.id);
      });

      expect(
        await withSpaceDb(S, (db) => markRunRunning(db, r1.run.id, { pid: 4242 })),
      ).toMatchObject({ status: "running", pid: 4242 });
      await withSpaceDb(S, (db) =>
        appendRunEvents(db, r1.run.id, [
          { seq: 1, type: "run.status", data: { status: "queued" } },
          { seq: 2, type: "text.delta", data: { text: "hi" } },
        ]),
      );
      await withSpaceDb(S, (db) =>
        appendRunEvents(db, r1.run.id, [
          { seq: 2, type: "text.delta", data: { text: "retry" } },
          { seq: 3, type: "run.status", data: { status: "succeeded" } },
        ]),
      );
      const events = await withSpaceDb(S, (db) => listRunEvents(db, r1.run.id, { afterSeq: 1 }));
      expect(events.map((e) => [e.seq, e.type, e.data])).toEqual([
        [2, "text.delta", { text: "hi" }],
        [3, "run.status", { status: "succeeded" }],
      ]);
      await withSpaceDb(S, (db) =>
        checkpointRunUsage(db, r1.run.id, { turns: 3, costMicrousd: 1234.4, costEstimated: true }),
      );
      await withSpaceDb(S, (db) => addRunToolCost(db, r1.run.id, 100));
      const done = await withSpaceDb(S, (db) =>
        finishRun(db, r1.run.id, { status: "succeeded", report: { summary: "ok" } }),
      );
      expect(done).toMatchObject({
        status: "succeeded",
        lastSeq: 3,
        turns: 3,
        costMicrousd: 1234,
        toolCostMicrousd: 100,
        pid: null,
        agentVersionHash: null,
      });
      expect(
        await withSpaceDb(S, (db) =>
          finishRun(db, r1.run.id, { status: "failed", endReason: "error" }),
        ),
      ).toBeNull();
      expect(await withSpaceDb(S, (db) => markRunRunning(db, r1.run.id))).toBeNull();
    });

    /** A delegation chain root → … → leaf, `length` runs long. */
    const delegationChain = (length: number) =>
      withSpaceTx(S, async (db) => {
        const chain: string[] = [];
        let parentSession = session.id;
        let parentRun: string | null = null;
        for (let depth = 0; depth < length; depth++) {
          const s =
            depth === 0
              ? await createSession(db, { agentId: agent.id, title: "root" })
              : await createSession(db, {
                  agentId: child.id,
                  parentSessionId: parentSession,
                  depth,
                  originKind: "delegation",
                });
          const r = await createRun(db, {
            sessionId: s.id,
            agentId: depth === 0 ? agent.id : child.id,
            harness: "claude",
            parentRunId: parentRun,
            rootRunId: chain[0] ?? null,
            depth,
          });
          if (!r.ok) throw new Error("run");
          chain.push(r.run.id);
          parentSession = s.id;
          parentRun = r.run.id;
        }
        return chain;
      });

    it("delegated cost rolls up to every ancestor", async () => {
      const ids = await delegationChain(3);
      const n = await withSpaceDb(S, (db) => addDelegatedCost(db, ids[2]!, 500));
      expect(n).toBe(2);
      const [root, mid, leaf] = await Promise.all(
        ids.map((id) => withSpaceDb(S, (db) => getRun(db, id))),
      );
      expect([
        root!.delegatedCostMicrousd,
        mid!.delegatedCostMicrousd,
        leaf!.delegatedCostMicrousd,
      ]).toEqual([500, 500, 0]);
      expect(leaf!.rootRunId).toBe(ids[0]);
      expect(runSpend(root!)).toBe(500);
    });

    it("delegated cost never goes below 0 in the database (#366)", async () => {
      const ids = await delegationChain(3);
      const delegated = async () =>
        Promise.all(
          ids.map(
            async (id) => (await withSpaceDb(S, (db) => getRun(db, id)))!.delegatedCostMicrousd,
          ),
        );
      // A negative delta on ancestors at 0 leaves them at 0.
      expect(await withSpaceDb(S, (db) => addDelegatedCost(db, ids[2]!, -300))).toBe(2);
      expect(await delegated()).toEqual([0, 0, 0]);
      // Above 0 a negative delta still subtracts, down to 0 and no further.
      await withSpaceDb(S, (db) => addDelegatedCost(db, ids[2]!, 500));
      await withSpaceDb(S, (db) => addDelegatedCost(db, ids[1]!, 200));
      expect(await delegated()).toEqual([700, 500, 0]);
      await withSpaceDb(S, (db) => addDelegatedCost(db, ids[2]!, -600));
      expect(await delegated()).toEqual([100, 0, 0]);
    });

    it("lastRunCompacted: only the session's newest other run counts", async () => {
      const s = await withSpaceDb(S, (db) => createSession(db, { agentId: agent.id, title: "c" }));
      const run = async (events: string[]) => {
        const r = await withSpaceDb(S, (db) =>
          createRun(db, { sessionId: s.id, agentId: agent.id, harness: "claude" }),
        );
        if (!r.ok) throw new Error("run");
        await withSpaceDb(S, (db) =>
          appendRunEvents(
            db,
            r.run.id,
            events.map((type, i) => ({ seq: i + 1, type, data: {} })),
          ),
        );
        await withSpaceDb(S, (db) => finishRun(db, r.run.id, { status: "succeeded" }));
        return r.run.id;
      };
      const compacted = (except: string) =>
        withSpaceDb(S, (db) => lastRunCompacted(db, s.id, except));
      const other = randomUUID();
      expect(await compacted(other)).toBe(false);
      const first = await run(["run.status", "context.compacted", "text.delta"]);
      expect(await compacted(other)).toBe(true);
      // The run asking is never its own "last run".
      expect(await compacted(first)).toBe(false);
      await new Promise((r) => setTimeout(r, 5));
      const second = await run(["run.status", "text.delta"]);
      expect(await compacted(other)).toBe(false);
      expect(await compacted(second)).toBe(true);
    });

    it("a run's memory commit is recorded once and undone once", async () => {
      const s = await withSpaceDb(S, (db) => createSession(db, { agentId: agent.id, title: "memory" }));
      const r = await withSpaceDb(S, (db) => createRun(db, { sessionId: s.id, agentId: agent.id, harness: "claude" }));
      if (!r.ok) throw new Error("run not created");
      expect(r.run).toMatchObject({ memorySha: null, memoryDir: null, memoryFiles: null, memoryUndoSha: null });
      expect(await withSpaceDb(S, (db) => setRunMemoryUndo(db, r.run.id, "b".repeat(40)))).toBeNull();
      const sha = "a".repeat(40);
      expect(
        await withSpaceDb(S, (db) => setRunMemory(db, r.run.id, { sha, dir: "ada", files: 2 })),
      ).toMatchObject({ memorySha: sha, memoryDir: "ada", memoryFiles: 2 });
      expect(
        await withSpaceDb(S, (db) => setRunMemory(db, r.run.id, { sha: "c".repeat(40), dir: "x", files: 1 })),
      ).toBeNull();
      expect(await withSpaceDb(S, (db) => setRunMemoryUndo(db, r.run.id, "b".repeat(40)))).toMatchObject({
        memorySha: sha,
        memoryUndoSha: "b".repeat(40),
      });
      expect(await withSpaceDb(S, (db) => setRunMemoryUndo(db, r.run.id, "d".repeat(40)))).toBeNull();
      expect((await withSpaceDb(S, (db) => getRun(db, r.run.id)))!.memoryUndoSha).toBe("b".repeat(40));
    });
  });

  describe("sessions", () => {
    it("tenant 0030 / space 0006: a session of kind `call` is kept; an unknown kind is refused", async () => {
      const call = await withSpaceDb(S, (db) =>
        createSession(db, { kind: "call", agentId: agent.id, harness: "polvo-voice" }),
      );
      expect(call).toMatchObject({ kind: "call", agentId: agent.id, threadId: null });
      await expect(
        withSpaceDb(S, (db) => createSession(db, { kind: "bogus" as never, agentId: agent.id })),
      ).rejects.toSatisfy(violates("sessions_kind_check"));
    });
  });

  describe("messages", () => {
    it("idempotent append, queued messages settle once", async () => {
      const a = await withSpaceDb(S, (db) =>
        appendMessage(db, {
          sessionId: session.id,
          author: { kind: "owner", ref: "u" },
          text: "hi",
          idempotencyKey: "m1",
        }),
      );
      const b = await withSpaceDb(S, (db) =>
        appendMessage(db, {
          sessionId: session.id,
          author: { kind: "owner", ref: "u" },
          text: "hi again",
          idempotencyKey: "m1",
        }),
      );
      expect(a.created).toBe(true);
      expect(b).toMatchObject({ created: false, message: { id: a.message.id, text: "hi" } });
      const qd = await withSpaceDb(S, (db) =>
        appendMessage(db, {
          sessionId: session.id,
          author: { kind: "owner", ref: "u" },
          text: "later",
          status: "queued",
        }),
      );
      expect(
        (await withSpaceDb(S, (db) => listQueuedMessages(db, session.id))).map((m) => m.id),
      ).toEqual([qd.message.id]);
      expect(
        await withSpaceDb(S, (db) =>
          settleQueuedMessage(db, qd.message.id, { status: "cancelled" }),
        ),
      ).toMatchObject({ status: "cancelled" });
      expect(
        await withSpaceDb(S, (db) =>
          settleQueuedMessage(db, qd.message.id, { status: "cancelled" }),
        ),
      ).toBeNull();
    });
  });

  describe("approvals", () => {
    it("first decision wins under concurrency; a late decision returns the earlier result", async () => {
      const ap = await withSpaceDb(S, (db) =>
        createApproval(db, {
          originKind: "run",
          tool: "page_publish",
          action: "Publish",
          summary: "Publish v3",
          binding: { v: 3 },
          expiresInMs: 60_000,
        }),
      );
      expect(ap.status).toBe("pending");
      expect(ap.expiresAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          withSpaceDb(S, (db) =>
            decideApproval(db, ap.id, i % 2 ? "deny" : "approve", { userId: `u${i}`, via: "app" }),
          ),
        ),
      );
      const winners = results.filter((r) => r!.changed);
      expect(winners).toHaveLength(1);
      const final = winners[0]!.approval;
      for (const r of results)
        expect(r!.approval).toMatchObject({ status: final.status, decidedBy: final.decidedBy });
    });

    it("consume is once, and only for the bound tool; expired and cancelled are final", async () => {
      const ap = await withSpaceDb(S, (db) =>
        createApproval(db, {
          originKind: "run",
          tool: "slack_post",
          action: "Send",
          summary: "s",
          binding: { text: "x" },
          expiresInMs: 60_000,
        }),
      );
      expect(
        await withSpaceDb(S, (db) => consumeApproval(db, ap.id, { tool: "slack_post" })),
      ).toBeNull(); // not approved yet
      await withSpaceDb(S, (db) =>
        decideApproval(db, ap.id, "approve", { userId: "u", via: "channel" }),
      );
      expect(
        await withSpaceDb(S, (db) => consumeApproval(db, ap.id, { tool: "page_publish" })),
      ).toBeNull();
      const used = await Promise.all(
        [1, 2, 3].map(() =>
          withSpaceDb(S, (db) => consumeApproval(db, ap.id, { tool: "slack_post" })),
        ),
      );
      expect(used.filter(Boolean)).toHaveLength(1);

      const stale = await withSpaceDb(S, (db) =>
        createApproval(db, {
          originKind: "automation",
          action: "Wait",
          summary: "s",
          binding: {},
          expiresInMs: 0,
        }),
      );
      const late = await withSpaceDb(S, (db) =>
        decideApproval(db, stale.id, "approve", { userId: "u", via: "app" }),
      );
      expect(late).toMatchObject({ changed: false, approval: { status: "expired" } });
      const sweep = await withSpaceDb(S, async (db) => {
        await createApproval(db, {
          originKind: "automation",
          action: "W",
          summary: "s",
          binding: {},
          expiresInMs: 0,
        });
        return expireDueApprovals(db);
      });
      expect(sweep.length).toBeGreaterThanOrEqual(1);
      expect(sweep.every((a) => a.status === "expired")).toBe(true);

      const c = await withSpaceDb(S, (db) =>
        createApproval(db, {
          originKind: "session_action",
          action: "PR",
          summary: "s",
          binding: {},
          expiresInMs: 60_000,
        }),
      );
      expect(await withSpaceDb(S, (db) => cancelApprovals(db, { ids: [c.id] }))).toHaveLength(1);
      expect(
        await withSpaceDb(S, (db) =>
          decideApproval(db, c.id, "approve", { userId: "u", via: "app" }),
        ),
      ).toMatchObject({
        changed: false,
        approval: { status: "cancelled" },
      });
    });
  });

  describe("automations", () => {
    it("a firing happens exactly once under concurrent triggers; skips are recorded", async () => {
      const a = await withSpaceDb(S, (db) =>
        createAutomation(db, {
          name: "Pulse",
          triggerType: "core.schedule",
          requiresPlugins: ["research"],
          graph: { nodes: [], edges: [] },
        }),
      );
      const v2 = await withSpaceDb(S, (db) =>
        updateAutomation(db, a.id, { graph: { nodes: [{ id: "t" }], edges: [] } }),
      );
      expect(v2!.version).toBe(2);
      const key = "2026-11-10T09:00:00.000Z";
      const fired = await Promise.all(
        Array.from({ length: 8 }, () =>
          withSpaceDb(S, (db) =>
            fireAutomation(db, {
              automationId: a.id,
              triggerType: "core.schedule",
              triggerKey: key,
            }),
          ),
        ),
      );
      expect(fired.filter((f) => f!.created)).toHaveLength(1);
      expect(new Set(fired.map((f) => f!.run.id)).size).toBe(1);
      const run = fired[0]!.run;
      expect(run).toMatchObject({
        automationVersion: 2,
        graph: { nodes: [{ id: "t" }], edges: [] },
        status: "queued",
      });

      const skipped = await withSpaceDb(S, (db) =>
        fireAutomation(db, {
          automationId: a.id,
          triggerType: "core.schedule",
          triggerKey: "missed-slot",
          skip: "missed",
        }),
      );
      expect(skipped!.run).toMatchObject({ status: "skipped", skipReason: "missed" });

      await withSpaceDb(S, async (db) => {
        await startAutomationRun(db, run.id);
        await createNodeRuns(db, run.id, ["trigger", "agent"]);
        await createNodeRuns(db, run.id, ["trigger"]);
        await updateNodeRun(db, run.id, "agent", {
          status: "waiting",
          waitKind: "run",
          waitRef: "r-1",
        });
        await updateNodeRun(db, run.id, "trigger", {
          status: "pending",
          nextAttemptAt: new Date(Date.now() - 1000),
        });
      });
      expect(
        (
          await withSpaceDb(S, (db) => listWaitingNodeRuns(db, { waitKind: "run", waitRef: "r-1" }))
        ).map((n) => n.nodeId),
      ).toEqual(["agent"]);
      expect((await withSpaceDb(S, (db) => listDueNodeRetries(db))).map((n) => n.nodeId)).toContain(
        "trigger",
      );
      expect(
        await withSpaceDb(S, (db) =>
          updateNodeRun(db, run.id, "agent", { status: "succeeded" }, ["running"]),
        ),
      ).toBeNull();
      await expect(
        withSpaceDb(S, (db) => updateNodeRun(db, run.id, "trigger", { status: "waiting" })),
      ).rejects.toSatisfy(violates("automation_node_runs_wait_check"));

      expect(
        await withSpaceDb(S, (db) => finishAutomationRun(db, run.id, "partial")),
      ).toMatchObject({ status: "partial" });
      expect(await withSpaceDb(S, (db) => finishAutomationRun(db, run.id, "failed"))).toBeNull();
      expect(await withSpaceDb(S, (db) => automationSpendSince(db, a.id, new Date(0)))).toBe(0);

      await withSpaceDb(S, (db) => updateAutomation(db, a.id, {}));
      await withSpaceDb(S, (db) => setAutomationEnabled(db, a.id, true));
      const off = await withSpaceDb(S, (db) =>
        disableAutomationsRequiring(db, "research", "Research was switched off"),
      );
      expect(off.map((x) => [x.id, x.enabled, x.disabledReason])).toEqual([
        [a.id, false, "Research was switched off"],
      ]);
    });
  });

  describe("spend", () => {
    it("space and agent week sums; week and day start in the space time zone", async () => {
      const ws = weekStart("America/Sao_Paulo", new Date("2026-11-12T12:00:00Z"));
      expect(ws.toISOString()).toBe("2026-11-09T03:00:00.000Z"); // Monday 00:00 in São Paulo (UTC-3)
      const ds = dayStart("America/Sao_Paulo", new Date("2026-11-12T01:00:00Z"));
      expect(ds.toISOString()).toBe("2026-11-11T03:00:00.000Z");

      const before = await withSpaceDb(S, (db) => spaceSpendSince(db, new Date(0)));
      await withSpaceDb(S, (db) =>
        recordSpend(db, { kind: "router", microusd: 250, estimated: true }),
      );
      expect(await withSpaceDb(S, (db) => spaceSpendSince(db, new Date(0)))).toBe(before + 250);
      expect(
        await withSpaceDb(S, (db) => agentSpendSince(db, agent.id, new Date(0))),
      ).toBeGreaterThanOrEqual(1334);
    });

    it("tenant 0030 / space 0006: kind `voice` counts toward the agent's week", async () => {
      const since = new Date(0);
      const opts = { includeSpend: true };
      const before = await withSpaceDb(S, (db) => agentSpendSince(db, child.id, since, opts));
      const row = await withSpaceDb(S, (db) =>
        recordSpend(db, { kind: "voice", microusd: 400, estimated: false, agentId: child.id }),
      );
      expect(row.kind).toBe("voice");
      expect(await withSpaceDb(S, (db) => agentSpendSince(db, child.id, since, opts))).toBe(
        before + 400,
      );
      await expect(
        withSpaceDb(S, (db) => recordSpend(db, { kind: "bogus" as never, microusd: 1 })),
      ).rejects.toSatisfy(violates("spend_kind_check"));
    });
  });

  describe("channels, pages, audit", () => {
    it("inbound dedup claims once; bindings upsert", async () => {
      const claims = await Promise.all(
        [1, 2, 3].map(() => withSpaceDb(S, (db) => claimInbound(db, "slack", "evt-1"))),
      );
      expect(claims.filter(Boolean)).toHaveLength(1);
      await withSpaceDb(S, (db) =>
        bindChannel(db, { channelId: "slack", conversationKey: "C1:1.2", sessionId: session.id }),
      );
      expect(await withSpaceDb(S, (db) => getChannelBinding(db, "slack", "C1:1.2"))).toMatchObject({
        sessionId: session.id,
      });
    });

    it("deployments get consecutive versions under concurrency; live pointer follows publish", async () => {
      const page = await withSpaceDb(S, (db) =>
        createPage(db, { name: "landing", title: "Landing" }),
      );
      const deps = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          withSpaceDb(S, (db) =>
            createDeployment(db, {
              pageId: page.id,
              checksum: `c${i}`,
              sizeBytes: 10,
              fileCount: 1,
            }),
          ),
        ),
      );
      expect(deps.map((d) => d.version).sort()).toEqual([1, 2, 3, 4, 5]);
      const live = await withSpaceDb(S, (db) => setPageLive(db, page.id, deps[0]!.id));
      expect(live).toMatchObject({ status: "live", liveDeploymentId: deps[0]!.id });
      expect(await withSpaceDb(S, (db) => setPageLive(db, page.id, randomUUID()))).toBeNull();
      expect(await withSpaceDb(S, (db) => unpublishPage(db, page.id))).toMatchObject({
        status: "unpublished",
        liveDeploymentId: null,
      });
      expect(await withSpaceDb(S, (db) => getPage(db, page.id))).toMatchObject({ name: "landing" });
    });

    it("the audit log is append-only", async () => {
      const row = await withSpaceDb(S, (db) =>
        writeAudit(db, {
          actor: { kind: "owner", ref: "u" },
          action: "plugin.toggle",
          target: "plugin:slack",
          detail: { on: true },
        }),
      );
      expect((await withSpaceDb(S, (db) => listAudit(db, { target: "plugin:slack" })))[0]!.id).toBe(
        row.id,
      );
      await expect(
        withSpaceDb(S, (db) => db.run(sql`update audit_log set action = 'x'`)),
      ).rejects.toThrow(/append-only/);
      await expect(withSpaceDb(S, (db) => db.run(sql`delete from audit_log`))).rejects.toThrow(
        /append-only/,
      );
      // SQLite has no TRUNCATE.
      if (!SQLITE) {
        await expect(spaceQ(S, "truncate audit_log")).rejects.toThrow(/append-only/);
      }
    });
  });

  describe("every unique index rejects its duplicate (architecture 15)", () => {
    it("rejects duplicates", async () => {
      // A row as raw SQL on either backend: the app supplies ids (pass `id: undefined` to leave
      // it out), booleans go in as the backend stores them.
      const ins = (table: string, row: Record<string, unknown>) =>
        withSpaceDb(S, (db) =>
          db.run(
            sql`insert into ${sql.id(table)} ${insertValues(
              Object.fromEntries(
                Object.entries({ id: randomUUID(), ...row }).map(([k, v]) => [
                  k,
                  typeof v === "boolean" ? bool.enc(v, db.kind) : v,
                ]),
              ),
            )}`,
          ),
        );
      await expectDuplicate("agents_slug_live_uq", () =>
        ins("agents", { name: "x", slug: "lead" }),
      );
      await expectDuplicate("skills_name_unique", () =>
        ins("skills", { name: "build-site", description: "d" }),
      );
      await ins("workspaces", { name: "w1", source_kind: "path", source_path: "/x" });
      await expectDuplicate("workspaces_name_live_uq", () =>
        ins("workspaces", { name: "w1", source_kind: "path", source_path: "/y" }),
      );
      await expectDuplicate("credentials_plugin_slot_uq", () =>
        withSpaceDb(S, (db) =>
          createCredential(db, {
            label: "other",
            type: "token",
            pluginId: "slack",
            slot: "botToken",
            ...secretBag(),
          }),
        ),
      );
      await expectDuplicate("credentials_label_unique", () =>
        withSpaceDb(S, (db) =>
          createCredential(db, { label: "gh", type: "token", ...secretBag() }),
        ),
      );
      // runs: one active per session, idempotency key
      const s = await withSpaceDb(S, (db) => createSession(db, { agentId: agent.id }));
      // `seq` comes from the transcript sequence: a Postgres default, app-supplied on SQLite.
      let seq = 1_000_000;
      await ins("runs", { session_id: s.id, agent_id: agent.id, harness: "claude", seq: ++seq });
      await expectDuplicate("runs_one_active_uq", () =>
        ins("runs", {
          session_id: s.id,
          agent_id: agent.id,
          harness: "claude",
          status: "running",
          seq: ++seq,
        }),
      );
      await expectDuplicate("runs_idempotency_uq", () =>
        ins("runs", {
          session_id: s.id,
          agent_id: agent.id,
          harness: "claude",
          status: "failed",
          idempotency_key: "k1",
          seq: ++seq,
        }),
      );
      await expectDuplicate("messages_idempotency_uq", () =>
        ins("messages", {
          session_id: s.id,
          author_kind: "owner",
          idempotency_key: "m1",
          seq: ++seq,
        }),
      );
      const auto = await withSpaceDb(S, (db) => createAutomation(db, { name: "dup" }));
      const autoRun = {
        automation_id: auto.id,
        automation_version: 1,
        graph: "{}",
        trigger_type: "core.manual",
        trigger_key: "k",
      };
      await ins("automation_runs", autoRun);
      await expectDuplicate("automation_runs_trigger_uq", () => ins("automation_runs", autoRun));
      await expectDuplicate("pages_name_unique", () =>
        ins("pages", { name: "landing", title: "t" }),
      );
      const page = (await withSpaceDb(S, (db) =>
        db.one<{ id: string }>(sql`select id from pages where name = 'landing'`),
      ))!;
      await expectDuplicate("page_deployments_page_version_uq", () =>
        ins("page_deployments", {
          page_id: page.id,
          version: 1,
          checksum: "c",
          size_bytes: 1,
          file_count: 1,
        }),
      );
      // An agent has many chats, but one default chat.
      await expectDuplicate("threads_default_uq", () =>
        ins("threads", { kind: "agent", agent_id: agent.id, is_default: true }),
      );
      await expectDuplicate("sessions_thread_segment_uq", () =>
        ins("sessions", {
          agent_id: agent.id,
          thread_id: session.threadId,
          segment_index: 0,
          started_reason: "first",
        }),
      );
      await expectDuplicate("channel_inbound_channel_id_external_id_pk", () =>
        ins("channel_inbound", { id: undefined, channel_id: "slack", external_id: "evt-1" }),
      );
    });
  });
});
