import { existsSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Runs, type EndReason, type RunEvent, type RunState } from "@polvo/kernel";
import { assertRunLog, fakeScripts } from "@polvo/kernel/testing";
import { getApproval, getRun, getSession, listChildRuns } from "@polvo/db";

import { ASKED_BY, recoverDelegations } from "../../src/index.js";
import { owner, until } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { handOff, ofType, posted, startTeam } from "./support.js";
import type { Team } from "./support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const by = (t: Team) => ({ userId: t.ownerId, via: "app" as const });

/** The first helper of a run, once it exists. */
const childOf = (t: Team, runId: string) =>
  until(async () => (await listChildRuns(t.space, runId))[0], "the helper's run");

/** Positions of the first event of each type, for "this came before that". */
const firstAt = (events: RunEvent[], ...types: RunEvent["type"][]) =>
  types.map((type) => events.findIndex((e) => e.type === type));

describe.skipIf(!reachable)("delegation over time", () => {
  let db: TestDb;
  let t: Team;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startTeam({ space: await db.space(), config: { holdMs: 150 } });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("holds a long call up to the harness limit, then completes it through wait", async () => {
    const lead = await t.member("Lead");
    const wren = await t.member("Wren");
    await t.line(lead, wren);
    t.script(lead, handOff(wren, "a job longer than the hold"));
    t.script(wren, fakeScripts.slow(600, 50, "took a while, done"));
    const sent = await t.ask(lead);
    expect((await t.done(sent.runId)).state).toBe("succeeded");

    const result = t.result("a job longer than the hold");
    expect(result.waits).toBeGreaterThan(0);
    expect(result).toMatchObject({
      ok: true,
      payload: { status: "done", agent: wren.name, state: "succeeded" },
    });
    const events = await t.events(sent.runId);
    assertRunLog(events);
    // One call on the transcript, open for as long as the helper works.
    const calls = ofType(events, "tool.started").filter((e) => e.name === "delegate");
    expect(calls).toHaveLength(1);
    const closed = ofType(events, "tool.finished").find(
      (e) => e.toolCallId === calls[0]!.toolCallId,
    )!;
    expect(closed.ok).toBe(true);
    expect(closed.durationMs).toBeGreaterThanOrEqual(500);
    expect(events.indexOf(closed)).toBeGreaterThan(firstAt(events, "delegation.finished")[0]!);
  });

  it("stops every descendant when the owner stops the parent, and records what each had done", async () => {
    const lead = await t.member("Lead");
    const mid = await t.member("Mid");
    const leaf = await t.member("Leaf");
    await t.line(lead, mid);
    await t.line(mid, leaf);
    t.script(lead, handOff(mid, "dig"));
    t.script(mid, handOff(leaf, "dig deeper"));
    t.script(leaf, fakeScripts.hang());
    const sent = await t.ask(lead);
    const midRun = await childOf(t, sent.runId);
    const leafRun = await childOf(t, midRun.id);
    await until(() => t.fake.runs.some((r) => r.runId === leafRun.id), "the leaf to start");
    // Its first words are still in the log's buffer (deltas are coalesced); give them a moment.
    await new Promise((r) => setTimeout(r, 500));
    expect(
      t.delegation
        .inFlight()
        .map((f) => f.childRunId)
        .sort(),
    ).toEqual([midRun.id, leafRun.id].sort());

    await t.engine.runs.stop(t.space, sent.runId, { userId: t.ownerId });
    expect(await t.done(sent.runId)).toMatchObject({ state: "cancelled", endReason: "user" });
    expect(await getRun(t.space, midRun.id)).toMatchObject({
      status: "cancelled",
      endReason: "parent",
    });
    expect(await getRun(t.space, leafRun.id)).toMatchObject({
      status: "cancelled",
      endReason: "parent",
    });
    expect(t.delegation.inFlight()).toEqual([]);

    // Each parent's log has the end of its delegation before its own report.
    for (const [runId, said] of [
      [sent.runId, null],
      [midRun.id, "Working..."],
    ] as const) {
      const events = await t.events(runId);
      assertRunLog(events);
      const [finished] = ofType(events, "delegation.finished");
      expect(finished).toMatchObject({ state: "cancelled" });
      // The leaf's partial result: what it had said when it was stopped.
      if (said) expect(finished!.summary).toBe(said);
      const [end, report] = firstAt(events, "delegation.finished", "report");
      expect(end).toBeGreaterThan(-1);
      expect(end).toBeLessThan(report!);
    }
    // The owner's stop is named where the lead's chat shows it; the helper further down was
    // stopped by the run that started it.
    const stopNotice = async (runId: string) =>
      ofType(await t.events(runId), "notice").find((n) => n.code === "delegation_stopped")?.message;
    expect(await stopNotice(sent.runId)).toBe(
      `${mid.name} was stopped because ${lead.name}'s run ended: the owner stopped it.`,
    );
    expect(await stopNotice(midRun.id)).toBe(
      `${leaf.name} was stopped because ${mid.name}'s run ended: the run that started it was stopped.`,
    );
    assertRunLog(await t.events(leafRun.id));
    for (const run of [midRun, leafRun]) {
      const session = (await getSession(t.space, run.sessionId))!;
      expect(session.endedAt).toBeInstanceOf(Date);
      expect(session.checkoutPath).toBeNull();
    }
  });

  // The Voice calls plugin stops a call's hand-off through the kernel's `Runs.cancel`: `user` when
  // the talker's `stop_work` asks, `parent` when the call ends. The agent the hand-off delegated
  // to stops with it, and the hand-off's log says so.
  it.each<EndReason>(["user", "parent"])(
    "a call's hand-off cancelled through the kernel's Runs (%s) stops the agent it delegated to",
    async (reason) => {
      const lead = await t.member("Lead");
      const wren = await t.member("Wren");
      await t.line(lead, wren);
      t.script(lead, handOff(wren, "dig for the call"));
      t.script(wren, fakeScripts.hang());
      const runs = t.kernel.services.get(Runs);
      const call = await t.engine.sessions.createCall(t.space, { agentId: lead.id, userId: t.ownerId });
      const started = await runs.start(t.space, {
        agentId: lead.id,
        prompt: "dig for the call",
        origin: owner(t.ownerId),
        parentSessionId: call.sessionId,
      });
      const child = await childOf(t, started.runId);
      await until(() => t.fake.runs.some((r) => r.runId === child.id), "the helper to start");

      await runs.cancel(t.space, started.runId, reason);
      expect(await t.done(started.runId)).toMatchObject({ state: "cancelled", endReason: reason });
      expect(await getRun(t.space, child.id)).toMatchObject({ status: "cancelled", endReason: "parent" });
      expect(t.delegation.inFlight()).toEqual([]);
      const events = await t.events(started.runId);
      assertRunLog(events);
      expect(ofType(events, "delegation.finished")).toMatchObject([{ state: "cancelled" }]);
      expect(ofType(events, "notice").map((n) => n.code)).toContain("delegation_stopped");
    },
  );

  it("stops a helper whose caller finished without waiting for it, and the thread goes on", async () => {
    const lead = await t.member("Lead");
    const wren = await t.member("Wren");
    await t.line(lead, wren);
    // The model gets the handle, ignores it and ends its turn (architecture risk 2). It lingers a
    // moment first, so the helper has said something by the time it is stopped.
    t.script(lead, [
      ...handOff(wren, "left behind", { follow: false }).slice(0, 1),
      { sleepMs: 1000 },
      ...fakeScripts.reply("I'm done."),
    ]);
    t.script(wren, fakeScripts.hang());
    const sent = await t.ask(lead);
    expect((await t.done(sent.runId)).state).toBe("succeeded");

    expect(t.result("left behind").payload).toMatchObject({ status: "pending" });
    const [child] = await listChildRuns(t.space, sent.runId);
    expect(child).toMatchObject({ status: "cancelled", endReason: "parent" });
    const events = await t.events(sent.runId);
    assertRunLog(events);
    expect(ofType(events, "delegation.finished")[0]).toMatchObject({
      state: "cancelled",
      summary: "Working...",
    });
    const [end, report] = firstAt(events, "delegation.finished", "report");
    expect(end).toBeLessThan(report!);
    // The chat says why the helper was stopped, not only that it was.
    expect(ofType(events, "notice").filter((n) => n.code === "delegation_stopped")).toMatchObject([
      {
        message: `${wren.name} was stopped because ${lead.name}'s run ended: ${lead.name} finished its turn without waiting for ${wren.name}'s report.`,
      },
    ]);

    // The next message resumes the same conversation and can ask again.
    t.script(lead, handOff(wren, "asked again"));
    t.script(wren, fakeScripts.reply("done this time"));
    const next = await t.ask(lead);
    expect((await t.done(next.runId)).state).toBe("succeeded");
    expect(t.fake.calls.find((c) => c.req.runId === next.runId)!.mode).toBe("resume");
    expect(t.result("asked again")).toMatchObject({ ok: true, payload: { state: "succeeded" } });
  });

  it("reports a helper that failed or crashed as a finished delegation the caller can read", async () => {
    const lead = await t.member("Lead");
    const wren = await t.member("Wren");
    await t.line(lead, wren);
    t.script(lead, [
      ...handOff(wren, "refuse this").slice(0, 1),
      ...handOff(wren, "crash on this"),
    ]);
    t.script(wren, fakeScripts.failedResult("the model refused"));
    t.script(wren, fakeScripts.crash("boom: something broke"));
    const sent = await t.ask(lead);
    expect((await t.done(sent.runId)).state).toBe("succeeded");

    const refused = t.result("refuse this");
    expect(refused).toMatchObject({ ok: true, payload: { status: "done", state: "failed" } });
    expect((refused.payload as { summary: string }).summary).toContain(
      `${wren.name} did not finish: it failed.`,
    );
    expect((refused.payload as { summary: string }).summary).toContain("the model refused");
    expect(t.result("crash on this")).toMatchObject({
      payload: { status: "done", state: "failed" },
    });
    const events = await t.events(sent.runId);
    assertRunLog(events);
    expect(ofType(events, "delegation.finished").map((e) => e.state)).toEqual(["failed", "failed"]);
    const children = await listChildRuns(t.space, sent.runId);
    expect(children.map((c) => [c.status, c.endReason])).toEqual([
      ["failed", "error"],
      ["failed", "error"],
    ]);
  });

  it("bounds the helper by what its caller has left, and the caller by what its helper spends", async () => {
    const lead = await t.member("Lead", { runCapMicrousd: 300_000 });
    const wren = await t.member("Wren");
    await t.line(lead, wren);
    t.script(lead, handOff(wren, "spend too much"));
    t.script(wren, [
      { emit: { kind: "cost", microusd: 400_000, mode: "total", estimated: false } },
      { hang: true },
    ]);
    const sent = await t.ask(lead);
    // The helper's own cap would be the space's $2.00; under this caller it is $0.30.
    expect(await t.done(sent.runId)).toMatchObject({ state: "capped", endReason: "budget" });
    const [child] = await listChildRuns(t.space, sent.runId);
    expect(child).toMatchObject({ status: "capped", endReason: "budget" });
    // What the caller had left when it asked: its $0.30 less what it had already spent itself.
    const cap = t.request(child!.id).limits.maxCostMicrousd;
    expect(cap).toBeGreaterThan(250_000);
    expect(cap).toBeLessThanOrEqual(300_000);
    const parent = (await getRun(t.space, sent.runId))!;
    expect(parent.delegatedCostMicrousd).toBe(child!.costMicrousd);
    const events = await t.events(sent.runId);
    assertRunLog(events);
    expect(ofType(events, "delegation.finished")[0]).toMatchObject({
      state: "capped",
      costMicrousd: child!.costMicrousd,
    });
  });

  it("takes a helper's guess off its caller again when the helper's own figure comes in lower", async () => {
    const lead = await t.member("Lead");
    const wren = await t.member("Wren");
    await t.line(lead, wren);
    t.script(lead, handOff(wren, "guess high, bill low"));
    t.script(wren, [
      // The engine's guess: 10,000 tokens of context read on each of two turns.
      { emit: { kind: "context", usedTokens: 10_000, limitTokens: 200_000 } },
      { emit: { kind: "turn", n: 1 } },
      { emit: { kind: "turn", n: 2 } },
      // Long enough for a checkpoint (every 100 ms here) to roll the guess up to the caller.
      { sleepMs: 2000 },
      // Then the harness's own tokens, far fewer: a better source, so the figure drops.
      { emit: { kind: "usage", inputTokens: 500, outputTokens: 50, mode: "total" } },
      { emit: { kind: "text", messageId: "m1", text: "counted", delta: false } },
      { emit: { kind: "result", ok: true, text: "counted", stopReason: "end_turn", numTurns: 2 } },
    ]);
    const sent = await t.ask(lead);

    // While the helper works, its caller carries the guess.
    const child = await childOf(t, sent.runId);
    const guessed = await until(async () => {
      const parent = (await getRun(t.space, sent.runId))!;
      return parent.delegatedCostMicrousd > 10_000 ? parent.delegatedCostMicrousd : null;
    }, "the helper's guess on its caller");

    const outcome = await t.done(sent.runId);
    expect(outcome.state).toBe("succeeded");
    const own = (r: { costMicrousd: number; toolCostMicrousd: number }) =>
      r.costMicrousd + r.toolCostMicrousd;
    const done = (await getRun(t.space, child.id))!;
    expect(done.status).toBe("succeeded");
    expect(done.costMicrousd).toBeGreaterThan(0);
    expect(own(done)).toBeLessThan(guessed);
    // The caller's stored figure and its live meter both end at the helper's final cost.
    const parent = (await getRun(t.space, sent.runId))!;
    expect(parent.delegatedCostMicrousd).toBe(own(done));
    expect(outcome.costMicrousd).toBe(own(parent) + own(done));
    const events = await t.events(sent.runId);
    assertRunLog(events);
    expect(ofType(events, "report")[0]!.report.costMicrousd).toBe(own(parent) + own(done));
    expect(ofType(events, "delegation.finished")[0]).toMatchObject({
      state: "succeeded",
      costMicrousd: own(done),
    });
  });

  it("shows a helper's approval in the parent's thread, says who asked, and takes the answer there", async () => {
    posted.length = 0;
    const tools = { allowedTools: ["test_post"] };
    const lead = await t.member("Lead", tools);
    const mid = await t.member("Mid", tools);
    const leaf = await t.member("Leaf", tools);
    await t.line(lead, mid);
    await t.line(mid, leaf);
    t.script(lead, handOff(mid, "get it posted"));
    t.script(mid, handOff(leaf, "post it"));
    t.script(leaf, fakeScripts.approval("test_post", { text: "from the leaf" }, "posted"));
    const sent = await t.ask(lead);

    // Two levels down, and the card is in the log of the run the owner is watching.
    const asked = await until(
      async () => ofType(await t.events(sent.runId), "approval.requested")[0],
      "the approval in the parent's thread",
    );
    expect(asked).toMatchObject({ action: "Post", summary: 'Post "from the leaf"' });
    expect(asked.details).toEqual([
      { label: ASKED_BY, value: `${leaf.name}, helping ${mid.name}` },
    ]);
    expect(asked.toolCallId).toBeUndefined();
    const row = (await getApproval(t.space, asked.approvalId))!;
    const midRun = await childOf(t, sent.runId);
    const leafRun = await childOf(t, midRun.id);
    expect(row).toMatchObject({ runId: leafRun.id, agentId: leaf.id, status: "pending" });
    expect(posted).toEqual([]);

    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", by(t));
    expect((await t.done(sent.runId)).state).toBe("succeeded");
    expect(posted).toEqual(["from the leaf"]);

    for (const runId of [sent.runId, midRun.id, leafRun.id]) {
      const events = await t.events(runId);
      assertRunLog(events);
      expect(ofType(events, "approval.requested").map((e) => e.approvalId)).toEqual([
        asked.approvalId,
      ]);
      expect(ofType(events, "approval.resolved")).toMatchObject([
        { approvalId: asked.approvalId, status: "approved", via: "app" },
      ]);
    }
    const events = await t.events(sent.runId);
    const order = firstAt(
      events,
      "delegation.started",
      "approval.requested",
      "approval.resolved",
      "delegation.finished",
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(ofType(events, "tool.progress").map((p) => p.message)).toContain(
      `${mid.name} needs your OK.`,
    );
  });

  it("closes a helper's approval in the parent's thread when the parent is stopped", async () => {
    const tools = { allowedTools: ["test_post"] };
    const lead = await t.member("Lead", tools);
    const wren = await t.member("Wren", tools);
    await t.line(lead, wren);
    t.script(lead, handOff(wren, "post, then be stopped"));
    t.script(wren, fakeScripts.approval("test_post", { text: "never sent" }));
    const sent = await t.ask(lead);
    const asked = await until(
      async () => ofType(await t.events(sent.runId), "approval.requested")[0],
      "the approval in the parent's thread",
    );
    await t.engine.runs.stop(t.space, sent.runId, { userId: t.ownerId });
    await t.done(sent.runId);

    const events = await t.events(sent.runId);
    assertRunLog(events);
    expect(ofType(events, "approval.resolved")).toMatchObject([
      { approvalId: asked.approvalId, status: "cancelled" },
    ]);
    const [resolved, finished] = firstAt(events, "approval.resolved", "delegation.finished");
    expect(resolved).toBeLessThan(finished!);
    // A late answer changes nothing.
    const late = await t.engine.approvals.decide(t.space, asked.approvalId, "approve", by(t));
    expect(late.status).toBe("cancelled");
  });

  it("writes the events the chat folds into a handoff card", async () => {
    const lead = await t.member("Lead");
    const wren = await t.member("Wren");
    await t.line(lead, wren);
    t.script(lead, handOff(wren, "make the card"));
    t.script(wren, fakeScripts.reply("the card is made"));
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const events = await t.events(sent.runId);
    const [child] = await listChildRuns(t.space, sent.runId);

    // The shapes of `packages/shared/src/run-events.ts`, field for field (the engine may not
    // import that package; `assertRunLog` has already held them to the kernel's strict schemas).
    const envelope = ["at", "runId", "seq", "type"];
    const keys = (e: RunEvent) => Object.keys(e).sort();
    const started = ofType(events, "delegation.started")[0]!;
    const finished = ofType(events, "delegation.finished")[0]!;
    expect(keys(started)).toEqual(
      [...envelope, "childRunId", "childSessionId", "delegationId", "task", "toAgentId"].sort(),
    );
    expect(keys(finished)).toEqual(
      [...envelope, "costMicrousd", "delegationId", "state", "summary"].sort(),
    );
    for (const p of ofType(events, "tool.progress"))
      expect(keys(p)).toEqual([...envelope, "message", "toolCallId"].sort());

    // What `apps/web/src/routes/chat/run.ts` does with them: a part that is "working" while its
    // state is null, then carries the state and summary; the card links to
    // /chat/<threadId>/work/<childSessionId>.
    interface Part {
      id: string;
      toAgentId: string;
      childSessionId: string;
      task: string;
      state: RunState | null;
      summary: string | null;
    }
    const seen: Part[] = [];
    const parts = new Map<string, Part>();
    for (const e of events) {
      if (e.type === "delegation.started")
        parts.set(e.delegationId, {
          id: e.delegationId,
          toAgentId: e.toAgentId,
          childSessionId: e.childSessionId,
          task: e.task,
          state: null,
          summary: null,
        });
      else if (e.type === "delegation.finished" && parts.has(e.delegationId))
        parts.set(e.delegationId, {
          ...parts.get(e.delegationId)!,
          state: e.state,
          summary: e.summary,
        });
      else continue;
      seen.push(parts.get(e.delegationId)!);
    }
    expect(seen).toEqual([
      {
        id: started.delegationId,
        toAgentId: wren.id,
        childSessionId: child!.sessionId,
        task: "make the card",
        state: null,
        summary: null,
      },
      {
        id: started.delegationId,
        toAgentId: wren.id,
        childSessionId: child!.sessionId,
        task: "make the card",
        state: "succeeded",
        summary: "the card is made",
      },
    ]);
    // The work screen reads that session: it is the helper's, under the thread's own session.
    expect(await getSession(t.space, child!.sessionId)).toMatchObject({
      agentId: wren.id,
      parentSessionId: sent.sessionId,
    });
    expect((await t.events(child!.id)).at(-1)).toMatchObject({
      type: "run.status",
      status: "succeeded",
    });
  });
});

// The crash is played in one process, as in ../recovery: the first engine is abandoned as it is
// and a second one is started over the same database and files.
describe.skipIf(!reachable)("delegation across a restart", () => {
  let db: TestDb;
  const crashed: Team[] = [];
  const live: Team[] = [];

  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    for (const e of live) await e.dispose();
    // Only now: a crashed engine still holds its runs, and disposing it would end them.
    for (const e of crashed) await e.dispose().catch(() => undefined);
    await db?.cleanup();
  });

  it("closes both runs with the reason, leaves nothing half-linked, and the next message resumes", async () => {
    posted.length = 0;
    const a = await startTeam({ space: await db.space() });
    crashed.push(a);
    const ws = await a.workspace();
    const tools = { allowedTools: ["test_post"] };
    const lead = await a.member("Lead", { ...tools, defaultWorkspaceId: ws.id });
    const wren = await a.member("Wren", tools);
    await a.line(lead, wren);
    a.script(lead, handOff(wren, "draft and post"));
    a.script(wren, [
      { writeFile: { path: "draft.md", content: "half written\n" } },
      ...fakeScripts.approval("test_post", { text: "hello" }),
    ]);
    const sent = await a.ask(lead);
    const asked = await until(
      async () => ofType(await a.events(sent.runId), "approval.requested")[0],
      "the helper's approval in the parent's thread",
    );
    const child = await childOf(a, sent.runId);
    const workdir = a.request(sent.runId).workdir;
    const [started] = ofType(await a.events(sent.runId), "delegation.started");

    // The process dies. Delegation's recovery runs first, then the engine's (which `startTeam`
    // does when it opens the space).
    a.crash();
    const closed = await recoverDelegations(
      { isLive: () => false, redactor: a.redactor, log: a.log },
      a.space,
    );
    expect(closed).toEqual({ delegations: [started!.delegationId], sessions: [child.sessionId] });
    const b = await startTeam({ space: a.space, dataDir: a.dataDir });
    live.push(b);
    expect([...b.recovered.runs].sort()).toEqual([sent.runId, child.id].sort());
    expect(b.recovered.approvals).toEqual([asked.approvalId]);
    // Nothing is left for a second pass.
    expect(await b.delegation.recoverSpace(b.space)).toEqual({ delegations: [], sessions: [] });

    for (const runId of [sent.runId, child.id]) {
      expect(await getRun(b.space, runId)).toMatchObject({
        status: "failed",
        endReason: "restart",
      });
      assertRunLog(await b.events(runId));
    }
    const events = await b.events(sent.runId);
    expect(ofType(events, "approval.resolved")).toMatchObject([
      { approvalId: asked.approvalId, status: "cancelled" },
    ]);
    expect(ofType(events, "delegation.finished")).toMatchObject([
      {
        delegationId: started!.delegationId,
        state: "failed",
        summary: `The app restarted while ${wren.name} was working on this.`,
      },
    ]);
    const order = firstAt(
      events,
      "delegation.started",
      "approval.requested",
      "approval.resolved",
      "delegation.finished",
      "notice",
      "report",
    );
    expect(order.slice(0, 4)).toEqual([...order.slice(0, 4)].sort((x, y) => x - y));
    expect(ofType(events, "notice").at(-1)).toMatchObject({ code: "restart" });
    expect(events.indexOf(ofType(events, "notice").at(-1)!)).toBeGreaterThan(order[3]!);
    expect(ofType(events, "tool.finished").at(-1)).toMatchObject({ name: "delegate", ok: false });
    expect((await getApproval(b.space, asked.approvalId))!.status).toBe("cancelled");
    expect(posted).toEqual([]);

    // The helper's session is closed and has let go of the folder; the caller's keeps it.
    const helper = (await getSession(b.space, child.sessionId))!;
    expect(helper.endedAt).toBeInstanceOf(Date);
    expect(helper.checkoutPath).toBeNull();
    expect((await getSession(b.space, sent.sessionId))!.checkoutPath).toBe(workdir);
    expect(existsSync(path.join(workdir, "draft.md"))).toBe(true);

    // The next message resumes the parent's conversation in the same folder and can delegate.
    b.script(lead, handOff(wren, "post it after all"));
    b.script(wren, fakeScripts.reply("done this time"));
    const next = await b.ask(lead);
    expect((await b.done(next.runId)).state).toBe("succeeded");
    const call = b.fake.calls.find((c) => c.req.runId === next.runId)!;
    expect(call.mode).toBe("resume");
    expect(call.req.workdir).toBe(workdir);
    expect(b.result("post it after all")).toMatchObject({
      ok: true,
      payload: { status: "done", state: "succeeded" },
    });
    assertRunLog(await b.events(next.runId));
  });
});
