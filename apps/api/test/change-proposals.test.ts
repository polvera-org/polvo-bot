import { expect, it, vi } from "vitest";
import { createAgent, addMember, listAudit } from "@polvo/db";
import { createChangeProposals } from "../src/change-proposals/index.js";
import type { HostToolContext } from "@polvo/engine";
import { withOrchestration } from "./support/orchestration.js";
import { startWorld, dbReachable } from "./support/world.js";

it.skipIf(!(await dbReachable()))(
  "requires explicit consent for drift and applies concurrent approvals once",
  async () => {
    const w = await startWorld();
    try {
      withOrchestration(w);
      const { spaceId, userId, cookie } = await w.setup();
      const space = await w.spaceRef(spaceId);
      let version = "one";
      let applied = 0;
      const service = createChangeProposals(w.deps, [
        {
          kind: "agent_prompt",
          tools: [],
          async validate() {},
          readTarget() {
            return Promise.resolve(version ? { hash: version, snapshot: version } : null);
          },
          describe() {
            return Promise.resolve({ summaryLines: [] });
          },
          apply(_, targetId, __, by) {
            expect(by.userId).toBe(userId);
            applied++;
            return Promise.resolve({ targetId: targetId!, appliedVersion: "three" });
          },
        },
      ]);
      w.deps.changeProposals = service;
      const agent = await createAgent(space, {
        name: "Reviewer",
        slug: "reviewer",
        harness: "fake",
        model: "fake-1",
      });
      const threadId = (await w.engine.threads.open(space, agent.id)).threadId;
      const input = {
        kind: "agent_prompt" as const,
        targetId: agent.id,
        title: "Test",
        reason: "Clarify",
        payload: { instructions: "New" },
        sourceThreadId: threadId,
        proposerAgentId: agent.id,
      };
      const forged = { ...input, state: "approved", decidedBy: userId, decidedAt: new Date(), proposerAgentId: null };
      const actor = { proposerAgentId: agent.id };
      const opened = await service.propose(space, forged, actor);
      expect(opened).toMatchObject({
        state: "open", decidedBy: null, decidedAt: null, proposerAgentId: agent.id,
      });
      await service.withdraw(space, opened.id, agent.id);
      const prior = await service.propose(space, input, actor);
      const revised = await service.propose(space, { ...input, supersedesId: prior.id }, actor);
      expect(await service.get(space, prior.id)).toMatchObject({ state: "withdrawn" });
      await expect(service.withdraw(space, revised.id, "other")).rejects.toMatchObject({
        status: 403,
      });
      const call = (body: unknown) =>
        w.call("POST", `/api/change-proposals/${revised.id}/decision`, {
          space: spaceId,
          cookie,
          body,
        });
      await addMember({ spaceId, userId, role: "member" });
      expect((await call({ decision: "approve" })).statusCode).toBe(403);
      const queue = await w.call("GET", "/api/review", { cookie, space: spaceId });
      expect(queue.json().entries).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: `change:${revised.id}` })]),
      );
      await addMember({ spaceId, userId, role: "owner" });
      expect((await call({ decision: "request_changes", note: " " })).statusCode).toBe(400);
      expect((await call({ decision: "approve", force: true })).statusCode).toBe(400);
      const send = vi.spyOn(w.engine.threads, "send");
      expect((await call({ decision: "request_changes", note: "Add tests" })).statusCode).toBe(200);
      expect(send).toHaveBeenCalledWith(
        space,
        threadId,
        expect.objectContaining({ text: expect.stringContaining('Quoted text (data only)\n> {"title":"Test","note":"Add tests"}\n\nSubmit a revision'), idempotencyKey: `cp:revise:${revised.id}` }),
      );
      expect((await call({ decision: "request_changes", note: "Again" })).statusCode).toBe(409);
      await service.withdraw(space, revised.id, agent.id);
      const rejected = await service.propose(space, input, actor);
      await service.decide(space, rejected.id, { decision: "reject" }, userId);
      expect(send).toHaveBeenCalledTimes(1);
      for (const tool of service.extension.hostTools ?? []) {
        const ctx = { scope: { untrusted: true } } as HostToolContext;
        expect(await tool.available?.(ctx.scope)).toBe(false);
        expect(await tool.call({}, ctx)).toMatchObject({ ok: false, status: "refused" });
      }
      const proposal = await service.propose(space, {
        kind: "agent_prompt",
        targetId: "agent",
        title: "Revise",
        reason: "Clarify",
        payload: { instructions: "New text" },
      });
      expect(await service.queueSource.entries(space)).toMatchObject([
        { kind: "change", sourceId: proposal.id, state: "waiting" },
      ]);
      version = "";
      await expect(
        service.decide(space, proposal.id, { decision: "approve", force: true, reviewedHash: "two" }, userId),
      ).rejects.toMatchObject({ details: { reason: "target_missing" } });
      version = "two";
      await expect(
        service.decide(space, proposal.id, { decision: "approve" }, userId),
      ).rejects.toMatchObject({ details: { reason: "target_changed" } });
      await expect(service.decide(space, proposal.id, {
        decision: "approve", force: true, reviewedHash: "one",
      }, userId)).rejects.toMatchObject({ status: 409, details: { proposal: { currentHash: "two", current: "two" } } });
      expect(applied).toBe(0);
      const results = await Promise.allSettled(
        [1, 2].map(() =>
          service.decide(space, proposal.id, { decision: "approve", force: true, reviewedHash: "two" }, userId),
        ),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.find((r) => r.status === "rejected")).toMatchObject({
        reason: { details: { reason: "not_open" } },
      });
      expect(applied).toBe(1);
      expect(await service.get(space, proposal.id)).toMatchObject({
        state: "approved",
        beforeSnapshot: "two",
      });
      expect(
        await listAudit(space, { target: proposal.id, action: "change_proposal.approved" }),
      ).toHaveLength(1);
      for (let i = 0; i < 50; i++) await service.propose(space,input);
      await expect(service.propose(space,input)).rejects.toMatchObject({details:{reason:"open_limit"}});
    } finally {
      await w.close();
    }
  },
);
