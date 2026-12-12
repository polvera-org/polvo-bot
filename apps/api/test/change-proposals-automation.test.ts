import { expect, it, vi } from "vitest";
import { createAgent, createAutomation, listAudit } from "@polvo/db";
import type { HostToolContext, HostToolResult } from "@polvo/engine";
import { withOrchestration } from "./support/orchestration.js";
import { automationHandler } from "../src/change-proposals/handlers/automation.js";
import { startWorld, dbReachable } from "./support/world.js";

const graph = (at: string, text = "Good morning") => ({
  nodes: [
    { id: "when", type: "core.schedule", label: "Every morning", config: { at }, position: { x: 0, y: 0 } },
    { id: "say", type: "core.send_message", label: "Say hello", config: { text }, position: { x: 0, y: 100 } },
  ],
  edges: [{ id: "e1", source: "when", target: "say" }],
});

const withoutPositions = (g: ReturnType<typeof graph>) => ({
  nodes: g.nodes.map(({ position: _position, ...n }) => n),
  edges: g.edges,
});

async function setup() {
  const w = await startWorld();
  withOrchestration(w);
  const { spaceId, userId, cookie } = await w.setup();
  const space = await w.spaceRef(spaceId);
  const agent = await createAgent(space, { name: "Planner", slug: "planner", harness: "fake", model: "fake-1" });
  const threadId = (await w.engine.threads.open(space, agent.id)).threadId;
  const tools = w.deps.changeProposals.extension.hostTools ?? [];
  const call = async (name: string, input: unknown, untrusted = false): Promise<HostToolResult> => {
    const tool = tools.find((t) => t.name === name)!;
    return tool.call(input, {
      scope: { space, agentId: agent.id, runId: "run-1", threadId, untrusted },
    } as unknown as HostToolContext);
  };
  const out = <T>(r: HostToolResult) => {
    expect(r).toMatchObject({ ok: true });
    return (r as { output: T }).output;
  };
  const decide = (id: string, body: unknown) =>
    w.call("POST", `/api/change-proposals/${id}/decision`, { space: spaceId, cookie, body });
  const detail = async (id: string) =>
    (await w.call("GET", `/api/change-proposals/${id}`, { space: spaceId, cookie })).json();
  return { w, space, spaceId, userId, cookie, agent, threadId, tools, call, out, decide, detail };
}

