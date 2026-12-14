// Hire proposals (#177): the lead drafts a new agent, the owner approves or rejects it. Approval
// creates the agent on the lead's team, never with autonomy, lead rights, logins or folders;
// rejection leaves nothing; at most 3 open per space; only a lead proposes.
import { expect, it, vi } from "vitest";
import {
  addMember,
  createAgent,
  createSkill,
  getChangeProposal,
  listAgents,
  listAudit,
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
  /** An approval names the draft it read, as the card does. */
  const reviewed = async (id: string) => (await service.get(space, id)).currentHash;
  const decide = async (id: string, decision: "approve" | "reject") =>
    service.decide(space, id, decision === "approve" ? { decision, reviewedHash: await reviewed(id) } : { decision }, userId);
  const agentDto = async (id: string) =>
    (await w.call("GET", `/api/agents/${id}`, { space: spaceId, cookie })).json<Record<string, unknown>>();
  /** Everything a hire could leave behind. */
  const footprint = async () => ({
    agents: (await listAgents(space, { includeDeleted: true })).map((a) => a.id).sort(),
    threads: (await listThreads(space)).length,
    team: (await listDelegates(space, lead.id)).map((a) => a.id).sort(),
  });
  return { w, space, spaceId, userId, cookie, lead, worker, skill, service, call, propose, proposed, refused, decide, reviewed, agentDto, footprint, draft };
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

// The owner edits an open hire in the card (H-5): PATCH /api/change-proposals/:id.
it.skipIf(!(await dbReachable()))(
  "the owner edits name, description and system prompt of an open hire; the hash is refreshed and audited",
  async () => {
    const { w, space, spaceId, userId, cookie, proposed, service, decide, footprint } = await setup();
    try {
      const id = await proposed("Scribe");
      const before = await service.get(space, id);
      const patch = (body: unknown, pid = id) =>
        w.call("PATCH", `/api/change-proposals/${pid}`, { space: spaceId, cookie, body });
      const res = await patch({ name: "Editor", job: "Edits the notes", instructions: "You edit release notes." });
      expect(res.statusCode).toBe(200);
      const edited = res.json();
      expect(edited.payload).toMatchObject({
        name: "Editor",
        job: "Edits the notes",
        instructions: "You edit release notes.",
        // What the lead drafted and the owner did not touch stays.
        harness: "fake",
        model: "fake-fast",
        gap: (before.payload as { gap: string }).gap,
      });
      expect(edited.currentHash).not.toBe(before.currentHash);
      expect(edited.baseHash).toBe(edited.currentHash);
      expect(edited).toMatchObject({ state: "open", drifted: false });
      expect(await listAudit(space, { target: id, action: "change_proposal.edited" })).toEqual([
        expect.objectContaining({ actorKind: "owner", actorRef: userId }),
      ]);
      // A partial edit keeps the other two.
      expect((await patch({ job: "Edits and checks" })).json().payload).toMatchObject({
        name: "Editor",
        instructions: "You edit release notes.",
      });
      // Only those three, and at least one.
      for (const body of [{}, { gap: "x" }, { harness: "fake" }, { skills: [] }, { name: "" }])
        expect((await patch(body)).statusCode).toBe(400);
      // The edit is validated like a draft: a secret, a taken name.
      expect((await patch({ instructions: `Use ${KEY}` })).statusCode).toBe(400);
      expect((await patch({ name: "Worker" })).statusCode).toBe(409);
      expect((await service.get(space, id)).payload).toMatchObject({ name: "Editor" });
      // The edited draft is what approval creates.
      const before2 = await footprint();
      const approved = await decide(id, "approve");
      expect(approved).toMatchObject({ state: "approved", agentName: "Editor" });
      expect((await footprint()).agents.length).toBe(before2.agents.length + 1);
      // A decided proposal is not editable any more.
      expect((await patch({ name: "Late" })).statusCode).toBe(409);
      expect(await getChangeProposal(space, id)).toMatchObject({ state: "approved" });
    } finally {
      await w.close();
    }
  },
);

it.skipIf(!(await dbReachable()))("an edit is refused for any other kind, a decided hire, and a non-owner", async () => {
  const { w, space, spaceId, userId, cookie, lead, proposed, service, decide } = await setup();
  try {
    const patch = (pid: string, body: unknown) =>
      w.call("PATCH", `/api/change-proposals/${pid}`, { space: spaceId, cookie, body });
    // Another kind (an agent prompt) is refused.
    const other = await w.deps.changeProposals.propose(
      space,
      { kind: "agent_prompt", targetId: lead.id, title: "Prompt", reason: "Better", payload: { instructions: "New prompt." } },
      { proposerAgentId: lead.id },
    );
    expect((await patch(other.id, { name: "x" })).statusCode).toBe(409);
    expect(await getChangeProposal(space, other.id)).toMatchObject({ state: "open", payload: { instructions: "New prompt." } });
    // A rejected hire.
    const rejected = await proposed("Gone");
    await decide(rejected, "reject");
    expect((await patch(rejected, { name: "Back" })).statusCode).toBe(409);
    expect(await getChangeProposal(space, rejected)).toMatchObject({ state: "rejected" });
    // A plain member is not the owner.
    const id = await proposed("Scribe");
    await addMember({ spaceId, userId, role: "member" });
    try {
      expect((await patch(id, { name: "Hacked" })).statusCode).toBe(403);
    } finally {
      await addMember({ spaceId, userId, role: "owner" });
    }
    expect((await service.get(space, id)).payload).toMatchObject({ name: "Scribe" });
    expect(await listAudit(space, { target: id, action: "change_proposal.edited" })).toEqual([]);
    expect((await patch("00000000-0000-4000-8000-000000000001", { name: "x" })).statusCode).toBe(404);
  } finally {
    await w.close();
  }
});

it.skipIf(!(await dbReachable()))("an approval sent with the hash from before the edit is refused as stale", async () => {
  const { w, space, spaceId, cookie, proposed, service, footprint } = await setup();
  try {
    const id = await proposed("Scribe");
    const seen = (await service.get(space, id)).currentHash!;
    expect(seen).toMatch(/^[0-9a-f]{64}$/);
    const patch = await w.call("PATCH", `/api/change-proposals/${id}`, {
      space: spaceId,
      cookie,
      body: { instructions: "You write changelogs, and nothing else." },
    });
    const fresh = patch.json().currentHash as string;
    expect(fresh).not.toBe(seen);
    const before = await footprint();
    const approve = (reviewedHash: string) =>
      w.call("POST", `/api/change-proposals/${id}/decision`, {
        space: spaceId,
        cookie,
        body: { decision: "approve", reviewedHash },
      });
    const stale = await approve(seen);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.details).toMatchObject({ reason: "stale" });
    expect(await footprint()).toEqual(before);
    expect(await getChangeProposal(space, id)).toMatchObject({ state: "open" });
    // The hash of the edited draft goes through.
    expect((await approve(fresh)).statusCode).toBe(200);
    expect(await getChangeProposal(space, id)).toMatchObject({ state: "approved" });
  } finally {
    await w.close();
  }
});

