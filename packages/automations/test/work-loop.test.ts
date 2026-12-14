// The catalog's Work loop on the core read steps (#643), run by its own schedule against the test
// database: an hour with nothing to do (someone is working, outside the hours, too much waits on
// the owner) wakes no agent run and leaves no card; a free hour wakes the main agent once. And a
// copy installed before the read steps, calling `work_status`, is moved on when the space opens.
import { randomUUID } from "node:crypto";

import { MAIN_AGENT_REF } from "@polvo/base";
import { bundles } from "@polvo/bundles";
import {
  createApproval,
  createAutomation,
  createChild,
  createThread,
  getAutomation,
  getOrCreateDefaultThread,
  setChildState,
} from "@polvo/db";
import { insertFixtureRun, insertFixtureSession, updateRows } from "@polvo/db/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { RETIRED_TOOL_REASON, automationHash, editedSkillReason } from "../src/index.js";
import type { AutomationsDeps } from "../src/index.js";
import { databaseAvailable, openTestDb, SKIP_MESSAGE, type TestDb } from "./support/db.js";
import { edge, graph, node } from "./support/graphs.js";
import { statuses } from "./support/run.js";
import { createWorld, type World } from "./support/world.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const LOOP = "core/hourly-work-loop";
const BRIEF = "core/morning-brief";
const OWNER = "owner-1";
// Maceió is UTC-3 all year: 15:00 UTC is 12:00 there, 05:00 UTC is 02:00.
const NOON = "2031-03-03T14:59:50.000Z";

