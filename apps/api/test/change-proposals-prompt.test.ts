import { expect, it, vi } from "vitest";
import { addMember, createAgent, deleteAgent, getAgent, listAudit, updateAgent, listPromptVersions, promptHash, submitChangeProposal } from "@polvo/db";
import type { HostToolContext, HostToolResult } from "@polvo/engine";
import { agentPromptHandler } from "../src/change-proposals/handlers/agent-prompt.js";
import { withOrchestration } from "./support/orchestration.js";
import { startWorld, dbReachable } from "./support/world.js";

const OLD = "Be kind.\nAnswer briefly.\n";
const NEW = "Be kind.\nAnswer briefly.\nAlways name the file you changed.\n";
const KEY = "sk-" + "a1b2c3d4e5f6g7h8i9j0";

async function setup() {
  const w = await startWorld();
  withOrchestration(w);
  const { spaceId, userId, cookie } = await w.setup();
  const space = await w.spaceRef(spaceId);
  // Bundled, so approving also has a content hash to update.
  const agent = await createAgent(space, {
    name: "Planner",
    slug: "planner",
    harness: "fake",
    model: "fake-1",
    instructions: OLD,
    sourcePlugin: "core",
    sourceKey: "planner",
    sourceHash: "h0",
    contentHash: "c0",
  });
  const other = await createAgent(space, { name: "Other", slug: "other", harness: "fake", model: "fake-1", instructions: "Other prompt." });
  const threadId = (await w.engine.threads.open(space, agent.id)).threadId;
  const tools = w.deps.changeProposals.extension.hostTools ?? [];
  const call = async (name: string, input: unknown, o: { untrusted?: boolean; agentId?: string } = {}): Promise<HostToolResult> => {
    const tool = tools.find((t) => t.name === name)!;
    return tool.call(input, {
      scope: { space, agentId: o.agentId ?? agent.id, runId: "run-1", threadId, untrusted: o.untrusted ?? false },
    } as unknown as HostToolContext);
  };
  const out = <T>(r: HostToolResult) => {
    expect(r).toMatchObject({ ok: true });
    return (r as { output: T }).output;
  };
  const http = (method: "GET" | "POST" | "PATCH", path: string, body?: unknown) => w.call(method, path, { space: spaceId, cookie, body });
  const decide = (id: string, body: unknown) => http("POST", `/api/change-proposals/${id}/decision`, body);
  const detail = async (id: string) => (await http("GET", `/api/change-proposals/${id}`)).json();
  const propose = async (instructions: string, extra: object = {}) =>
    out<{ id: string }>(await call("propose_prompt_change", { instructions, reason: "A recurring correction", ...extra }));
  const refused = async (input: object, message: RegExp) => {
    const r = await call("propose_prompt_change", { reason: "Because", ...input });
    expect(r).toMatchObject({ ok: false, status: "refused", message: expect.stringMatching(message) });
  };
  const instructionsOf = async () => (await getAgent(space, agent.id))!.instructions;
  return { w, space, spaceId, userId, cookie, agent, other, threadId, call, out, http, decide, detail, propose, refused, instructionsOf };
}

