import { expect, it, vi } from "vitest";
import {
  createAgent,
  createSkill,
  deleteAgent,
  deleteSkill,
  getSkill,
  listAgentSkills,
  listAudit,
  listSkills,
  setAgentSkills,
  submitChangeProposal,
  updateAgent,
  updateSkill,
} from "@polvo/db";
import type { HostToolContext, HostToolResult } from "@polvo/engine";
import { skillContentHash } from "../src/market/hashes.js";
import { withOrchestration } from "./support/orchestration.js";
import { startWorld, dbReachable } from "./support/world.js";

const FILES = [{ path: "scripts/run.sh", content: "echo hi\n" }];
const KEY = "sk-" + "a1b2c3d4e5f6g7h8i9j0";

async function setup() {
  const w = await startWorld();
  withOrchestration(w);
  const { spaceId, cookie } = await w.setup();
  const space = await w.spaceRef(spaceId);
  const agent = await createAgent(space, { name: "Writer", slug: "writer", harness: "fake", model: "fake-1" });
  const other = await createAgent(space, { name: "Helper", slug: "helper", harness: "fake", model: "fake-1" });
  const threadId = (await w.engine.threads.open(space, agent.id)).threadId;
  const tools = w.deps.changeProposals.extension.hostTools ?? [];
  const call = async (
    name: string,
    input: unknown,
    opts: { untrusted?: boolean; as?: string } = {},
  ): Promise<HostToolResult> => {
    const tool = tools.find((t) => t.name === name)!;
    return tool.call(input, {
      scope: { space, agentId: opts.as ?? agent.id, runId: "run-1", threadId, untrusted: opts.untrusted ?? false },
    } as unknown as HostToolContext);
  };
  const out = <T>(r: HostToolResult) => {
    expect(r).toMatchObject({ ok: true });
    return (r as { output: T }).output;
  };
  const refuses = async (name: string, input: unknown, message: RegExp, as?: string) =>
    expect(await call(name, input, { as })).toMatchObject({
      ok: false,
      status: "refused",
      message: expect.stringMatching(message),
    });
  const decide = (id: string, body: unknown) =>
    w.call("POST", `/api/change-proposals/${id}/decision`, { space: spaceId, cookie, body });
  const detail = async (id: string) =>
    (await w.call("GET", `/api/change-proposals/${id}`, { space: spaceId, cookie })).json();
  const skill = await createSkill(space, {
    name: "release-notes",
    description: "Write release notes",
    body: "# Notes\n\nGroup by New and Fixed.\n",
    files: FILES,
    sourcePlugin: "market",
    sourceKey: "market/release-notes",
    sourceVersion: "1",
    sourceHash: "h",
    contentHash: "h",
  });
  await setAgentSkills(space, agent.id, [skill.id]);
  return { w, space, spaceId, cookie, agent, other, threadId, call, out, refuses, decide, detail, skill };
}

it.skipIf(!(await dbReachable()))(
  "an agent reads a skill it may change and proposes an edit; approving saves it and keeps the files",
  async () => {
    const { w, space, agent, other, call, out, decide, detail, skill } = await setup();
    try {
      await setAgentSkills(space, other.id, [skill.id]);
      const read = out<{ id: string; body: string; usedBy: { name: string }[] }>(
        await call("read_skill", { skill: "release-notes" }),
      );
      expect(read).toMatchObject({ id: skill.id, body: skill.body });
      expect(read.usedBy.map((a) => a.name).sort()).toEqual(["Helper", "Writer"]);
      expect(out<{ id: string }>(await call("read_skill", { skill: skill.id })).id).toBe(skill.id);

      const proposed = out<{ id: string }>(
        await call("propose_skill_change", {
          skill: "release-notes",
          body: "# Notes\n\nGroup by New, Improved and Fixed.\n",
          description: "Write user-facing release notes",
          reason: "Owners read these",
        }),
      );
      // Nothing changes before approval.
      expect((await getSkill(space, skill.id))!.body).toBe(skill.body);
      const shown = await detail(proposed.id);
      expect(shown).toMatchObject({
        kind: "skill",
        targetId: skill.id,
        baseHash: skillContentHash(skill),
        beforeSnapshot: { name: "release-notes", body: skill.body },
        drifted: false,
        redacted: false,
        supportFiles: ["scripts/run.sh"],
        usedBy: expect.arrayContaining([
          expect.objectContaining({ name: "Helper" }),
          expect.objectContaining({ name: "Writer" }),
        ]),
      });
      expect(shown.summaryLines).toEqual([
        'Change to skill "release-notes"',
        "Description: Write release notes → Write user-facing release notes",
        "Instructions (SKILL.md) edited",
        "Used by 2 agents",
      ]);

      const approved = await decide(proposed.id, { decision: "approve" });
      expect(approved.statusCode).toBe(200);
      const saved = (await getSkill(space, skill.id))!;
      expect(saved).toMatchObject({
        description: "Write user-facing release notes",
        body: "# Notes\n\nGroup by New, Improved and Fixed.\n",
        files: FILES,
      });
      // A bundled skill's content hash follows the edit.
      expect(saved.contentHash).toBe(skillContentHash(saved));
      expect(approved.json().proposal).toMatchObject({ state: "approved", appliedVersion: skillContentHash(saved) });
      expect((await listAudit(space, { action: "change_proposal.approved", target: proposed.id })).length).toBe(1);
      expect((await listAgentSkills(space, agent.id)).map((s) => s.id)).toEqual([skill.id]);
    } finally {
      await w.close();
    }
  },
);

