// The extension's hooks (design 11.7) and the lease seam it stands on (design 2.1, 8.5): a child's
// runs are background work with the lead's limits on tools, the lead's guide reaches only a lead,
// and the lease `runs.leaseOf` hands out is the one `CheckoutLocks.action` accepts.
import { writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeScripts } from "@polvo/kernel/testing";
import { getAgent, getSession, getThread, listSessionRuns } from "@polvo/db";
import { isWorkspaceError } from "@polvo/workspaces";

import { checkoutRefOf } from "../../src/sessions/workdir.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { until } from "../support/engine.js";
import { gated, outputOf, reply, spawnStep, startCrew, toolStep } from "./support.js";
import type { Crew } from "./support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("orchestration hooks", () => {
  let db: TestDb;
  let t: Crew;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space() });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("a lease from runs.leaseOf is accepted by the checkout lock; no lease is busy", async () => {
    const lead = await t.lead();
    t.script(lead, fakeScripts.hang());
    const sent = await t.ask(lead);
    const lease = await until(() => t.engine.runs.leaseOf(sent.runId), "the run's lease");
    const rt = await t.engine.internals.spaces.resolve(t.space);
    const session = (await t.db((d) => getSession(d, sent.sessionId)))!;
    const ref = checkoutRefOf(t.engine.internals.spaces, rt, session)!;
    writeFileSync(path.join(ref.checkoutPath, "leased.txt"), "under the lease\n");
    const workspaces = t.engine.internals.deps.workspaces;
    const author = { name: "Owner", email: "owner@test.invalid" };

    const refused = await workspaces.commit(ref, { message: "no lease", author }).then(
      () => null,
      (err: unknown) => err,
    );
    expect(isWorkspaceError(refused, "busy")).toBe(true);
    const done = await workspaces.commit(ref, { message: "with the lease", author }, { lease });
    expect(done.sha).toMatch(/^[0-9a-f]{40}$/);
    // Through the engine's own commit too (what `spawn` uses).
    writeFileSync(path.join(ref.checkoutPath, "leased2.txt"), "again\n");
    const viaActions = await t.engine.internals.actions.commitRef(t.space, rt, session, ref, {
      message: "via commitRef",
      by: { userId: t.ownerId },
      lease,
    });
    expect(viaActions.sha).toMatch(/^[0-9a-f]{40}$/);

    await t.engine.runs.cancel(t.space, sent.runId, "user");
    await t.settle();
    expect(t.engine.runs.leaseOf(sent.runId)).toBeNull();
  });

  it("plans a child's runs in the background class with the intersected grants, also for the owner", async () => {
    const lead = await t.lead("Lead", { allowedTools: ["test_read"] });
    const kid = await t.member("Kid", { allowedTools: ["test_read", "test_extra"] });
    await t.line(lead, kid);
    t.script(lead, [spawnStep({ agent: kid.name, task: "plan me", title: "planned" }), ...reply()]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    await t.settle();
    const child = await t.childOf(sent.threadId, "planned");
    expect(child.grants).toEqual({ tools: ["test_read"], credentials: [] });

    const { childSession, leadSession, kidAgent, leadAgent } = await t.db(async (d) => ({
      childSession: (await getSession(
        d,
        (await getThread(d, child.childThreadId))!.currentSessionId!,
      ))!,
      leadSession: (await getSession(d, sent.sessionId))!,
      kidAgent: (await getAgent(d, kid.id))!,
      leadAgent: (await getAgent(d, lead.id))!,
    }));
    const ext = t.orch.extension;
    const plan: NonNullable<typeof ext.planRun> = (space, input) => ext.planRun!(space, input);
    const fromLead = await plan(t.space, {
      session: childSession,
      agent: kidAgent,
      origin: { kind: "delegation", parentRunId: sent.runId },
    });
    expect(fromLead).toEqual({
      queueClass: "background",
      grants: { tools: ["test_read"], credentials: [] },
    });
    const fromOwner = await plan(t.space, {
      session: childSession,
      agent: kidAgent,
      origin: { kind: "owner", userId: t.ownerId },
    });
    expect(fromOwner).toEqual({
      queueClass: "first",
      grants: { tools: ["test_read"], credentials: [] },
    });
    // The lead's own runs (also a wake-up) are not planned here: first class, its own grants.
    expect(
      await plan(t.space, {
        session: leadSession,
        agent: leadAgent,
        origin: { kind: "delegation", parentRunId: sent.runId },
      }),
    ).toBeNull();
    // The child's actual run used the intersected grants.
    const childRun = (await t.db((d) => listSessionRuns(d, childSession.id)))[0]!;
    expect(childRun.grants).toEqual({ tools: ["test_read"], credentials: [] });
  });

  it("gives the guide to a lead's runs only, and lists the children with their numbers", async () => {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    // The lead lists its children once the kid wrote its file.
    let wrote = false;
    t.script(
      lead,
      gated(
        [spawnStep({ agent: kid.name, task: "write a file", title: "writer" })],
        () => wrote,
        [toolStep("children", {}), ...reply()],
      ),
    );
    t.script(
      kid,
      gated(
        [{ writeFile: { path: "out.txt", content: "one\ntwo\n" } }],
        () => void (wrote = true),
        reply("wrote it"),
      ),
    );
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    await t.settle();
    const child = await t.childOf(sent.threadId, "writer");
    const guide = "You can start children with spawn. You are woken when they report.";
    expect(t.fake.runs.find((r) => r.runId === sent.runId)!.instructions).toContain(guide);
    const childRunId = child.lastRunId!;
    expect(t.fake.runs.find((r) => r.runId === childRunId)!.instructions).not.toContain(guide);

    const listed = outputOf<{ children: Record<string, unknown>[] }>(t.results("children")[0]);
    expect(listed.children).toEqual([
      expect.objectContaining({
        child: child.id,
        agent: kid.name,
        title: "writer",
        kind: "stacked",
        closed: false,
        files: 1,
        lines: 2,
        behind: 0,
        checks: "not_run",
        checksStale: false,
      }),
    ]);
    const views = await t.orch.children(t.space, sent.threadId);
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      id: child.id,
      agentId: kid.id,
      state: "reported",
      additions: 2,
    });
  });
});