it.skipIf(!(await dbReachable()))(
  "get_my_prompt reads only the saved prompt; a proposal changes nothing until approved, then the history holds v1 and v2",
  async () => {
    const { w, space, agent, other, call, out, detail, decide, propose, instructionsOf, userId } = await setup();
    try {
      expect(out(await call("get_my_prompt", {}))).toEqual({ instructions: OLD, contentHash: promptHash(OLD) });
      // Another agent's call reads its own prompt, never this one's.
      expect(out<{ instructions: string }>(await call("get_my_prompt", {}, { agentId: other.id })).instructions).toBe("Other prompt.");
      // Untrusted runs get neither tool.
      for (const name of ["get_my_prompt", "propose_prompt_change"]) {
        const tool = w.deps.changeProposals.extension.hostTools!.find((t) => t.name === name)!;
        expect(await tool.available?.({ untrusted: true } as never)).toBe(false);
        expect(await call(name, { instructions: NEW, reason: "x" }, { untrusted: true })).toMatchObject({ ok: false, status: "refused" });
      }

      // The tool takes no target: an `agentId` an agent adds is dropped, the proposal is for the caller.
      const id = (await propose(NEW, { title: "Name the file", agentId: other.id })).id;
      expect(await detail(id)).toMatchObject({
        kind: "agent_prompt",
        state: "open",
        targetId: agent.id,
        proposerAgentId: agent.id,
        title: "Name the file",
        reason: "A recurring correction",
        baseHash: promptHash(OLD),
        beforeSnapshot: { instructions: OLD },
        payload: { instructions: NEW },
        agentName: "Planner",
        drifted: false,
        redacted: false,
      });
      // Nothing changed before approval, and the history is still empty.
      expect(await instructionsOf()).toBe(OLD);
      expect(await listPromptVersions(space, agent.id)).toEqual([]);
      expect((await getAgent(space, other.id))!.instructions).toBe("Other prompt.");

      const approved = await decide(id, { decision: "approve" });
      expect(approved.statusCode).toBe(200);
      expect(await instructionsOf()).toBe(NEW);
      const versions = await listPromptVersions(space, agent.id);
      expect(versions.map((v) => [v.version, v.source, v.instructions])).toEqual([
        [2, "proposal", NEW],
        [1, "initial", OLD],
      ]);
      expect(versions[0]).toMatchObject({ proposalId: id, note: "A recurring correction", createdBy: userId, contentHash: promptHash(NEW) });
      expect(approved.json().proposal).toMatchObject({ state: "approved", appliedVersion: versions[0]!.id });
      // The bundled agent's content hash follows its new prompt.
      expect((await getAgent(space, agent.id))!.contentHash).not.toBe("c0");
      expect((await listAudit(space, { action: "change_proposal.approved", target: id })).length).toBe(1);
    } finally {
      await w.close();
    }
  },
);