it.skipIf(!(await dbReachable()))("a new skill is created on approval and given to the proposer", async () => {
  const { w, space, agent, other, call, out, decide, detail } = await setup();
  try {
    const created = out<{ id: string }>(
      await call("propose_skill_change", {
        name: "triage",
        description: "Triage issues",
        body: "Label first.\n",
        reason: "Repeated work",
      }),
    );
    expect((await listSkills(space)).map((s) => s.name)).toEqual(["release-notes"]);
    expect(await detail(created.id)).toMatchObject({
      targetId: null,
      baseHash: null,
      payload: { action: "create", attachToSelf: true },
      summaryLines: ['New skill: "triage"', "Description: Triage issues", "Given to Writer"],
    });
    const approved = await decide(created.id, { decision: "approve" });
    expect(approved.statusCode).toBe(200);
    const made = (await listSkills(space)).find((s) => s.name === "triage")!;
    expect(approved.json().proposal).toMatchObject({ targetId: made.id, appliedVersion: skillContentHash(made) });
    expect((await listAgentSkills(space, agent.id)).map((s) => s.name)).toEqual(["release-notes", "triage"]);

    // attachToSelf false: created, attached to nobody.
    const loose = out<{ id: string }>(
      await call("propose_skill_change", { name: "loose", description: "Not attached", attachToSelf: false, reason: "Later" }),
    );
    expect((await decide(loose.id, { decision: "approve" })).statusCode).toBe(200);
    expect((await listAgentSkills(space, agent.id)).map((s) => s.name)).toEqual(["release-notes", "triage"]);
    expect((await listAgentSkills(space, other.id)).length).toBe(0);

    // The name was taken after the proposal was made: the approval is a conflict, nothing is saved.
    const late = out<{ id: string }>(
      await call("propose_skill_change", { name: "taken-later", description: "d", reason: "r" }),
    );
    await createSkill(space, { name: "taken-later", description: "by hand" });
    const clash = await decide(late.id, { decision: "approve" });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error.details).toMatchObject({ reason: "name_taken" });
    expect(await detail(late.id)).toMatchObject({ state: "open" });

    // A proposer deleted before approval: the skill is still created, given to nobody.
    const orphan = out<{ id: string }>(
      await call("propose_skill_change", { name: "orphan", description: "Owner gone", reason: "r" }),
    );
    await deleteAgent(space, agent.id);
    expect((await decide(orphan.id, { decision: "approve" })).statusCode).toBe(200);
    expect((await listSkills(space)).map((s) => s.name)).toContain("orphan");
  } finally {
    await w.close();
  }
});

