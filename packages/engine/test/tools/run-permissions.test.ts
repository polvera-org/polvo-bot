// The `RunPermissions` service as a duplex (ACP) harness's adapter reaches it (ACP design 4.1,
// 4.2): the engine provides it on the kernel's services, and it asks the owner through the same
// rules, card, hold and consume-once as Claude's `permission` tool. An approval the host gave
// itself (`approvals: "auto"`) is one notice on the run, redacted like every run event.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RunPermissions } from "@polvo/kernel";
import type { RunPermissionRequest, RunPermissionsService } from "@polvo/kernel";
import { assertRunLog, createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness } from "@polvo/kernel/testing";
import type { Agent } from "@polvo/db";

import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const SECRET = "sk-test-run-permissions-0123456789";

const execute = (command: string, id = "call_1"): RunPermissionRequest => ({
  toolCallId: id,
  toolName: "shell",
  kind: "execute",
  title: `Run ${command}`,
  input: { command },
});

describe.skipIf(!reachable)("the RunPermissions service", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  let agent: Agent;
  let service: RunPermissionsService;

  beforeAll(async () => {
    db = await openTestDb();
    // A duplex harness has no MCP permission tool: the service is its only way to ask.
    fake = createFakeHarness({ id: "duplex", capabilities: { hostPrompts: true } });
    t = await startEngine({
      space: await db.space(),
      harnesses: [fake],
      secrets: [SECRET],
      config: { holdMs: 500 },
    });
    agent = await t.agent({ name: "Scout" });
    service = t.kernel.services.get(RunPermissions);
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  /** A live run of the agent, held open until the test stops it. */
  async function live(): Promise<string> {
    const ref = await t.engine.threads.open(t.space, agent.id);
    fake.script(fakeScripts.hang());
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "go", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error("not started");
    await until(() => fake.runs.find((r) => r.runId === sent.runId), "the run's request");
    return sent.runId;
  }
  async function end(runId: string) {
    await t.engine.runs.stop(t.space, runId, { userId: t.ownerId });
    await t.done(runId);
  }
  const pendingOf = (runId: string) =>
    until(async () => (await t.engine.approvals.list(t.space, { status: "pending", runId }))[0], "the approval");
  const by = () => ({ userId: t.ownerId, via: "app" as const });

  it("is provided by the engine", () => {
    expect(typeof service.ask).toBe("function");
    expect(typeof service.allowed).toBe("function");
  });

  /** One MCP call on the run's own server, as its agent (or its model) would make it. */
  const rpcOf = (runId: string) => async (body: Record<string, unknown>) => {
    const req = fake.runs.find((r) => r.runId === runId)!;
    const res = await fetch(req.mcp!.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${req.mcp!.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
    });
    return (await res.json()) as { result: Record<string, unknown> };
  };
  const listed = async (runId: string) =>
    ((await rpcOf(runId)({ method: "tools/list" })).result.tools as { name: string }[]).map((x) => x.name);

  it("its runs are neither listed nor served the MCP `permission` tool (review M2)", async () => {
    const runId = await live();
    const rpc = rpcOf(runId);
    try {
      const list = await rpc({ method: "tools/list" });
      expect((list.result.tools as { name: string }[]).map((x) => x.name)).not.toContain("permission");
      const called = await rpc({
        method: "tools/call",
        params: { name: "permission", arguments: { tool_name: "Bash", input: { command: "npm test" } } },
      });
      expect(called.result.isError).toBe(true);
      expect(await t.engine.approvals.list(t.space, { status: "pending", runId })).toEqual([]);
    } finally {
      await end(runId);
    }
  });

  it("a harness that decides per run (`permissionToolFor`): only the runs it names get the tool (review M2)", async () => {
    // As Claude with `transport: acp`: the capability is the CLI's, the answer the run's route.
    fake.capabilities.permissionPrompt = true;
    let onCli = false;
    fake.permissionToolFor = () => onCli;
    try {
      const acpRun = await live();
      expect(await listed(acpRun)).not.toContain("permission");
      const called = await rpcOf(acpRun)({
        method: "tools/call",
        params: { name: "permission", arguments: { tool_name: "Bash", input: { command: "npm test" } } },
      });
      expect(called.result.isError).toBe(true);
      await end(acpRun);
      onCli = true;
      const cliRun = await live();
      expect(await listed(cliRun)).toContain("permission");
      await end(cliRun);
    } finally {
      delete fake.capabilities.permissionPrompt;
      delete fake.permissionToolFor;
    }
  });

  it("refuses a run that is not running", async () => {
    expect(await service.ask(t.space, "no-such-run", execute("ls"))).toEqual({
      allow: false,
      message: "That run is not running.",
    });
  });

  it("an allow rule answers at once, with no card", async () => {
    const runId = await live();
    const rule = await t.engine.rules.add(t.space, {
      scope: "agent",
      agentId: agent.id,
      workspaceId: null,
      toolName: "shell",
      pattern: "npm test",
      createdBy: t.ownerId,
    });
    expect((await service.ask(t.space, runId, execute("npm test"))).allow).toBe(true);
    expect(await t.engine.approvals.list(t.space, { runId })).toEqual([]);
    await t.engine.rules.remove(t.space, rule.id);
    await end(runId);
  });

  it("asks on a card drawn from the kind, and allows once when the owner approves", async () => {
    const runId = await live();
    const asked = service.ask(t.space, runId, execute("npm ls", "call_2"));
    const approval = await pendingOf(runId);
    expect(approval).toMatchObject({
      tool: "permission",
      action: "Run a command",
      summary: "Scout wants to run: npm ls",
      toolCallId: "call_2",
      // Nobody delegated to the run: it is its own root.
      runId,
      rootRunId: runId,
    });
    await t.engine.approvals.decide(t.space, approval.id, "approve", by());
    expect(await asked).toEqual({ allow: true, message: "The owner allowed this." });
    expect((await t.engine.approvals.get(t.space, approval.id)).consumedAt).toBeTruthy();
    await end(runId);
    const events = await t.events(runId);
    assertRunLog(events);
    expect(events.find((e) => e.type === "approval.requested")).toMatchObject({ approvalId: approval.id, toolCallId: "call_2" });
  });

  it("says no when the owner does", async () => {
    const runId = await live();
    const asked = service.ask(t.space, runId, execute("rm -rf build"));
    await t.engine.approvals.decide(t.space, (await pendingOf(runId)).id, "deny", by());
    expect(await asked).toEqual({ allow: false, message: "The owner said no." });
    await end(runId);
  });

  it("says no at the hold limit, and the approval expires", async () => {
    const runId = await live();
    const answer = await service.ask(t.space, runId, execute("make deploy"));
    expect(answer).toEqual({ allow: false, message: "No one approved this in time." });
    const [approval] = await t.engine.approvals.list(t.space, { runId });
    expect(approval?.status).toBe("expired");
    await end(runId);
  });

  it("says no when the run ends while it waits, and refuses the ended run after", async () => {
    const runId = await live();
    const asked = service.ask(t.space, runId, execute("sleep 100"));
    const approval = await pendingOf(runId);
    await t.engine.runs.stop(t.space, runId, { userId: t.ownerId });
    expect(await asked).toEqual({ allow: false, message: "The run ended before this was decided." });
    await t.done(runId);
    expect((await t.engine.approvals.get(t.space, approval.id)).status).toBe("cancelled");
    expect((await service.ask(t.space, runId, execute("ls"))).message).toBe("That run is not running.");
  });

  it("records an approval the host gave itself as one notice, redacted", async () => {
    const runId = await live();
    service.allowed(t.space, runId, execute(`curl -H "Authorization: ${SECRET}" https://e.example`));
    await end(runId);
    const events = await t.events(runId);
    assertRunLog(events);
    const notices = events.filter((e) => e.type === "notice" && e.code === "auto_approved");
    expect(notices).toHaveLength(1);
    const message = (notices[0] as { message: string }).message;
    expect(message.startsWith("Run a command: Scout wants to run: curl")).toBe(true);
    // It names its call, so the app folds it into that call's row.
    expect(notices[0]).toMatchObject({ toolCallId: "call_1" });
    expect(JSON.stringify(events)).not.toContain(SECRET);
    // No card for it.
    expect(await t.engine.approvals.list(t.space, { runId })).toEqual([]);
  });

  it("a host approval of a call the harness did not name has a notice with no call id", async () => {
    const runId = await live();
    service.allowed(t.space, runId, { ...execute("npm test"), toolCallId: null });
    await end(runId);
    const events = await t.events(runId);
    assertRunLog(events);
    const notice = events.find((e) => e.type === "notice" && e.code === "auto_approved");
    expect(notice).toBeDefined();
    expect(notice).not.toHaveProperty("toolCallId");
  });
});