// The redraft loop (H-7): send back with a note, the lead revises with supersedesId.
it.skipIf(!(await dbReachable()))(
  "sending a hire back wakes the lead with the note; its revision replaces the first, counts once toward the cap, and can be approved",
  async () => {
    const { w, space, userId, lead, service, call, propose, proposed, refused, draft, footprint } = await setup();
    try {
      const send = vi.spyOn(w.engine.threads, "send");
      const first = await proposed("Scribe");
      const two = await proposed("Two");
      const three = await proposed("Three");
      const before = await footprint();

      const sentBack = await service.decide(
        space,
        first,
        { decision: "request_changes", note: "Name it Editor and drop the skill." },
        userId,
      );
      expect(sentBack).toMatchObject({ state: "changes_requested", decisionNote: "Name it Editor and drop the skill." });
      // The lead is woken, in its own chat, with the owner's note (as data) and the id to revise.
      expect(send).toHaveBeenCalledTimes(1);
      const [, threadId, message] = send.mock.calls[0]!;
      expect(threadId).toBe((await w.engine.threads.open(space, lead.id)).threadId);
      expect(message).toMatchObject({
        origin: { kind: "owner", userId },
        idempotencyKey: `cp:revise:${first}`,
        text: expect.stringContaining("Name it Editor and drop the skill."),
      });
      expect(message.text).toContain(`supersedesId ${first}`);
      // Sending back creates nothing, and frees the place: two are open now.
      expect(await footprint()).toEqual(before);
      expect((await service.list(space, { states: ["open"] })).map((p) => p.id).sort()).toEqual([two, three].sort());

      // The lead's revision: one proposal replaces the first.
      const r = await call("propose_hire", { ...draft("Editor", { skills: [] }), supersedesId: first });
      expect(r).toMatchObject({ ok: true });
      const revision = (r as { output: { id: string } }).output.id;
      expect(revision).not.toBe(first);
      expect(await service.get(space, revision)).toMatchObject({ state: "open", supersedesId: first });
      expect(await getChangeProposal(space, first)).toMatchObject({ state: "changes_requested" });
      const open = (await service.list(space, { states: ["open"] })).map((p) => p.id);
      expect(open.sort()).toEqual([revision, two, three].sort());
      // Three open: the revision counted once, so a new hire is refused, and a second revision is not.
      await refused(propose("Four"), /already has 3 open hire proposals/);
      expect(await getChangeProposal(space, first)).toMatchObject({ state: "changes_requested" });
      // The sent-back one is closed to the cap: a second revision of it is refused too.
      await refused(
        call("propose_hire", { ...draft("Again"), supersedesId: first }),
        /already has 3 open hire proposals/,
      );

      // And it can be approved: the agent is the revised draft.
      const approved = await service.decide(space, revision, { decision: "approve", reviewedHash: (await service.get(space, revision)).currentHash }, userId);
      expect(approved).toMatchObject({ state: "approved", agentName: "Editor" });
      expect((await footprint()).agents.length).toBe(before.agents.length + 1);
      expect(await getChangeProposal(space, first)).toMatchObject({ state: "changes_requested" });
    } finally {
      await w.close();
    }
  },
);