it.skipIf(!(await dbReachable()))(
  "agents read automations and propose them; nothing is saved or armed before the owner approves",
  async () => {
    const { w, space, userId, cookie, call, out, decide, detail } = await setup();
    try {
      // read_automations: list, detail, catalog.
      const base = await w.automations.create(space, {
        name: "Digest",
        description: "Morning digest",
        graph: graph("daily 08:00"),
        enabled: true,
        by: { userId },
      });
      const id = base.automation.id;
      const list = out<{ automations: Record<string, unknown>[] }>(await call("read_automations", {}));
      expect(list.automations).toEqual([
        {
          id,
          name: "Digest",
          description: "Morning digest",
          enabled: true,
          triggerSummary: "Every day at 08:00",
          dailyCapMicrousd: null,
          version: 1,
        },
      ]);
      const one = out<{ automation: { nodes: { id: string }[]; edges: unknown[]; version: number } }>(
        await call("read_automations", { id, includeCatalog: true }),
      );
      expect(one.automation.nodes.map((n) => n.id)).toEqual(["when", "say"]);
      expect(one).toMatchObject({
        catalog: { nodeTypes: expect.any(Array), branchOps: expect.any(Array), limits: expect.anything() },
      });
      expect(await call("read_automations", { id: "00000000-0000-4000-8000-000000000001" })).toMatchObject({
        ok: false,
        status: "refused",
      });
      // Untrusted runs get neither tool.
      for (const name of ["read_automations", "propose_automation_change"]) {
        const tool = w.deps.changeProposals.extension.hostTools!.find((t) => t.name === name)!;
        expect(await tool.available?.({ untrusted: true } as never)).toBe(false);
        expect(await call(name, { reason: "x" }, true)).toMatchObject({ ok: false, status: "refused" });
      }

      // A new automation: written nowhere, armed nowhere.
      const created = out<{ id: string }>(
        await call("propose_automation_change", {
          name: "Evening recap",
          description: "Recap",
          enabled: true,
          dailyCapMicrousd: 10_000_000,
          graph: withoutPositions(graph("daily 18:00")),
          reason: "Owners ask for a recap",
        }),
      );
      expect((await w.automations.list(space)).map((v) => v.automation.name)).toEqual(["Digest"]);
      const entries = (await w.call("GET", "/api/review", { space: space.id, cookie })).json().entries;
      expect(entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: `change:${created.id}`,
            asks: "Approving saves this automation and switches it on. Runs on a schedule as you, with your computer access.",
          }),
        ]),
      );
      const proposed = await detail(created.id);
      expect(proposed).toMatchObject({
        kind: "automation",
        state: "open",
        targetId: null,
        baseHash: null,
        summaryLines: [
          'New automation: "Evening recap"',
          "Description: Recap",
          "Schedule: Every day at 18:00",
          "Switch on",
          "Runs on a schedule as you, with your computer access",
          "Daily limit: space default → $10.00",
          'Step added: "Every morning"',
          'Step added: "Say hello"',
        ],
        graphDiff: { added: ["say", "when"], removed: [], changed: [], edgesChanged: true },
        issues: [],
      });

      // Approving saves it as the owner, switched on and armed.
      const approved = await decide(created.id, { decision: "approve" });
      expect(approved.statusCode).toBe(200);
      const saved = (await w.automations.list(space)).find((v) => v.automation.name === "Evening recap")!;
      expect(saved.automation).toMatchObject({ updatedBy: userId, enabledBy: userId, version: 1, enabled: true, dailyCapMicrousd: 10_000_000 });
      expect(saved.armed).toBe(true);
      expect(approved.json().proposal).toMatchObject({
        state: "approved",
        targetId: saved.automation.id,
        appliedVersion: "1",
      });
      expect((await listAudit(space, { action: "change_proposal.approved", target: created.id })).length).toBe(1);

      // An edit: schedule, a step, the limit and the switch.
      const edit = out<{ id: string }>(
        await call("propose_automation_change", {
          automationId: id,
          enabled: false,
          dailyCapMicrousd: 5_000_000,
          graph: {
            nodes: [
              { id: "when", type: "core.schedule", label: "Every morning", config: { at: "mon,wed 09:00" } },
              { id: "say", type: "core.send_message", label: "Say hello", config: { text: "Rise and shine" } },
              { id: "extra", type: "core.send_message", label: "Say bye", config: { text: "Bye" } },
            ],
            edges: [
              { id: "e1", source: "when", target: "say" },
              { id: "e2", source: "say", target: "extra" },
            ],
          },
          reason: "Less often",
        }),
      );
      const before = await w.automations.get(space, id);
      const shown = await detail(edit.id);
      expect(shown).toMatchObject({
        targetId: id,
        drifted: false,
        summaryLines: [
          'Change to "Digest"',
          "Schedule: Every day at 08:00 → Mon, Wed at 09:00",
          "Switch off",
          "Daily limit: space default → $5.00",
          'Step added: "Say bye"',
          'Step edited: "Every morning"',
          'Step edited: "Say hello"',
        ],
        graphDiff: { added: ["extra"], changed: ["say", "when"] },
      });
      // Before approval the saved automation is exactly as it was.
      expect((await w.automations.get(space, id))!.automation).toMatchObject({ version: before!.automation.version, enabled: true });
      expect(before!.armed).toBe(true);
      expect((await decide(edit.id, { decision: "approve" })).statusCode).toBe(200);
      const after = (await w.automations.get(space, id))!;
      expect(after.automation).toMatchObject({ enabled: false, dailyCapMicrousd: 5_000_000, version: before!.automation.version + 1, updatedBy: userId });
      expect(after.armed).toBe(false);
    } finally {
      await w.close();
    }
  },
);