describe.skipIf(!available)("the Work loop on the read steps (#643)", () => {
  let db: TestDb;
  let w: World;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db.cleanup();
  });
  afterEach(async () => {
    await w.dispose();
  });

  async function world(now = NOON, o: { refreshSkills?: AutomationsDeps["refreshSkills"] } = {}) {
    w = await createWorld(db, { plugins: [bundles], timezone: "America/Maceio", now, ...o });
    w.fakes.sessions.setMainAgent(w.space, w.agentId);
  }

  /** `n` children a lead started today (`spawn`): what the loop's daily cap counts. */
  async function childrenToday(n: number) {
    const lead = await getOrCreateDefaultThread(w.space, w.agentId);
    for (let i = 0; i < n; i++) {
      const thread = await createThread(w.space, {
        agentId: w.agentId,
        origin: "child",
        parentThreadId: lead.id,
      });
      const c = await createChild(w.space, {
        parentThreadId: lead.id,
        childThreadId: thread.id,
        kind: "independent",
        title: `Child ${i}`,
        task: "t",
        baseSha: null,
        grants: { tools: [], credentials: [] },
        spawnedByRunId: null,
      });
      // Finished, so the hour is free: only the cap speaks. Started today on the world's clock.
      await setChildState(w.space, c.id, "reported");
      await updateRows(w.space, "children", { id: c.id }, { created_at: w.clock.now() });
    }
  }

  /** The catalog's routine, installed and switched on by the owner. */
  async function installed(key: string): Promise<string> {
    const view = await w.automations.install(w.space, "bundles", key, {});
    const id = view.automation.id;
    await w.automations.update(w.space, id, { enabled: true, by: { userId: OWNER } });
    return id;
  }

  /** The next hourly slot fires; answers the run's steps by status. */
  async function nextHour(id: string) {
    w.clock.advance(15_000);
    await w.automations.tick();
    await w.automations.idle();
    const [run] = await w.automations.listRuns(w.space, id);
    const detail = await w.automations.getRun(w.space, run!.id);
    return detail!;
  }

  const agentRuns = () => w.fakes.runs.started.map((s) => s.input.agentId);

  /** A run of another agent's chat, going now: someone is working. */
  async function someoneWorking() {
    const sessionId = randomUUID();
    await insertFixtureSession(w.space, { id: sessionId, agentId: w.agentId, originKind: "owner" });
    await insertFixtureRun(w.space, {
      id: randomUUID(),
      sessionId,
      agentId: w.agentId,
      harness: "fake",
      status: "running",
    });
  }

  it("a free hour wakes the main agent once, in its own chat, with the limits in the prompt", async () => {
    await world();
    const id = await installed(LOOP);
    const run = await nextHour(id);
    expect(statuses(run)).toMatchObject({
      working: "succeeded",
      runs: "succeeded",
      waiting: "succeeded",
      idle: "succeeded",
      from: "succeeded",
      until: "succeeded",
      cap: "succeeded",
      owner: "succeeded",
      loop: "succeeded",
    });
    expect(agentRuns()).toEqual([w.agentId]);
    const prompt = w.fakes.runs.started[0]!.input.prompt;
    expect(prompt).toContain("(today is 2031-03-03)");
    expect(prompt).toContain("Children started today: 0 of 8;");
    expect(prompt).toContain("`work-loop.md` in the shared memory folder");
  });

  it.each([
    ["someone is working", NOON, someoneWorking, "idle"],
    [
      "it is 02:00 in the space's time zone",
      "2031-03-03T04:59:50.000Z",
      () => Promise.resolve(),
      "from",
    ],
    [
      "it is 22:00 in the space's time zone",
      "2031-03-04T00:59:50.000Z",
      () => Promise.resolve(),
      "until",
    ],
    ["eight children were started today, the daily cap", NOON, () => childrenToday(8), "cap"],
    [
      "it is 05:00 in the space's time zone, the last hour before the loop's day",
      "2031-03-03T07:59:50.000Z",
      () => Promise.resolve(),
      "from",
    ],
    [
      "six things wait on the owner",
      NOON,
      async () => {
        for (let i = 0; i < 6; i++)
          await createApproval(w.space, {
            originKind: "run",
            action: "Post",
            summary: "post",
            binding: null,
            expiresInMs: 3_600_000,
          });
      },
      "owner",
    ],
  ] as const)(
    "an hour with nothing to do wakes no agent run: %s",
    async (_why, now, arrange, stopsAt) => {
      await world(now);
      const id = await installed(LOOP);
      await arrange();
      const run = await nextHour(id);
      // The branch that says no ends the path: the prompt step is skipped, no agent run starts.
      expect(statuses(run)[stopsAt]).toBe("succeeded");
      expect(run.nodes.find((n) => n.nodeId === stopsAt)?.port).toBe("false");
      expect(statuses(run).loop).toBe("skipped");
      expect(agentRuns()).toEqual([]);
      // Quiet: only read steps and branches ran, so the routine's thread gets no card.
      expect(w.fakes.sessions.messages.filter((m) => m.msg.card)).toEqual([]);
    },
  );

  it.each([
    ["seven children were started today, one under the cap", NOON, () => childrenToday(7)],
    [
      "it is 06:00 in the space's time zone, the first hour of the loop's day",
      "2031-03-03T08:59:50.000Z",
      () => Promise.resolve(),
    ],
    [
      "it is 21:00 in the space's time zone, the last hour of the loop's day",
      "2031-03-04T23:59:50.000Z",
      () => Promise.resolve(),
    ],
  ] as const)(
    "the edge of each limit still wakes the main agent: %s",
    async (_why, now, arrange) => {
      await world(now);
      const id = await installed(LOOP);
      await arrange();
      const run = await nextHour(id);
      for (const branch of ["idle", "from", "until", "cap", "owner"])
        expect(run.nodes.find((n) => n.nodeId === branch)?.port, branch).toBe("true");
      expect(statuses(run).loop).toBe("succeeded");
      expect(agentRuns()).toEqual([w.agentId]);
    },
  );

  it("the Morning brief reads the same steps and wakes the main agent whatever is in flight", async () => {
    await world("2031-03-03T10:59:50.000Z"); // 08:00 in Maceió
    const id = await installed(BRIEF);
    await someoneWorking();
    w.clock.advance(15_000);
    await w.automations.tick();
    await w.automations.idle();
    const [run] = await w.automations.listRuns(w.space, id);
    const detail = (await w.automations.getRun(w.space, run!.id))!;
    expect(statuses(detail)).toEqual({
      when: "succeeded",
      working: "succeeded",
      runs: "succeeded",
      waiting: "succeeded",
      brief: "succeeded",
    });
    expect(w.fakes.runs.started[0]!.input.prompt).toContain("Working now: 1 runs, 0 children;");
  });

  describe("a copy from before the read steps, calling work_status", () => {
    /** The Work loop v5's shape: a `work_status` step, a branch on its `go`, the prompt. */
    const v5 = graph(
      [
        node("when", "core.schedule", { at: "every 1h" }),
        node("status", "core.call_tool", {
          tool: "work_status",
          input: { dailyChildCap: 8, requireGoals: true },
        }),
        node("go", "core.branch", { left: "{{nodes.status.output.go}}", op: "eq", right: "true" }),
        node("loop", "core.prompt_agent", {
          agentId: MAIN_AGENT_REF,
          thread: "agent",
          prompt: "Work loop. {{nodes.status.output.why}}",
        }),
      ],
      [edge("when", "status"), edge("status", "go"), edge("go:true", "loop")],
    );

    async function oldCopy(o: { edited?: boolean; enabled?: boolean } = {}) {
      const name = "Work loop";
      const description = "";
      const hash = automationHash({ name, description, graph: v5 });
      const row = await createAutomation(w.space, {
        name,
        description,
        enabled: o.enabled ?? true,
        graph: v5,
        triggerType: "core.schedule",
        sourcePlugin: "bundles",
        sourceKey: LOOP,
        sourceVersion: "5",
        sourceHash: o.edited ? "the hash it was installed with" : hash,
        contentHash: hash,
        updatedBy: OWNER,
        enabledBy: o.enabled === false ? null : OWNER,
      });
      return row.id;
    }

    it("never edited: takes the new version when the space opens, still on and still the owner's", async () => {
      await world();
      const id = await oldCopy();
      await w.restart();
      const row = (await getAutomation(w.space, id))!;
      expect(row.sourceVersion).toBe("6");
      expect(row.contentHash).toBe(row.sourceHash);
      expect([row.enabled, row.updatedBy, row.enabledBy]).toEqual([true, OWNER, OWNER]);
      const types = (row.graph as { nodes: { type: string }[] }).nodes.map((n) => n.type);
      expect(types).not.toContain("core.call_tool");
      expect(types).toContain("core.read_agents_working");
      // Opening again changes nothing.
      await w.restart();
      expect((await getAutomation(w.space, id))!.updatedAt).toEqual(row.updatedAt);
    });

    it("never edited: its skills are brought up to date first, so it never runs under the old skill", async () => {
      const asked: { pluginId: string; skills: string[] }[] = [];
      await world(NOON, {
        refreshSkills: (_space, req) => {
          asked.push(req);
          return Promise.resolve({ updated: req.skills, edited: [] });
        },
      });
      const id = await oldCopy();
      await w.restart();
      expect(asked).toEqual([{ pluginId: "bundles", skills: ["core/work-loop"] }]);
      expect((await getAutomation(w.space, id))!).toMatchObject({
        sourceVersion: "6",
        enabled: true,
      });
    });

    it("never edited, but its skill is the owner's edit of the old one: updated, then switched off with a reason naming the skill", async () => {
      await world(NOON, {
        refreshSkills: () => Promise.resolve({ updated: [], edited: ["work-loop"] }),
      });
      const id = await oldCopy();
      await w.restart();
      const row = (await getAutomation(w.space, id))!;
      expect([row.sourceVersion, row.enabled, row.disabledReason]).toEqual([
        "6",
        false,
        editedSkillReason(["work-loop"]),
      ]);
      expect(row.disabledReason).toContain('"work-loop" is your edited copy');
    });

    it("edited by the owner: switched off with a reason that says what to do, its edits kept", async () => {
      await world();
      const id = await oldCopy({ edited: true });
      await w.restart();
      const row = (await getAutomation(w.space, id))!;
      expect([row.enabled, row.disabledReason, row.sourceVersion]).toEqual([
        false,
        RETIRED_TOOL_REASON,
        "5",
      ]);
      expect(row.graph).toEqual(v5);
    });

    it("made by hand: switched off the same way; one already off is left as it is", async () => {
      await world();
      const made = await createAutomation(w.space, {
        name: "My gate",
        enabled: true,
        graph: v5,
        triggerType: "core.schedule",
        updatedBy: OWNER,
        enabledBy: OWNER,
      });
      const off = await oldCopy({ edited: true, enabled: false });
      const before = (await getAutomation(w.space, off))!;
      await w.restart();
      expect((await getAutomation(w.space, made.id))!).toMatchObject({
        enabled: false,
        disabledReason: RETIRED_TOOL_REASON,
      });
      expect((await getAutomation(w.space, off))!.updatedAt).toEqual(before.updatedAt);
    });
  });
});