// Review (H-8): what the owner approves is what they read, once, and only they approve.
it.skipIf(!(await dbReachable()))(
  "an approval without the reviewed hash is refused; a non-owner cannot approve; two approvals create one agent",
  async () => {
    const { w, space, spaceId, userId, cookie, proposed, service, reviewed, footprint } = await setup();
    try {
      const id = await proposed("Scribe");
      const before = await footprint();
      const approve = (body: object) =>
        w.call("POST", `/api/change-proposals/${id}/decision`, { space: spaceId, cookie, body: { decision: "approve", ...body } });
      for (const body of [{}, { reviewedHash: null }]) {
        const r = await approve(body);
        expect(r.statusCode).toBe(400);
        expect(r.json().error.details).toMatchObject({ reason: "review_hash_required" });
      }
      await expect(service.decide(space, id, { decision: "approve" }, userId)).rejects.toMatchObject({
        details: { reason: "review_hash_required" },
      });
      expect(await footprint()).toEqual(before);
      expect(await getChangeProposal(space, id)).toMatchObject({ state: "open" });

      const hash = await reviewed(id);
      await addMember({ spaceId, userId, role: "member" });
      try {
        expect((await approve({ reviewedHash: hash })).statusCode).toBe(403);
      } finally {
        await addMember({ spaceId, userId, role: "owner" });
      }
      expect(await footprint()).toEqual(before);

      // Two approvals at once: one applies, the other finds it closed.
      const results = await Promise.allSettled([
        service.decide(space, id, { decision: "approve", reviewedHash: hash }, userId),
        service.decide(space, id, { decision: "approve", reviewedHash: hash }, userId),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.find((r) => r.status === "rejected")).toMatchObject({
        reason: { details: { reason: "not_open" } },
      });
      expect((await footprint()).agents.length).toBe(before.agents.length + 1);
      // The audit row names who approved and the hash of the draft they read.
      expect(await listAudit(space, { target: id, action: "change_proposal.approved" })).toEqual([
        expect.objectContaining({ actorKind: "owner", actorRef: userId, detail: expect.objectContaining({ hash }) }),
      ]);
    } finally {
      await w.close();
    }
  },
);

it.skipIf(!(await dbReachable()))("concurrent proposals never pass the cap of 3", async () => {
  const { w, space, service, propose } = await setup();
  try {
    const results = await Promise.all(["A1", "A2", "A3", "A4", "A5"].map((n) => propose(n)));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(results.filter((r) => !r.ok)).toHaveLength(2);
    expect(await service.list(space, { states: ["open"] })).toHaveLength(3);
  } finally {
    await w.close();
  }
});
