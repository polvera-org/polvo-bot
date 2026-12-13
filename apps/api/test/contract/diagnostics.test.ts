import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  addMember,
  addRunEgress,
  appendMessage,
  appendRunEvents,
  checkpointRunUsage,
  createAgent,
  createAutomation,
  createNodeRuns,
  createRun,
  createSession,
  finishRun,
  fireAutomation,
  getSpace,
  listAudit,
  listMembers,
  updateNodeRun,
} from "@polvo/db";
import { insertGhRun } from "@polvo/db/github";
import type { RunRequest } from "@polvo/kernel";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { spaceRefOf } from "../../src/spaces.js";
import { dbReachable, removeDir, tempDir } from "../e2e/support/stack.js";
import { startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const names = ["logs", "runs", "run", "automations", "system", "usage"].map(
  (name) => `diagnostics_${name}`,
);
const FAKE_SECRET = `ghp_${"a".repeat(36)}`;

async function rpc(mcp: NonNullable<RunRequest["mcp"]>, method: string, params?: unknown) {
  const reply = await fetch(mcp.url, {
    method: "POST",
    headers: { authorization: `Bearer ${mcp.token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  expect(reply.status).toBe(200);
  const body = (await reply.json()) as {
    result: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean };
  };
  return body.result;
}

async function callTool(
  mcp: NonNullable<RunRequest["mcp"]>,
  name: string,
  args: unknown = {},
  error = false,
) {
  const reply = await rpc(mcp, "tools/call", { name, arguments: args });
  expect(Boolean(reply.isError), reply.content?.[0]?.text).toBe(error);
  const text = reply.content![0]!.text;
  expect(Buffer.byteLength(text)).toBeLessThan(64 * 1024);
  return JSON.parse(text) as unknown;
}

describe.skipIf(!(await dbReachable()))("read-only diagnostics through the MCP proxy", () => {
  let m: Manage;
  let statusDir: string;

  beforeAll(async () => {
    statusDir = tempDir("polvo-diagnostic-status-");
    mkdirSync(statusDir, { recursive: true });
    writeFileSync(
      join(statusDir, "status.json"),
      JSON.stringify({
        schema: 1,
        id: "upgrade-example",
        kind: "release",
        state: "succeeded",
        step: "done",
        from: "0.0.0",
        to: "0.0.1",
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
    );
    m = await startManage({
      mode: "fake",
      updates: { statusDir },
      env: { POLVO_LOG_LEVEL: "info" },
      logDestination: { write() {} },
    });
  });

  afterAll(async () => {
    await m?.stop();
    if (statusDir) removeDir(statusDir);
  });

  it("requires owner opt-in, scopes each read, and audits calls without auditing listings", async () => {
    const space = spaceRefOf((await getSpace(m.spaceId))!);
    const owner = (await listMembers(space.id)).find((row) => row.role === "owner")!;
    const origin = { kind: "owner", userId: owner.userId } as const;
    const add = (name: string, canReadDiagnostics?: boolean) =>
      m.c.call<{ id: string; canReadDiagnostics: boolean }>("POST", "/api/agents", {
        name,
        harness: "claude",
        autonomy: false,
        ...(canReadDiagnostics !== undefined ? { canReadDiagnostics } : {}),
      });
    const created = await add("Diagnostics reader");
    expect(created.status, created.text).toBe(201);
    const agentId = created.json.id;
    expect(created.json.canReadDiagnostics).toBe(false);
    const patch = (on: boolean) =>
      m.c.call("PATCH", `/api/agents/${agentId}`, { canReadDiagnostics: on });
    const editorOptions = () => m.c.get("/api/agent-editor/options");
    const ownerOptions = await editorOptions();
    expect(ownerOptions.status).toBe(200);
    expect(ownerOptions.json).toMatchObject({ canManageDiagnostics: true });
    await addMember({ spaceId: space.id, userId: owner.userId, role: "member" });
    try {
      const memberOptions = await editorOptions();
      expect(memberOptions.status).toBe(200);
      expect(memberOptions.json).toMatchObject({ canManageDiagnostics: false });
      expect((await patch(true)).status).toBe(403);
      expect((await add("Refused reader", true)).status).toBe(403);
      expect(await listAudit(space, { action: "agent.diagnostics" })).toEqual([]);
    } finally {
      await addMember({ spaceId: space.id, userId: owner.userId, role: "owner" });
    }

    const thread = await m.composed.engine.threads.open(space, agentId);
    m.fake!.script([{ hang: true }]);
    const started = await m.composed.engine.threads.send(space, thread.threadId, {
      origin,
      text: "Diagnostics contract.",
    });
    if (started.kind !== "started") throw new Error("Test run did not start");
    const mcp = await vi.waitFor(() => {
      const config = m.fake!.runs.find((r) => r.runId === started.runId)?.mcp;
      expect(config).toBeTruthy();
      return config!;
    });
    const listed = async () => (await rpc(mcp, "tools/list")).tools!.map((tool) => tool.name);
    for (const name of names) expect(await listed()).not.toContain(name);
    expect(await listAudit(space, { action: "diagnostics.refused" })).toEqual([]);
    for (const name of names) {
      const refused = await callTool(mcp, name, {}, true);
      expect(refused).toEqual({
        status: "refused",
        reason: "unavailable",
        message: `There is no tool "${name}" in this space.`,
      });
    }
    expect(await listAudit(space, { action: "diagnostics.refused" })).toHaveLength(6);

    const enabled = await patch(true);
    expect(enabled.status, enabled.text).toBe(200);
    expect(enabled.json).toMatchObject({ canReadDiagnostics: true });
    expect(await listed()).toEqual(expect.arrayContaining(names));
    expect(await listAudit(space, { action: "diagnostics.read" })).toEqual([]);
    expect(await listAudit(space, { action: "diagnostics.refused" })).toHaveLength(6);
    expect(await callTool(mcp, "diagnostics_logs", { limit: "bad" }, true)).toMatchObject({
      status: "error",
    });
    expect(await listAudit(space, { action: "diagnostics.refused" })).toHaveLength(7);
    expect((await listAudit(space, { action: "diagnostics.refused" }))[0]?.detail).toMatchObject({
      tool: "diagnostics_logs",
      runId: started.runId,
      reason: "invalid_input",
    });

    const second = await m.c.call<{ id: string }>("POST", "/api/spaces", { name: "Other space" });
    expect(second.status, second.text).toBe(201);
    const other = spaceRefOf((await getSpace(second.json.id))!);
    const foreign = await createAgent(other, { name: "Foreign", slug: "foreign" });
    const foreignSession = await createSession(other, { agentId: foreign.id });
    const foreignRun = await createRun(other, {
      sessionId: foreignSession.id,
      agentId: foreign.id,
      harness: "claude",
    });
    if (!foreignRun.ok) throw new Error("Foreign fixture run did not start");

    const reporter = await createAgent(space, { name: "Reporter", slug: "reporter" });
    const chat = await m.composed.engine.threads.open(space, reporter.id);
    await appendMessage(space, {
      sessionId: chat.sessionId,
      author: { kind: "owner" },
      text: "Full other chat text.",
    });
    const recorded = await createRun(space, {
      sessionId: chat.sessionId,
      agentId: reporter.id,
      harness: "claude",
      origin: "owner",
    });
    if (!recorded.ok) throw new Error("Usage fixture run did not start");
    const runId = recorded.run.id;
    await appendRunEvents(space, runId, [
      {
        seq: 1,
        type: "notice",
        data: { code: "guard_refused", rule: "protected", matchedText: "example" },
      },
      { seq: 2, type: "text.delta", data: { messageId: "m1", text: "Two " } },
      { seq: 3, type: "text.delta", data: { messageId: "m1", text: "pieces." } },
      {
        seq: 4,
        type: "usage.request",
        data: {
          requestIndex: 1,
          mode: "delta",
          inputTokens: 40,
          outputTokens: 10,
          cacheReadTokens: 20,
          cacheWriteTokens: 5,
          costMicrousd: 500,
          estimated: true,
        },
      },
      {
        seq: 5,
        type: "usage.request",
        data: {
          requestIndex: 2,
          mode: "total",
          inputTokens: 80,
          outputTokens: 20,
          costMicrousd: 1000,
          estimated: true,
        },
      },
    ]);
    await addRunEgress(space, [
      {
        runId,
        host: "example.test",
        port: 443,
        allowed: true,
        reason: null,
        connects: 1,
        firstAt: new Date(),
        lastAt: new Date(),
      },
    ]);
    await checkpointRunUsage(space, runId, {
      inputTokens: 80,
      outputTokens: 20,
      apiEquivMicrousd: 1000,
    });
    await finishRun(space, runId, {
      status: "failed",
      endReason: "restart",
      errorMessage: "Restarted",
      report: { note: "Stopped" },
    });

    const automation = await createAutomation(space, { name: "Fixture routine" });
    const fired = await fireAutomation(space, {
      automationId: automation.id,
      triggerType: "core.schedule",
      triggerKey: "fixture",
      skip: "missed",
    });
    const automationRunId = fired!.run.id;
    await createNodeRuns(space, automationRunId, ["step"]);
    await updateNodeRun(space, automationRunId, "step", {
      status: "succeeded",
      output: { answer: "fixture answer" },
    });
    const gh = await insertGhRun(space, {
      kind: "review",
      state: "posted",
      source: "manual",
      harness: "claude",
      fullName: "example/fixture",
      prNumber: 1,
      prTitle: "Fixture change",
      prUrl: "https://example.test/fixture/1",
      headSha: "0".repeat(40),
      fromFork: false,
      findings: [{ title: "Finding" }],
      checks: [],
    });

    const log = m.composed.deps.log;
    log.info({ area: "contract-diag" }, "General fixture");
    log.info({ area: "contract-diag", spaceId: space.id }, `Local fixture ${FAKE_SECRET}`);
    log.info({ area: "contract-diag", spaceId: other.id }, "Foreign fixture");
    const logs = await callTool(mcp, "diagnostics_logs", { area: "contract-diag" });
    expect(logs).toMatchObject({ totalMatched: 2, truncated: false });
    expect(JSON.stringify(logs)).toContain("General fixture");
    expect(JSON.stringify(logs)).toContain("[redacted]");
    expect(JSON.stringify(logs)).not.toContain(FAKE_SECRET);
    expect(JSON.stringify(logs)).not.toContain("Foreign fixture");

    expect(await callTool(mcp, "diagnostics_runs", { agentSlug: reporter.slug })).toMatchObject({
      items: [
        { id: runId, agentName: "Reporter", threadTitle: expect.any(String), endReason: "restart" },
      ],
      nextCursor: null,
    });
    expect(await callTool(mcp, "diagnostics_run", { runId, includeEgress: true })).toMatchObject({
      id: runId,
      endReason: "restart",
      report: { note: "Stopped" },
      guardRefusals: [{ rule: "protected", matchedText: "example" }],
      messages: [{ text: "Full other chat text." }],
      egress: [{ host: "example.test", port: 443, connects: 1 }],
      events: expect.arrayContaining([
        {
          seq: 3,
          at: expect.any(String),
          type: "text.delta",
          data: { messageId: "m1", text: "Two pieces." },
        },
      ]),
    });
    const oversized = await appendMessage(space, {
      sessionId: chat.sessionId,
      author: { kind: "owner" },
      text: "x".repeat(11990) + FAKE_SECRET + "\u0001".repeat(14000),
    });
    const page = await callTool(mcp, "diagnostics_run", {
      threadId: chat.threadId,
      eventLimit: 2,
      messageLimit: 1,
    });
    expect(page).toMatchObject({
      id: runId,
      nextAfterSeq: 2,
      nextBeforeMessageSeq: oversized.message.seq,
    });
    expect(JSON.stringify(page)).not.toContain(FAKE_SECRET.slice(0, 8));
    expect(
      await callTool(mcp, "diagnostics_run", {
        runId,
        eventTypes: ["usage.request"],
        afterSeq: 2,
        beforeMessageSeq: oversized.message.seq,
      }),
    ).toMatchObject({
      messages: [{ text: "Full other chat text." }],
      events: [
        { seq: 4, type: "usage.request" },
        { seq: 5, type: "usage.request" },
      ],
      nextAfterSeq: null,
      nextBeforeMessageSeq: null,
    });
    expect(
      await callTool(mcp, "diagnostics_run", { runId: foreignRun.run.id }, true),
    ).toMatchObject({ reason: "not_found" });
    expect(
      await callTool(mcp, "diagnostics_run", { runId, threadId: thread.threadId }, true),
    ).toMatchObject({ reason: "not_found" });

    expect(await callTool(mcp, "diagnostics_automations", { automationRunId })).toMatchObject({
      steps: [{ nodeId: "step", status: "succeeded", output: { answer: "fixture answer" } }],
    });
    expect(await callTool(mcp, "diagnostics_automations", { ghRunId: gh.id })).toMatchObject({
      github: { id: gh.id, findings: [{ title: "Finding" }], checks: [] },
    });
    const probe = vi.spyOn(m.composed.kernel, "health");
    const recordedHealth = {
      status: "ok",
      message: "Recorded check",
      detail: { probe: "Fixture detail" },
    } as const;
    const status = vi.spyOn(m.composed.kernel, "status").mockReturnValue([
      { pluginId: "claude", enabled: true, state: "ok", requiredBy: [], health: recordedHealth },
      { pluginId: "unchecked", enabled: true, state: "ok", requiredBy: [] },
    ]);
    let system: unknown;
    try {
      system = await callTool(mcp, "diagnostics_system", { refreshHealth: true });
      expect(probe).not.toHaveBeenCalled();
    } finally {
      status.mockRestore();
      probe.mockRestore();
    }
    expect(system).toMatchObject({
      healthRefresh: {
        performed: false,
        message: "No live refresh was performed. Showing recorded plugin health.",
      },
      version: "0.0.0-contract",
      build: null,
      sandcrab: null,
      updates: {
        current: { id: "upgrade-example" },
        history: expect.arrayContaining([
          { kind: "boot", version: "0.0.0-contract", build: null, at: expect.any(String) },
        ]),
      },
      plugins: expect.arrayContaining([
        expect.objectContaining({
          pluginId: "claude",
          health: recordedHealth,
        }),
        expect.objectContaining({ pluginId: "unchecked", health: null }),
      ]),
    });
    expect(await callTool(mcp, "diagnostics_usage", { runId })).toMatchObject({
      granularity: "per_request",
      requestCostBasis: "api_equivalent",
      totals: { costMicrousd: 0, apiEquivMicrousd: 1000, inputTokens: 80 },
      requests: [
        { mode: "delta", cacheReadTokens: 20, cacheWriteTokens: 5, costMicrousd: 500 },
        { mode: "total", costMicrousd: 1000 },
      ],
    });
    expect(await listAudit(space, { action: "diagnostics.read" })).toHaveLength(9);
    expect(await listAudit(space, { action: "diagnostics.refused" })).toHaveLength(9);
    const auditLogs = m.composed.deps.logStore!.query({
      spaceId: space.id,
      spaceSlug: space.slug,
      redactor: m.composed.deps.redactor,
      query: "diagnostics.",
    });
    expect(auditLogs.entries.filter((e) => e.msg === "diagnostics.read")).toHaveLength(9);
    expect(auditLogs.entries.filter((e) => e.msg === "diagnostics.refused")).toHaveLength(9);
    expect((await patch(false)).status).toBe(200);
    expect(await listed()).not.toContain("diagnostics_system");
    expect(
      (await listAudit(space, { action: "agent.diagnostics" })).map((row) => row.detail),
    ).toEqual([{ on: false }, { on: true }]);
  });

  it("diagnostics_runs hands back a cursor that fetches the next page", async () => {
    const space = spaceRefOf((await getSpace(m.spaceId))!);
    const owner = (await listMembers(space.id)).find((row) => row.role === "owner")!;
    const origin = { kind: "owner", userId: owner.userId } as const;
    const reader = await m.c.call<{ id: string }>("POST", "/api/agents", {
      name: "Paging reader",
      harness: "claude",
      autonomy: false,
      canReadDiagnostics: true,
    });
    expect(reader.status, reader.text).toBe(201);
    const thread = await m.composed.engine.threads.open(space, reader.json.id);
    m.fake!.script([{ hang: true }]);
    const started = await m.composed.engine.threads.send(space, thread.threadId, {
      origin,
      text: "Paging.",
    });
    if (started.kind !== "started") throw new Error("Test run did not start");
    const mcp = await vi.waitFor(() => {
      const config = m.fake!.runs.find((r) => r.runId === started.runId)?.mcp;
      expect(config).toBeTruthy();
      return config!;
    });

    const paged = await createAgent(space, { name: "Paged", slug: "paged" });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const session = await createSession(space, { agentId: paged.id });
      const run = await createRun(space, {
        sessionId: session.id,
        agentId: paged.id,
        harness: "claude",
        origin: "owner",
      });
      if (!run.ok) throw new Error("Paging fixture run did not start");
      ids.push(run.run.id);
    }

    type Page = { items: { id: string }[]; nextCursor: { at: string; id: string } | null };
    const first = (await callTool(mcp, "diagnostics_runs", {
      agentSlug: "paged",
      limit: 2,
    })) as Page;
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    expect(typeof first.nextCursor!.at).toBe("string");
    expect(new Date(first.nextCursor!.at).toISOString()).toBe(first.nextCursor!.at);
    const next = (await callTool(mcp, "diagnostics_runs", {
      agentSlug: "paged",
      limit: 2,
      cursor: first.nextCursor,
    })) as Page;
    expect(next.items).toHaveLength(1);
    expect(next.nextCursor).toBeNull();
    const seen = [...first.items, ...next.items].map((item) => item.id);
    expect(new Set(seen).size).toBe(3);
    expect([...seen].sort()).toEqual([...ids].sort());
  });
});