it.skipIf(!(await dbReachable()))("who may propose: attached skills, any skill for a lead, never untrusted runs", async () => {
  const { w, space, other, call, out, refuses } = await setup();
  try {
    const hidden = await createSkill(space, { name: "private-skill", description: "Not attached", body: "plain\n" });
    await refuses("read_skill", { skill: "private-skill" }, /not one you can change/);
    await refuses("propose_skill_change", { skill: "private-skill", body: "x", reason: "r" }, /not one you can change/);
    await refuses("read_skill", { skill: "release-notes" }, /not one you can change/, other.id);
    await refuses("propose_skill_change", { skill: "nope", body: "x", reason: "r" }, /not one you can change/);
    // A lead reads and proposes for any skill of the space.
    await updateAgent(space, other.id, { canLead: true });
    expect(out<{ id: string }>(await call("read_skill", { skill: "private-skill" }, { as: other.id })).id).toBe(hidden.id);
    const edit = out<{ targetId: string }>(
      await call("propose_skill_change", { skill: "private-skill", body: "better\n", reason: "r" }, { as: other.id }),
    );
    expect(edit.targetId).toBe(hidden.id);
    // Untrusted runs get none of it.
    for (const name of ["read_skill", "propose_skill_change"]) {
      const tool = w.deps.changeProposals.extension.hostTools!.find((t) => t.name === name)!;
      expect(await tool.available?.({ untrusted: true } as never)).toBe(false);
      expect(await call(name, { skill: "release-notes", reason: "x" }, { untrusted: true })).toMatchObject({
        ok: false,
        status: "refused",
      });
    }
  } finally {
    await w.close();
  }
});