it.skipIf(!(await dbReachable()))(
  "refuses no-op, empty, over-long and secret-looking proposals, and anything for a deleted agent",
  async () => {
    const { w, space, agent, other, call, refused, propose, detail } = await setup();
    try {
      await refused({ instructions: OLD }, /changes nothing/);
      await refused({ instructions: "  \n " }, /can't be empty/);
      await refused({ instructions: "x".repeat(50_001) }, /50000|50,000|too big|at most/i);
      expect((await propose("x".repeat(50_000))).id).toEqual(expect.any(String));
      // A secret in any field, or the mark that stands where one is hidden.
      await refused({ instructions: `${NEW}Use ${KEY}` }, /looks like a secret/);
      await refused({ instructions: `${NEW}token [redacted]` }, /"\[redacted\]", the mark/);
      await refused({ instructions: NEW, reason: `Because ${KEY}` }, /The reason holds what looks like a secret/);
      await refused({ instructions: NEW, title: `Key ${KEY}` }, /The title holds what looks like a secret/);
      await refused({ instructions: NEW, reason: "Because [redacted]" }, /The reason holds "\[redacted\]"/);
      await refused({ instructions: NEW, reason: "   " }, /not valid/);
      // The owner's saved prompt already holds one: the proposal says so instead of failing later.
      await updateAgent(space, other.id, { instructions: `Use ${KEY}` });
      const r = await call("propose_prompt_change", { instructions: "Fresh text", reason: "Clean up" }, { agentId: other.id });
      expect(r).toMatchObject({ ok: false, status: "refused", message: expect.stringMatching(/saved prompt already holds what looks like a secret/) });
      // Nothing from the refusals was stored (only the 50 000 character one that was valid).
      expect(await detail((await propose(NEW + "!")).id)).toMatchObject({ state: "open" });
      // A deleted agent proposes nothing.
      await deleteAgent(space, agent.id);
      await refused({ instructions: NEW }, /deleted/);
    } finally {
      await w.close();
    }
  },
);

it.skipIf(!(await dbReachable()))(
  "handles drift (409 target_changed, then force), request changes, reject, and a deleted target",
  async () => {
    const { w, space, agent, threadId, spaceId, http, decide, detail, propose, instructionsOf } = await setup();
    try {
      const send = vi.spyOn(w.engine.threads, "send");

      // Reject leaves the prompt alone and does not wake the agent.
      const rejected = (await propose(NEW)).id;
      expect((await decide(rejected, { decision: "reject" })).statusCode).toBe(200);
      expect(send).not.toHaveBeenCalled();
      expect(await instructionsOf()).toBe(OLD);

      // Request changes wakes the proposing agent with the note.
      const asked = (await propose(NEW)).id;
      expect((await decide(asked, { decision: "request_changes", note: "Shorter, please" })).statusCode).toBe(200);
      expect(send).toHaveBeenCalledWith(
        space,
        threadId,
        expect.objectContaining({ text: expect.stringContaining('"note":"Shorter, please"'), idempotencyKey: `cp:revise:${asked}` }),
      );
      expect(await instructionsOf()).toBe(OLD);

      // Drift: the owner edits the prompt while the proposal is open.
      const drifting = (await propose(NEW)).id;
      const edited = "Be kind.\nBe brief.\n";
      expect((await http("PATCH", `/api/agents/${agent.id}`, { instructions: edited })).statusCode).toBe(200);
      const stale = await decide(drifting, { decision: "approve" });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.details).toMatchObject({ reason: "target_changed" });
      expect(await detail(drifting)).toMatchObject({ state: "open", drifted: true, currentHash: promptHash(edited) });
      expect(await instructionsOf()).toBe(edited);
      const forced = await decide(drifting, { decision: "approve", force: true, reviewedHash: promptHash(edited) });
      expect(forced.statusCode).toBe(200);
      expect(await instructionsOf()).toBe(NEW);
      // The prompt the owner had is in the history before the proposal's.
      expect((await listPromptVersions(space, agent.id)).map((v) => [v.version, v.source, v.instructions])).toEqual([
        [3, "proposal", NEW],
        [2, "owner", edited],
        [1, "initial", OLD],
      ]);

      // A forced approval with a hash the owner did not review is refused (the prompt moved again).
      const racing = (await propose(`${NEW}More.\n`)).id;
      expect((await http("PATCH", `/api/agents/${agent.id}`, { instructions: "Changed again." })).statusCode).toBe(200);
      const wrong = await decide(racing, { decision: "approve", force: true, reviewedHash: promptHash(NEW) });
      expect(wrong.statusCode).toBe(409);
      expect(wrong.json().error.details).toMatchObject({ reason: "target_changed" });

      // The prompt is read again where it is replaced: a write that lost the race changes nothing.
      const handler = agentPromptHandler({ redactor: w.deps.redactor, propose: (...args) => w.deps.changeProposals.propose(...args) });
      await expect(
        handler.apply(
          space,
          agent.id,
          { instructions: "Late." },
          { userId: "u", proposerAgentId: agent.id },
          { id: racing, reason: "r", expectedHash: promptHash(NEW) },
        ),
      ).rejects.toMatchObject({ details: { reason: "target_changed" } });
      expect(await instructionsOf()).toBe("Changed again.");
      expect((await listPromptVersions(space, agent.id)).length).toBe(4);

      // A deleted target: the card keeps what the prompt was, and approval is refused.
      const doomed = (await propose("Another prompt.\n")).id;
      await deleteAgent(space, agent.id);
      expect(await detail(doomed)).toMatchObject({
        targetMissing: true,
        current: null,
        beforeSnapshot: { instructions: "Changed again." },
      });
      const gone = await decide(doomed, { decision: "approve" });
      expect(gone.statusCode).toBe(409);
      expect(gone.json().error.details).toMatchObject({ reason: "target_missing" });
      void spaceId;
    } finally {
      await w.close();
    }
  },
);