it.skipIf(!(await dbReachable()))(
  "refuses bad proposals, and handles drift, request changes and reject",
  async () => {
    const { w, space, userId, agent, threadId, call, out, decide, detail } = await setup();
    try {
      const base = await w.automations.create(space, {
        name: "Digest",
        graph: graph("daily 08:00"),
        enabled: true,
        by: { userId },
      });
      const id = base.automation.id;
      const refused = async (input: unknown, message: RegExp) => {
        const r = await call("propose_automation_change", { reason: "Because", ...(input as object) });
        expect(r).toMatchObject({ ok: false, status: "refused", message: expect.stringMatching(message) });
      };
      await refused({ automationId: id }, /changes nothing/);
      await refused({ automationId: id, name: "Digest", description: "", enabled: true, dailyCapMicrousd: null }, /changes nothing/);
      await refused({ description: "no name" }, /needs a name/);
      await refused({ automationId: "00000000-0000-4000-8000-000000000001", name: "x" }, /does not exist/);
      await refused({ name: "x".repeat(121) }, /name of 1 to 120/);
      await refused({ name: "Bad cap", dailyCapMicrousd: -1 }, /whole number/);
      // A graph that is not a graph is refused even as a draft. The tool's own schema stops these
      // first, so the handler is asked directly (the service also takes payloads from elsewhere).
      const handler = automationHandler({ automations: w.automations, redactor: w.deps.redactor, propose: (...args) => w.deps.changeProposals.propose(...args) });
      const payload = { action: "create" as const, name: "Broken", description: "", enabled: false, dailyCapMicrousd: null };
      const stepless = { nodes: [{ id: 5, type: "x", config: {} }], edges: [] } as never;
      await expect(handler.validate(space, null, { ...payload, graph: stepless })).rejects.toMatchObject({ code: "invalid_graph" });
      const limit = w.automations.catalog(space).limits.nodes;
      const crowded = { nodes: Array.from({ length: limit + 1 }, (_, i) => ({ id: `s${i}`, type: "core.send_message", config: { text: "x" }, position: { x: 0, y: 0 } })), edges: [] } as never;
      await expect(handler.validate(space, null, { ...payload, graph: crowded })).rejects.toMatchObject({ code: "invalid_graph" });
      await expect(handler.validate(space, id, { ...payload, graph: graph("daily 08:00") })).rejects.toMatchObject({ code: "invalid_input" });
      // A secret in a step is refused, not stored, not shown.
      const key = "sk-" + "a1b2c3d4e5f6g7h8i9j0";
      await refused({ name: "Leaky", graph: { nodes: [{ id: "say", type: "core.send_message", label: "Say", config: { text: `use ${key}` } }], edges: [] } }, /looks like a secret/);
      const clean = { nodes: [{ id: "say", type: "core.send_message", label: "Say", config: { text: "hi" } }], edges: [] };
      await refused({ name: `Key ${key}`, graph: clean }, /The name holds what looks like a secret/);
      await refused({ name: "Fine", description: `use ${key}`, graph: clean }, /The description holds/);
      await refused({ name: "Fine", graph: { nodes: [{ ...clean.nodes[0]!, label: key }], edges: [] } }, /The name of step "say" holds/);
      // A draft with problems is fine while switched off, refused when proposed switched on.
      const noTrigger = { nodes: [{ id: "say", type: "core.send_message", config: { text: "hi" } }], edges: [] };
      await refused({ name: "No trigger", enabled: true, graph: noTrigger }, /cannot be switched on/);
      const draft = out<{ id: string }>(
        await call("propose_automation_change", { name: "Draft", graph: noTrigger, reason: "Start somewhere" }),
      );
      expect(await detail(draft.id)).toMatchObject({
        issues: [expect.objectContaining({ severity: "error", code: "no_trigger" })],
      });
      expect((await w.automations.list(space)).length).toBe(1);

      // Reject leaves automations alone and does not wake the agent.
      const send = vi.spyOn(w.engine.threads, "send");
      expect((await decide(draft.id, { decision: "reject" })).statusCode).toBe(200);
      expect(send).not.toHaveBeenCalled();
      expect((await w.automations.list(space)).length).toBe(1);

      // Request changes wakes the proposing agent with the note.
      const asked = out<{ id: string }>(
        await call("propose_automation_change", { automationId: id, name: "Digest v2", reason: "Rename" }),
      );
      expect((await decide(asked.id, { decision: "request_changes", note: "Keep the name" })).statusCode).toBe(200);
      expect(send).toHaveBeenCalledWith(
        space,
        threadId,
        expect.objectContaining({
          text: expect.stringContaining('"note":"Keep the name"'),
          idempotencyKey: `cp:revise:${asked.id}`,
        }),
      );
      expect((await w.automations.get(space, id))!.automation.name).toBe("Digest");
      void agent;

      // Drift: the owner edits the automation while the proposal is open.
      const drifting = out<{ id: string }>(
        await call("propose_automation_change", { automationId: id, dailyCapMicrousd: 1_000_000, reason: "Cap it" }),
      );
      await w.automations.update(space, id, { description: "Edited by hand", by: { userId } });
      const stale = await decide(drifting.id, { decision: "approve" });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.details).toMatchObject({ reason: "target_changed" });
      expect(await detail(drifting.id)).toMatchObject({ state: "open", drifted: true });
      expect((await w.automations.get(space, id))!.automation.dailyCapMicrousd).toBeNull();
      const forced = await decide(drifting.id, {
        decision: "approve",
        force: true,
        reviewedHash: (await detail(drifting.id)).currentHash,
      });
      expect(forced.statusCode).toBe(200);
      expect((await w.automations.get(space, id))!.automation.dailyCapMicrousd).toBe(1_000_000);

      // The owner saved the very same thing meanwhile: forcing the approval is a conflict.
      const same = out<{ id: string }>(
        await call("propose_automation_change", { automationId: id, name: "Digest same", reason: "Rename" }),
      );
      await w.automations.update(space, id, { name: "Digest same", by: { userId } });
      const hash = (await detail(same.id)).currentHash;
      const nothing = await decide(same.id, { decision: "approve", force: true, reviewedHash: hash });
      expect(nothing.statusCode).toBe(409);
      expect(nothing.json().error.details).toMatchObject({ reason: "no_change" });

      // Secrets already in a stored proposal or in the saved automation are masked in the detail.
      const secret = "sk-" + "z9y8x7w6v5u4t3s2r1q0";
      const { submitChangeProposal } = await import("@polvo/db");
      const stored = await submitChangeProposal(
        space,
        {
          kind: "automation",
          targetId: id,
          title: "Old",
          reason: "Old",
          payload: { action: "update", name: "Digest same", description: secret, enabled: false, dailyCapMicrousd: null, graph: graph("daily 08:00") },
          beforeSnapshot: { note: secret },
          baseHash: "x",
        },
        50,
      );
      const masked = JSON.stringify(await detail(stored.proposal!.id));
      expect(masked).not.toContain(secret);
      expect(JSON.parse(masked)).toMatchObject({ redacted: true });
      // Approval is refused while text is hidden, even when the owner forces past the drift.
      const hidden = await decide(stored.proposal!.id, {
        decision: "approve",
        force: true,
        reviewedHash: (await detail(stored.proposal!.id)).currentHash,
      });
      expect(hidden.statusCode).toBe(409);
      expect(hidden.json().error.details).toMatchObject({ reason: "redacted" });
      expect(await detail(stored.proposal!.id)).toMatchObject({ state: "open" });
      expect(await detail(same.id)).toMatchObject({ redacted: false });

      // A deleted target cannot be approved.
      const doomed = out<{ id: string }>(
        await call("propose_automation_change", { automationId: id, name: "Digest v3", reason: "Rename" }),
      );
      await w.automations.remove(space, id, { userId });
      const gone = await decide(doomed.id, { decision: "approve" });
      expect(gone.statusCode).toBe(409);
      expect(gone.json().error.details).toMatchObject({ reason: "target_missing" });
    } finally {
      await w.close();
    }
  },
);