it.skipIf(!(await dbReachable()))("refuses no-ops, duplicate names, bad names and secrets", async () => {
  const { w, space, refuses, skill } = await setup();
  try {
    await createSkill(space, { name: "triage", description: "x" });
    await refuses("propose_skill_change", { skill: "release-notes", reason: "r" }, /changes nothing/);
    await refuses(
      "propose_skill_change",
      { skill: "release-notes", name: "release-notes", description: skill.description, body: skill.body, reason: "r" },
      /changes nothing/,
    );
    await refuses("propose_skill_change", { name: "triage", description: "again", reason: "r" }, /can't be used/);
    await refuses("propose_skill_change", { skill: "release-notes", name: "triage", reason: "r" }, /can't be used/);
    await refuses("propose_skill_change", { name: "Bad Name", description: "d", reason: "r" }, /lowercase/);
    await refuses("propose_skill_change", { name: "no-description", reason: "r" }, /needs a name and a description/);
    // A secret in any field the proposal writes is refused, and so is the hidden-value mark.
    await refuses("propose_skill_change", { skill: "release-notes", body: `use ${KEY}`, reason: "r" }, /The body holds what looks like a secret/);
    await refuses("propose_skill_change", { skill: "release-notes", description: `use ${KEY}`, reason: "r" }, /The description holds what looks like a secret/);
    await refuses("propose_skill_change", { skill: "release-notes", body: "token: [redacted]\n", reason: "r" }, /the mark shown where a secret is hidden/);
    await refuses("propose_skill_change", { skill: "release-notes", description: "[redacted]", reason: "r" }, /the mark shown/);
    expect((await listSkills(space)).length).toBe(2);
    expect((await getSkill(space, skill.id))!.body).toBe(skill.body);
  } finally {
    await w.close();
  }
});

it.skipIf(!(await dbReachable()))("a saved secret is not blamed on the agent, but a new one still is", async () => {
  const { w, space, refuses, skill } = await setup();
  try {
    await updateSkill(space, skill.id, { body: `Use ${KEY} to log in.\n` });
    const saved = (await getSkill(space, skill.id))!;
    // The tool copies the saved body in: the agent only renamed the skill.
    await refuses(
      "propose_skill_change",
      { skill: "release-notes", name: "release-log", body: saved.body, reason: "r" },
      /The saved skill already holds what looks like a secret, so it can't be changed by proposal\. Ask the owner to edit it in Skills\./,
    );
    // Text the agent wrote is still its own.
    await refuses(
      "propose_skill_change",
      { skill: "release-notes", body: `${saved.body}and ${KEY}`, reason: "r" },
      /The body holds what looks like a secret/,
    );
  } finally {
    await w.close();
  }
});

it.skipIf(!(await dbReachable()))("a saved secret is hidden from read_skill, and a stored proposal with one cannot be approved", async () => {
  const { w, space, call, out, decide, detail, skill } = await setup();
  try {
    await updateSkill(space, skill.id, { body: `Use ${KEY} to log in.\n` });
    const read = out<{ body: string }>(await call("read_skill", { skill: "release-notes" }));
    expect(JSON.stringify(read)).not.toContain(KEY);
    expect(read.body).toContain("[redacted]");
    // A proposal stored with a secret in its text (as an old or foreign writer could) is masked
    // in what the owner reads, and approving it is refused, forced or not.
    const stored = await submitChangeProposal(
      space,
      {
        kind: "skill",
        targetId: skill.id,
        title: "Old",
        reason: "Old",
        payload: { action: "update", name: "release-notes", description: "d", body: `Use ${KEY}\n` },
        beforeSnapshot: null,
        baseHash: skillContentHash((await getSkill(space, skill.id))!),
      },
      50,
    );
    const id = stored.proposal!.id;
    const shown = await detail(id);
    expect(JSON.stringify(shown)).not.toContain(KEY);
    expect(shown).toMatchObject({ redacted: true });
    for (const body of [{ decision: "approve" }, { decision: "approve", force: true, reviewedHash: shown.currentHash }]) {
      const r = await decide(id, body);
      expect(r.statusCode).toBe(409);
      expect(r.json().error.details).toMatchObject({ reason: "redacted" });
    }
    expect((await getSkill(space, skill.id))!.body).toContain(KEY);
  } finally {
    await w.close();
  }
});

it.skipIf(!(await dbReachable()))("drift, request changes, reject and a deleted target", async () => {
  const { w, space, threadId, call, out, decide, detail, skill } = await setup();
  try {
    const send = vi.spyOn(w.engine.threads, "send");
    // Reject: skills untouched, agent not woken.
    const rejected = out<{ id: string }>(await call("propose_skill_change", { skill: "release-notes", body: "new\n", reason: "r" }));
    expect((await decide(rejected.id, { decision: "reject" })).statusCode).toBe(200);
    expect(send).not.toHaveBeenCalled();
    expect((await getSkill(space, skill.id))!.body).toBe(skill.body);

    // Request changes wakes the proposing agent with the note.
    const asked = out<{ id: string }>(await call("propose_skill_change", { skill: "release-notes", body: "newer\n", reason: "r" }));
    expect((await decide(asked.id, { decision: "request_changes", note: "Keep the headings" })).statusCode).toBe(200);
    expect(send).toHaveBeenCalledWith(
      space,
      threadId,
      expect.objectContaining({
        text: expect.stringContaining('"note":"Keep the headings"'),
        idempotencyKey: `cp:revise:${asked.id}`,
      }),
    );
    expect((await getSkill(space, skill.id))!.body).toBe(skill.body);

    // Drift: the owner edits the skill while the proposal is open.
    const drifting = out<{ id: string }>(await call("propose_skill_change", { skill: "release-notes", body: "drift\n", reason: "r" }));
    await updateSkill(space, skill.id, { description: "Edited by hand" });
    const stale = await decide(drifting.id, { decision: "approve" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.details).toMatchObject({ reason: "target_changed" });
    expect(await detail(drifting.id)).toMatchObject({ state: "open", drifted: true });
    expect((await getSkill(space, skill.id))!.body).toBe(skill.body);
    const forced = await decide(drifting.id, {
      decision: "approve",
      force: true,
      reviewedHash: (await detail(drifting.id)).currentHash,
    });
    expect(forced.statusCode).toBe(200);
    expect((await getSkill(space, skill.id))!.body).toBe("drift\n");

    // A deleted target cannot be approved.
    const doomed = out<{ id: string }>(await call("propose_skill_change", { skill: "release-notes", body: "late\n", reason: "r" }));
    await deleteSkill(space, skill.id);
    const gone = await decide(doomed.id, { decision: "approve" });
    expect(gone.statusCode).toBe(409);
    expect(gone.json().error.details).toMatchObject({ reason: "target_missing" });
  } finally {
    await w.close();
  }
});

it.skipIf(!(await dbReachable()))("the queue asks a skill-specific question", async () => {
  const { w, spaceId, cookie, call, out } = await setup();
  try {
    const edit = out<{ id: string }>(await call("propose_skill_change", { skill: "release-notes", body: "new\n", reason: "r" }));
    const fresh = out<{ id: string }>(await call("propose_skill_change", { name: "triage", description: "d", reason: "r" }));
    const entries = (await w.call("GET", "/api/review", { space: spaceId, cookie })).json().entries as {
      id: string;
      asks: string;
    }[];
    const asks = (id: string) => entries.find((e) => e.id === `change:${id}`)?.asks;
    expect(asks(edit.id)).toBe("Approving changes this skill for 1 agent: each uses the new text from its next run.");
    expect(asks(fresh.id)).toBe("Approving adds this skill and gives it to the agent that proposed it.");
  } finally {
    await w.close();
  }
});