it.skipIf(!(await dbReachable()))(
  "masks a secret already in a stored proposal or the saved prompt, and blocks approval, force included",
  async () => {
    const { w, space, agent, call, decide, detail } = await setup();
    try {
      const secret = "sk-" + "z9y8x7w6v5u4t3s2r1q0";
      const stored = await submitChangeProposal(
        space,
        {
          kind: "agent_prompt",
          targetId: agent.id,
          title: "Old",
          reason: "Old",
          payload: { instructions: `Use ${secret}` },
          beforeSnapshot: { instructions: `was ${secret}` },
          baseHash: promptHash(OLD),
        },
        50,
      );
      const id = stored.proposal!.id;
      const shown = JSON.stringify(await detail(id));
      expect(shown).not.toContain(secret);
      expect(JSON.parse(shown)).toMatchObject({ redacted: true });
      const hidden = await decide(id, { decision: "approve" });
      expect(hidden.statusCode).toBe(409);
      expect(hidden.json().error.details).toMatchObject({ reason: "redacted" });
      const forced = await decide(id, { decision: "approve", force: true, reviewedHash: promptHash(OLD) });
      expect(forced.statusCode).toBe(409);
      expect(forced.json().error.details).toMatchObject({ reason: "redacted" });
      expect(await detail(id)).toMatchObject({ state: "open" });
      // Read tools answer redacted too: a saved prompt that holds a secret is shown masked.
      await updateAgent(space, agent.id, { instructions: `Use ${secret}` });
      const mine = JSON.stringify(await call("get_my_prompt", {}));
      expect(mine).not.toContain(secret);
      expect(mine).toContain("[redacted]");
    } finally {
      await w.close();
    }
  },
);

it.skipIf(!(await dbReachable()))(
  "owner edits and rollbacks share one history: only the owner restores, as a new append-only version",
  async () => {
    const { w, space, spaceId, userId, agent, other, http, decide, propose, instructionsOf } = await setup();
    try {
      // A proposal approved (v1 initial, v2 proposal), then restored to v1 (v3 rollback).
      const id = (await propose(NEW)).id;
      expect((await decide(id, { decision: "approve" })).statusCode).toBe(200);
      const listed = (await http("GET", `/api/agents/${agent.id}/prompt-versions`)).json();
      expect(listed.items.map((v: { version: number; source: string }) => [v.version, v.source])).toEqual([
        [2, "proposal"],
        [1, "initial"],
      ]);
      expect(listed.items[0]).toMatchObject({ agentId: agent.id, instructions: NEW, contentHash: promptHash(NEW), proposalId: id });
      const v1 = listed.items[1].id as string;

      // A plain member can read the history, not restore from it.
      await addMember({ spaceId, userId, role: "member" });
      try {
        expect((await http("GET", `/api/agents/${agent.id}/prompt-versions`)).statusCode).toBe(200);
        const denied = await http("POST", `/api/agents/${agent.id}/prompt-versions/${v1}/rollback`);
        expect(denied.statusCode).toBe(403);
        expect(await instructionsOf()).toBe(NEW);
      } finally {
        await addMember({ spaceId, userId, role: "owner" });
      }

      // Another agent's version, or none, is a 404.
      const otherId = (await http("GET", `/api/agents/${other.id}/prompt-versions`)).json().items;
      expect(otherId).toEqual([]);
      expect((await http("POST", `/api/agents/${other.id}/prompt-versions/${v1}/rollback`)).statusCode).toBe(404);
      expect((await http("POST", `/api/agents/${agent.id}/prompt-versions/00000000-0000-4000-8000-000000000001/rollback`)).statusCode).toBe(404);

      const restored = await http("POST", `/api/agents/${agent.id}/prompt-versions/${v1}/rollback`);
      expect(restored.statusCode).toBe(200);
      expect(restored.json()).toMatchObject({ id: agent.id, instructions: OLD });
      expect(await instructionsOf()).toBe(OLD);
      const after = await listPromptVersions(space, agent.id);
      expect(after.map((v) => [v.version, v.source, v.instructions, v.note])).toEqual([
        [3, "rollback", OLD, "Rolled back to v1"],
        [2, "proposal", NEW, "A recurring correction"],
        [1, "initial", OLD, null],
      ]);
      expect(after[0]!.createdBy).toBe(userId);
      const [audit] = await listAudit(space, { action: "agent.prompt.rollback", target: agent.id });
      expect(audit).toMatchObject({ actorRef: userId, detail: { toVersion: 1, newVersion: 3 } });
      expect((await getAgent(space, agent.id))!.contentHash).not.toBe("c0");

      // Restoring what the agent already holds changes nothing, and is said so.
      const same = await http("POST", `/api/agents/${agent.id}/prompt-versions/${after[0]!.id}/rollback`);
      expect(same.statusCode).toBe(409);
      expect(same.json().error.details).toMatchObject({ reason: "no_change" });
      expect((await listPromptVersions(space, agent.id)).length).toBe(3);
    } finally {
      await w.close();
    }
  },
);
