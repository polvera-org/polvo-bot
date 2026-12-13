// Hire proposals (#177): the lead drafts a new agent, the owner approves or rejects it. Approval
// creates the agent on the lead's team, never with autonomy, lead rights, logins or folders;
// rejection leaves nothing; at most 3 open per space; only a lead proposes.
import { expect, it } from "vitest";
import {
  createAgent,
  createSkill,
  getChangeProposal,
  listAgents,
  listDelegates,
  listThreads,
  removeDelegationEdge,
  updateAgent,
  updateSpaceSettings,
} from "@polvo/db";
import type { HostToolContext, HostToolResult } from "@polvo/engine";

import { createChangeProposals } from "../src/change-proposals/index.js";
import { agentHireHandler } from "../src/change-proposals/handlers/agent-hire.js";
import { registered } from "../src/change-proposals/types.js";
import { withOrchestration } from "./support/orchestration.js";
import { dbReachable, startWorld } from "./support/world.js";

const KEY = "sk-" + "a1b2c3d4e5f6g7h8i9j0";

async function setup() {
  const w = await startWorld();
  const orch = withOrchestration(w);
  const { spaceId, userId, cookie } = await w.setup();
  const space = await w.spaceRef(spaceId);
  const lead = await createAgent(space, { name: "Lead", slug: "lead", harness: "fake", model: "fake-1" });
  await updateAgent(space, lead.id, { canLead: true });
  const worker = await createAgent(space, { name: "Worker", slug: "worker", harness: "fake", model: "fake-1" });
  const leadThread = (await w.engine.threads.open(space, lead.id)).threadId;
  const skill = await createSkill(space, { name: "changelog", description: "Writes changelog entries" });

  const { engine, kernel } = w;
  const { log, redactor } = w.deps;
  const service = createChangeProposals({ engine, kernel, log, redactor }, [
    registered(agentHireHandler({ engine, kernel, log, redactor, propose: (...a) => service.propose(...a) })),
  ]);
  const hostTool = (name: string) =>
    [...(service.extension.hostTools ?? []), ...(orch.extension.hostTools ?? [])].find((t) => t.name === name)!;
  const scopeOf = (o: { agentId?: string; depth?: number } = {}) => ({
    space,
    agentId: o.agentId ?? lead.id,
    runId: "run-1",
    threadId: leadThread,
    depth: o.depth ?? 0,
    untrusted: false,
  });
  const call = (name: string, input: unknown, o: { agentId?: string; depth?: number } = {}): Promise<HostToolResult> =>
    hostTool(name).call(input, { scope: scopeOf(o) } as unknown as HostToolContext);
  const draft = (name: string, extra: object = {}) => ({
    name,
    job: "Writes release notes",
    instructions: "You write short, plain release notes from merged pull requests.",
    harness: "fake",
    model: "fake-fast",
    skills: [skill.id],
    perRunLimitUsd: 1,
    weeklyLimitUsd: null,
    gap: "Nobody on the team writes the changelog.",
    ...extra,
  });
  const propose = async (name: string, extra: object = {}, o: { agentId?: string; depth?: number } = {}) =>
    call("propose_hire", draft(name, extra), o);
  const proposed = async (name: string, extra: object = {}) => {
    const r = await propose(name, extra);
    expect(r).toMatchObject({ ok: true });
    return (r as { output: { id: string } }).output.id;
  };
  const refused = async (r: Promise<HostToolResult>, message: RegExp) =>
    expect(await r).toMatchObject({ ok: false, status: "refused", message: expect.stringMatching(message) });
  const decide = (id: string, decision: "approve" | "reject") => service.decide(space, id, { decision }, userId);
  const agentDto = async (id: string) =>
    (await w.call("GET", `/api/agents/${id}`, { space: spaceId, cookie })).json<Record<string, unknown>>();
  /** Everything a hire could leave behind. */
  const footprint = async () => ({
    agents: (await listAgents(space, { includeDeleted: true })).map((a) => a.id).sort(),
    threads: (await listThreads(space)).length,
    team: (await listDelegates(space, lead.id)).map((a) => a.id).sort(),
  });
  return { w, space, lead, worker, skill, service, call, propose, proposed, refused, decide, agentDto, footprint };
}