it.skipIf(!(await dbReachable()))(
  "words the question for edits and plugin routines, fills step kinds, and refuses the hidden-value mark",
  async () => {
    const { w, space, userId, cookie, call, out, detail } = await setup();
    try {
      const mine = await w.automations.create(space, { name: "Mine", graph: graph("daily 08:00"), enabled: true, by: { userId } });
      const fromPlugin = await createAutomation(space, {
        name: "Plugin routine",
        enabled: true,
        graph: graph("daily 09:00"),
        triggerType: "core.schedule",
        sourcePlugin: "slack",
        sourceKey: "x",
      });
      const edit = (automationId: string, extra: object) =>
        call("propose_automation_change", { automationId, reason: "Because", ...extra });
      const editMine = out<{ id: string }>(await edit(mine.automation.id, { description: "New words" }));
      const editPlugin = out<{ id: string }>(await edit(fromPlugin.id, { description: "New words" }));
      const switchOff = out<{ id: string }>(await edit(mine.automation.id, { enabled: false }));
      const entries = (await w.call("GET", "/api/review", { space: space.id, cookie })).json().entries as { id: string; asks: string }[];
      const asks = (id: string) => entries.find((e) => e.id === `change:${id}`)!.asks;
      expect(asks(editMine.id)).toBe(
        "Approving saves this change (the automation stays on). Runs on a schedule as you, with your computer access.",
      );
      // A plugin's routine never gets the computer, so the card does not promise it.
      expect(asks(editPlugin.id)).toBe("Approving saves this change (the automation stays on).");
      expect(asks(switchOff.id)).toBe("Approving saves this change and switches the automation off.");
      expect((await detail(editPlugin.id)).summaryLines).not.toContain("Runs on a schedule as you, with your computer access");
      expect((await detail(editMine.id)).summaryLines).toContain("Runs on a schedule as you, with your computer access");

      // The step kind comes from the catalog, so the card can find the trigger.
      const fresh = out<{ id: string }>(
        await call("propose_automation_change", {
          name: "Kinds",
          reason: "Because",
          graph: {
            nodes: [
              { id: "say", type: "core.send_message", config: { text: "hi" } },
              { id: "when", type: "core.schedule", config: { at: "daily 08:00" } },
            ],
            edges: [{ id: "e", source: "when", target: "say" }],
          },
        }),
      );
      const kinds = (await detail(fresh.id)).payload.graph.nodes.map((n: { id: string; kind: string }) => [n.id, n.kind]);
      expect(kinds).toEqual([["say", "action"], ["when", "trigger"]]);

      // read_automations shows a hidden secret as a mark; sending it back would overwrite the value.
      const echoed = await edit(mine.automation.id, {
        graph: { nodes: [{ id: "say", type: "core.send_message", config: { text: "token [redacted]" } }], edges: [] },
      });
      expect(echoed).toMatchObject({ ok: false, status: "refused", message: expect.stringContaining("[redacted]") });
    } finally {
      await w.close();
    }
  },
);
