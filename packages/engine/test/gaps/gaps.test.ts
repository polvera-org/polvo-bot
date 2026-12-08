// The engine-gaps step: one focused check per gap the engine closed.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Budget, Redact, createServices } from "@polvo/kernel";
import type { BudgetService, SpaceRef } from "@polvo/kernel";
import { createFakeHarness, createFakeLauncher, fakeScripts } from "@polvo/kernel/testing";
import {
  agentSpendSince,
  createRun,
  createSession,
  getApproval,
  getRun,
  getThread,
  listChildRuns,
  listChildSessions,
  listPermissionRules,
  markRunRunning,
  setRunProcess,
} from "@polvo/db";
import { z } from "zod";

import {
  EngineError,
  HELPER_SESSION_REFUSAL,
  createDbRuleStore,
  createFileRuleStore,
} from "../../src/index.js";
import type { RouterRequest } from "../../src/index.js";
import { owner, startEngine, until } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { handOff, ofType, startTeam } from "../delegation/support.js";
import type { Team } from "../delegation/support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** A process that leads its own group and runs until stopped, like a harness CLI. */
function longRunner() {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  return child;
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const exited = (pid: number) => until(() => !alive(pid), `process ${pid} to exit`, 15_000);

// Gap 10's check of the stop itself (which group is stopped, which is left) moved to
// packages/kernel/test/launcher.test.ts with the code: it is the local launcher's `reap`.

describe.skipIf(!reachable)("engine gaps", () => {
  let db: TestDb;
  let t: Team;
  const routed: RouterRequest[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    t = await startTeam({
      space: await db.space(),
      config: { holdMs: 150 },
      router: {
        pick(_space, request) {
          routed.push(request);
          return Promise.resolve({
            harness: "fake",
            model: null,
            source: "router",
            reason: "picked for the test",
            costMicrousd: 500,
          });
        },
      },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("gap 20: provide() registers Budget and Redact, and keeps a host's own", async () => {
    const fresh = createServices();
    const handle = t.engine.provide(fresh);
    expect(fresh.maybe(Budget)).toBeDefined();
    expect(fresh.maybe(Redact)).toBe(t.redactor);
    await handle.dispose();
    expect(fresh.maybe(Budget)).toBeUndefined();

    const host = createServices();
    const own = { record: () => Promise.resolve() } as unknown as BudgetService;
    host.provide(Budget, own);
    const again = t.engine.provide(host);
    expect(host.maybe(Budget)).toBe(own);
    expect(host.maybe(Redact)).toBe(t.redactor);
    await again.dispose();
    // Disposing the engine's handles leaves the host's own in place.
    expect(host.maybe(Budget)).toBe(own);
  });

  it("gap 17: openSpace calls an extension's recovery hook, and a failing one does not stop it", async () => {
    const calls: string[] = [];
    t.engine.extend({
      name: "gaps-recovery",
      recoverSpace(space) {
        calls.push(space.id);
        return Promise.resolve();
      },
    });
    t.engine.extend({
      name: "gaps-recovery-broken",
      recoverSpace: () => Promise.reject(new Error("broken hook")),
    });
    // The host calling delegation's own hook first is harmless.
    await t.delegation.recoverSpace(t.space);
    const report = await t.engine.openSpace(t.space);
    expect(calls).toEqual([t.space.id]);
    expect(report).toMatchObject({ runs: [], approvals: [] });
    expect(t.log.text()).toContain("an extension could not recover the space");
  });

  it("gap 18: a host tool's description can depend on the run", async () => {
    t.engine.extend({
      name: "gaps-describe",
      hostTools: [
        {
          name: "gaps_named",
          description: "Fallback.",
          describe: (scope) => `For ${scope.agentName}.`,
          input: z.object({}),
          call: () => Promise.resolve({ ok: true, output: {} }),
        },
        {
          name: "gaps_broken",
          description: "Fallback.",
          describe: () => Promise.reject(new Error("nope")),
          input: z.object({}),
          call: () => Promise.resolve({ ok: true, output: {} }),
        },
      ],
    });
    const lead = await t.member("Lead");
    t.script(lead, fakeScripts.hang());
    const sent = await t.ask(lead);
    const req = await until(() => t.fake.runs.find((r) => r.runId === sent.runId), "request");
    const res = await fetch(req.mcp!.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${req.mcp!.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const { result } = (await res.json()) as {
      result: { tools: { name: string; description: string }[] };
    };
    const by = Object.fromEntries(result.tools.map((x) => [x.name, x.description]));
    expect(by.gaps_named).toBe(`For ${lead.name}.`);
    expect(by.gaps_broken).toBe("Fallback.");
    await t.engine.runs.stop(t.space, sent.runId, { userId: t.ownerId });
    await t.done(sent.runId);
  });

  it("gaps 3, 7, 15: a helper with no harness of its own is routed, and its spend is its own", async () => {
    const since = new Date(Date.now() - 1000);
    const lead = await t.member("Lead");
    const pinned = await t.member("Pinned");
    const open = await t.member("Open", { harness: null });
    await t.line(lead, pinned, open);
    t.script(lead, [...handOff(pinned, "pinned task").slice(0, 1), ...handOff(open, "open task")]);
    routed.length = 0;
    const sent = await t.ask(lead);
    expect((await t.done(sent.runId)).state).toBe("succeeded");

    const names = routed.map((r) => r.agent.name);
    expect(names).toContain(open.name);
    expect(names).not.toContain(pinned.name);

    const children = await listChildRuns(t.space, sent.runId);
    expect(children).toHaveLength(2);
    expect(children.every((c) => c.origin === "delegation")).toBe(true);
    expect((await getRun(t.space, sent.runId))!.origin).toBe("owner");

    // The router's cost for the helper counts toward the helper's week, not the caller's.
    const spent = await agentSpendSince(t.space, open.id, since, { includeSpend: true });
    expect(spent).toBeGreaterThanOrEqual(500);
  });

  it("gaps 3, 14: a helper's approval belongs to the root thread, which waits on it", async () => {
    const tools = { allowedTools: ["test_post"] };
    const lead = await t.member("Lead", tools);
    const leaf = await t.member("Leaf", tools);
    await t.line(lead, leaf);
    t.script(lead, handOff(leaf, "post it"));
    t.script(leaf, fakeScripts.approval("test_post", { text: "gap 14" }, "posted"));
    const sent = await t.ask(lead);
    const asked = await until(
      async () => ofType(await t.events(sent.runId), "approval.requested")[0],
      "the helper's approval",
    );
    const listed = await t.engine.approvals.list(t.space, {
      status: "pending",
      threadId: sent.threadId,
    });
    expect(listed.map((a) => a.id)).toEqual([asked.approvalId]);
    expect(listed[0]!.threadId).toBe(sent.threadId);
    await until(
      async () => (await getThread(t.space, sent.threadId))?.state === "waiting",
      "the thread to wait on the owner",
    );
    const row = await getApproval(t.space, asked.approvalId);
    expect(row?.origin).toBe("delegation");

    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", {
      userId: t.ownerId,
      via: "app",
    });
    expect((await t.done(sent.runId)).state).toBe("succeeded");
  });

  it("gap 16: session actions on a helper's session are refused with a typed reason", async () => {
    const lead = await t.member("Lead");
    const wren = await t.member("Wren");
    await t.line(lead, wren);
    t.script(lead, handOff(wren, "a small thing"));
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const [helper] = await listChildSessions(t.space, sent.sessionId);
    expect(helper).toBeDefined();
    const by = { userId: t.ownerId };
    const refused = (p: Promise<unknown>) =>
      p.then(
        () => {
          throw new Error("expected a refusal");
        },
        (err: unknown) => {
          expect(err).toBeInstanceOf(EngineError);
          expect(err).toMatchObject({
            code: "refused",
            detail: { reason: HELPER_SESSION_REFUSAL, rootSessionId: sent.sessionId },
          });
        },
      );
    await refused(t.engine.sessions.commit(t.space, helper!.id, { message: "m", by }));
    await refused(t.engine.sessions.discard(t.space, helper!.id, { confirm: true, by }));
    await refused(t.engine.sessions.requestPr(t.space, helper!.id, { by }));
  });

  it("gap 19: a refused hand-off leaves a notice in the caller's log", async () => {
    const lead = await t.member("Lead");
    const stranger = await t.member("Stranger");
    // A caller with a line to someone, asking someone else.
    await t.line(lead, await t.member("Wren"));
    t.script(lead, handOff(stranger, "no line to it"));
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const notices = ofType(await t.events(sent.runId), "notice");
    expect(notices.map((n) => n.code)).toContain("delegation_refused");
  });

  it("gap 2: the default rule store is the database", async () => {
    const agent = await t.member("Ruled");
    const rule = await t.engine.rules.add(t.space, {
      scope: "agent",
      agentId: agent.id,
      workspaceId: null,
      toolName: "Bash",
      pattern: "npm test",
      createdBy: t.ownerId,
    });
    const rows = await listPermissionRules(t.space);
    expect(rows.map((r) => r.id)).toContain(rule.id);
    expect(await t.engine.rules.remove(t.space, rule.id)).toBe(true);
    expect(await t.engine.rules.remove(t.space, "not-a-uuid")).toBe(false);
  });

  it("gap 2: rules kept in the old file are imported once", async () => {
    const space: SpaceRef = await db.space();
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-rules-")));
    const file = path.join(dir, "policy.json");
    try {
      const agent = await startEngine({ space, harnesses: [createFakeHarness()] });
      try {
        const a = await agent.agent({ name: "Old" });
        const legacy = createFileRuleStore(() => file);
        const kept = await legacy.add(space, {
          scope: "agent",
          agentId: a.id,
          workspaceId: null,
          toolName: "Bash",
          pattern: "ls",
          createdBy: "u",
        });
        // A rule for an agent that no longer exists is skipped, not fatal.
        await legacy.add(space, {
          scope: "agent",
          agentId: "00000000-0000-4000-8000-000000000000",
          workspaceId: null,
          toolName: "Bash",
          pattern: "pwd",
          createdBy: "u",
        });
        const before = readFileSync(file, "utf8");

        const store = createDbRuleStore({ legacyFile: () => file });
        const listed = await store.list(space);
        expect(listed).toMatchObject([{ id: kept.id, pattern: "ls", agentId: a.id }]);
        expect(existsSync(file)).toBe(false);
        expect(readFileSync(`${file}.imported`, "utf8")).toBe(before);
        // Another process later: nothing left to import, nothing doubled.
        expect(await createDbRuleStore({ legacyFile: () => file }).list(space)).toHaveLength(1);
      } finally {
        await agent.dispose();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gap 11: the harness says whether it answers permission prompts", async () => {
    const space = await db.space();
    const says = createFakeHarness({ id: "says", capabilities: { permissionPrompt: true } });
    const denies = createFakeHarness({ id: "denies", capabilities: { permissionPrompt: false } });
    const e = await startEngine({
      space,
      harnesses: [says, denies],
    });
    try {
      const listed = async (harness: ReturnType<typeof createFakeHarness>) => {
        const agent = await e.agent({ harness: harness.id });
        harness.script(fakeScripts.hang());
        const ref = await e.engine.threads.open(e.space, agent.id);
        const sent = await e.engine.threads.send(e.space, ref.threadId, {
          text: "go",
          origin: owner(e.ownerId),
        });
        if (sent.kind !== "started") throw new Error("not started");
        const req = await until(() => harness.runs.find((r) => r.runId === sent.runId), "request");
        const res = await fetch(req.mcp!.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${req.mcp!.token}`,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
        const body = (await res.json()) as { result: { tools: { name: string }[] } };
        await e.engine.runs.stop(e.space, sent.runId, { userId: e.ownerId });
        await e.done(sent.runId);
        return body.result.tools.map((x) => x.name);
      };
      expect(await listed(says)).toContain("permission");
      expect(await listed(denies)).not.toContain("permission");
    } finally {
      await e.dispose();
    }
  });

  it("gap 10: recovery stops the recorded harness of an interrupted run", async () => {
    const space = await db.space();
    const first = await startEngine({ space, harnesses: [createFakeHarness()] });
    let pid: number | undefined;
    try {
      const agent = await first.agent();
      const session = await createSession(first.space, { agentId: agent.id });
      const created = await createRun(first.space, {
        sessionId: session.id,
        agentId: agent.id,
        harness: "fake",
      });
      if (!created.ok) throw new Error("not created");
      const runId = created.run.id;
      await markRunRunning(first.space, runId);
      // Started after its run row, as the engine starts a harness: `reap` refuses a process older
      // than the row (a reused pid), so starting it before would hang on how long the setup took.
      pid = longRunner().pid!;
      await setRunProcess(first.space, runId, { pid, command: process.execPath });
      first.crash();

      const second = await startEngine({
        space,
        harnesses: [createFakeHarness()],
        dataDir: first.dataDir,
      });
      try {
        expect(second.recovered.runs).toContain(runId);
        expect(second.recovered.processes).toEqual([runId]);
        await exited(pid);
        expect((await getRun(second.space, runId))!.status).toBe("failed");
      } finally {
        await second.dispose();
      }
    } finally {
      if (pid !== undefined && alive(pid)) process.kill(-pid, "SIGKILL");
      await first.dispose().catch(() => undefined);
    }
  });

  it("gap 10: recovery asks the engine's launcher to reap the run's harness, by label, pid and binary", async () => {
    const space = await db.space();
    const first = await startEngine({ space, harnesses: [createFakeHarness()] });
    try {
      const agent = await first.agent();
      const session = await createSession(first.space, { agentId: agent.id });
      const created = await createRun(first.space, { sessionId: session.id, agentId: agent.id, harness: "fake" });
      if (!created.ok) throw new Error("not created");
      const runId = created.run.id;
      await markRunRunning(first.space, runId);
      await setRunProcess(first.space, runId, { pid: 424242, command: "/opt/polvo-harness/claude" });
      first.crash();

      const launcher = createFakeLauncher({ reap: () => "stopped" });
      const second = await startEngine({
        space,
        harnesses: [createFakeHarness()],
        dataDir: first.dataDir,
        launcher,
      });
      try {
        expect(launcher.calls).toContainEqual({
          kind: "reap",
          orphan: {
            label: `run:${runId}`,
            pid: 424242,
            command: "/opt/polvo-harness/claude",
            since: expect.any(Date),
            graceMs: 300,
          },
        });
        expect(second.recovered.processes).toEqual([runId]);
      } finally {
        await second.dispose();
      }
    } finally {
      await first.dispose().catch(() => undefined);
    }
  });
});