it.skipIf(!(await dbReachable()))(
  "approving creates the agent on the lead's team, without autonomy, lead rights, logins or folders",
  async () => {
    const { w, space, lead, skill, service, call, proposed, decide, agentDto, footprint } = await setup();
    try {
      // Spawning stays off here, so a spawn that passes the team check stops at the limit.
      await updateSpaceSettings(space, { maxChildren: 0 });
      const before = await footprint();
      const id = await proposed("Scribe");
      const open = await service.get(space, id);
      expect(open).toMatchObject({ kind: "agent_hire", state: "open", targetId: null, proposerAgentId: lead.id });
      expect(open.summaryLines[0]).toBe("Gap: Nobody on the team writes the changelog.");
      expect(open.summaryLines).toContain("Skills: changelog");
      // Nothing exists before approval.
      expect(await footprint()).toEqual(before);

      const approved = await decide(id, "approve");
      expect(approved).toMatchObject({ state: "approved", targetId: expect.any(String), agentName: "Scribe" });
      const agentId = approved.targetId!;
      expect(await agentDto(agentId)).toMatchObject({
        name: "Scribe",
        job: "Writes release notes",
        instructions: "You write short, plain release notes from merged pull requests.",
        harness: "fake",
        model: "fake-fast",
        skills: [skill.id],
        perRunLimitUsd: 1,
        weeklyLimitUsd: null,
        canLead: false,
        autonomy: false,
        credentialIds: [],
        defaultWorkspaceId: null,
      });
      expect((await listDelegates(space, lead.id)).map((a) => a.id)).toContain(agentId);
      expect((await listThreads(space)).some((t) => t.thread.agentId === agentId)).toBe(true);

      // The lead can hand it work: the team check passes (spawning is off, so it stops there).
      const spawn = { agent: "Scribe", task: "Write the notes", title: "notes" };
      expect(await call("spawn", spawn)).toMatchObject({ ok: false, reason: "limit" });
      // Without the line it would be refused as not on the team.
      await removeDelegationEdge(space, lead.id, agentId);
      expect(await call("spawn", spawn)).toMatchObject({ ok: false, reason: "not_on_team" });
    } finally {
      await w.close();
    }
  },
);

it.skipIf(!(await dbReachable()))("rejecting leaves no agent, thread or line; the row stays", async () => {
  const { w, space, proposed, decide, footprint } = await setup();
  try {
    const before = await footprint();
    const id = await proposed("Scribe");
    expect(await decide(id, "reject")).toMatchObject({ state: "rejected", targetId: null });
    expect(await footprint()).toEqual(before);
    expect(await getChangeProposal(space, id)).toMatchObject({ state: "rejected" });
  } finally {
    await w.close();
  }
});

it.skipIf(!(await dbReachable()))(
  "holds at most 3 open hire proposals; a 4th is accepted once one is decided",
  async () => {
    const { w, propose, proposed, refused, decide } = await setup();
    try {
      const ids = [await proposed("One"), await proposed("Two"), await proposed("Three")];
      await refused(propose("Four"), /already has 3 open hire proposals/);
      await decide(ids[0]!, "reject");
      expect(await propose("Four")).toMatchObject({ ok: true });
      await refused(propose("Five"), /already has 3 open hire proposals/);
    } finally {
      await w.close();
    }
  },
);

it.skipIf(!(await dbReachable()))("only a lead, in its own chat, proposes a hire", async () => {
  const { w, space, worker, propose, refused, footprint } = await setup();
  try {
    const before = await footprint();
    await refused(propose("Scribe", {}, { agentId: worker.id }), /Only the lead proposes hires/);
    await refused(propose("Scribe", {}, { depth: 1 }), /Only the lead proposes hires/);
    expect(await footprint()).toEqual(before);
    expect((await listAgents(space)).map((a) => a.name)).not.toContain("Scribe");
  } finally {
    await w.close();
  }
});

it.skipIf(!(await dbReachable()))(
  "refuses forbidden fields, secrets, unknown harnesses, models and skills, taken names and limits above the space's",
  async () => {
    const { w, space, worker, propose, refused } = await setup();
    try {
      for (const extra of [
        { autonomy: true },
        { canLead: true },
        { credentialIds: [worker.id] },
        { workspaceIds: [worker.id] },
      ])
        await refused(propose("Scribe", extra), /not valid/);
      await refused(propose("Scribe", { instructions: `Use ${KEY}` }), /system prompt holds what looks like a secret/);
      await refused(propose("Scribe", { gap: `Needs ${KEY}` }), /gap holds what looks like a secret/);
      await refused(propose("Scribe", { harness: "nope" }), /cannot run the harness "nope"/);
      await refused(propose("Scribe", { model: "nope-9" }), /has no model "nope-9"/);
      await refused(propose("Scribe", { harness: null }), /A model needs its harness/);
      await refused(propose("Scribe", { skills: [worker.id] }), /no skill with the id/);
      await refused(propose("worker"), /An agent named worker already exists/);
      await updateSpaceSettings(space, { runCapMicrousd: 500_000 });
      await refused(propose("Scribe", { perRunLimitUsd: 2 }), /per-run limit \$2\.00 is above/);
      await updateSpaceSettings(space, { agentWeekCapMicrousd: 10_000_000 });
      await refused(propose("Scribe", { perRunLimitUsd: null, weeklyLimitUsd: 50 }), /weekly limit \$50\.00 is above/);
      expect(await propose("Scribe", { perRunLimitUsd: 0.5, weeklyLimitUsd: 10, harness: null, model: null })).toMatchObject({
        ok: true,
      });
    } finally {
      await w.close();
    }
  },
);

it.skipIf(!(await dbReachable()))(
  "a name taken between proposal and approval fails the approval cleanly and leaves the proposal open",
  async () => {
    const { w, space, proposed, decide, footprint } = await setup();
    try {
      const id = await proposed("Scribe");
      await createAgent(space, { name: "Scribe", slug: "scribe-owner" });
      const before = await footprint();
      await expect(decide(id, "approve")).rejects.toMatchObject({ message: expect.stringMatching(/named Scribe already exists/) });
      expect(await footprint()).toEqual(before);
      expect(await getChangeProposal(space, id)).toMatchObject({ state: "open", targetId: null });
    } finally {
      await w.close();
    }
  },
);
