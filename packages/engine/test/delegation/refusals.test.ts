import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertRunLog, fakeScripts } from "@polvo/kernel/testing";
import { listChildRuns } from "@polvo/db";

import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { handOff, ofType, refusalOf, startTeam } from "./support.js";
import type { Team } from "./support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

// Every refusal is a normal tool result: a typed reason, and a sentence the model can act on and
// the owner can read on the tool's row. A refused call starts nothing.
describe.skipIf(!reachable)("delegation refusals", () => {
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

  /** The run ended well, its log is well formed, and it has exactly `children` helpers. */
  async function settled(runId: string, children = 0) {
    expect((await t.done(runId)).state).toBe("succeeded");
    const events = await t.events(runId);
    assertRunLog(events);
    expect(await listChildRuns(t.space, runId)).toHaveLength(children);
    expect(ofType(events, "delegation.started")).toHaveLength(children);
    return events;
  }

  it("no line: names who can be asked instead", async () => {
    const lead = await t.member("Lead");
    const wren = await t.member("Wren");
    const quill = await t.member("Quill");
    await t.line(lead, wren);
    t.script(lead, [
      ...handOff(quill.slug, "to an agent with no line").slice(0, 1),
      ...handOff(quill.id, "to its id").slice(0, 1),
      ...handOff("Nobody At All", "to no agent at all"),
    ]);
    const sent = await t.ask(lead);
    const events = await settled(sent.runId);

    const message = `You can't ask ${quill.name}: no line from you to ${quill.name}. You can ask: ${wren.name}.`;
    expect(t.result("to an agent with no line")).toMatchObject({
      ok: false,
      payload: { status: "refused", reason: "no_line", message },
    });
    expect(refusalOf(t.result("to its id")).message).toBe(message);
    expect(refusalOf(t.result("to no agent at all"))).toEqual({
      status: "refused",
      reason: "no_line",
      message: `You can't ask Nobody At All: no line from you to Nobody At All. You can ask: ${wren.name}.`,
    });
    // The owner reads the same sentence on the tool's row.
    const rows = ofType(events, "tool.finished").filter((e) => e.name === "delegate");
    expect(rows.map((r) => [r.ok, r.error])).toContainEqual([false, message]);
  });

  it("ambiguous: two agents of one name are not guessed at", async () => {
    const lead = await t.member("Lead");
    const one = await t.agent({ name: "Twin" });
    const two = await t.agent({ name: "Twin" });
    await t.line(lead, one, two);
    t.script(lead, [
      ...handOff("twin", "to a name two agents have").slice(0, 1),
      ...handOff(two.slug, "to one of them by slug"),
    ]);
    const sent = await t.ask(lead);
    await settled(sent.runId, 1);
    const refusal = refusalOf(t.result("to a name two agents have"));
    expect(refusal.reason).toBe("ambiguous");
    expect(refusal.message).toContain(one.slug);
    expect(refusal.message).toContain(two.slug);
    expect(t.result("to one of them by slug")).toMatchObject({ ok: true });
    const [child] = await listChildRuns(t.space, sent.runId);
    expect(child!.agentId).toBe(two.id);
  });

  it("loop: an agent already in the chain is not asked again, whatever the lines say", async () => {
    const lead = await t.member("Lead");
    const mid = await t.member("Mid");
    const leaf = await t.member("Leaf");
    const spare = await t.member("Spare");
    await t.line(lead, mid);
    await t.line(mid, leaf, lead);
    await t.line(leaf, lead, mid, spare);
    t.script(lead, handOff(mid, "down one"));
    t.script(mid, [
      ...handOff(lead, "back to the start").slice(0, 1),
      ...handOff(leaf, "down two"),
    ]);
    t.script(leaf, [
      ...handOff(lead, "round to the top").slice(0, 1),
      ...handOff(mid, "round to the middle"),
    ]);
    const sent = await t.ask(lead);
    await settled(sent.runId, 1);

    expect(refusalOf(t.result("back to the start"))).toEqual({
      status: "refused",
      reason: "loop",
      message: `You can't ask ${lead.name}: ${lead.name} is already part of this chain of handoffs, and work may not go round in a circle. Do it yourself, or ask: ${leaf.name}.`,
    });
    expect(refusalOf(t.result("round to the top")).reason).toBe("loop");
    const middle = refusalOf(t.result("round to the middle"));
    expect(middle.reason).toBe("loop");
    expect(middle.message).toContain(`or ask: ${spare.name}.`);
  });

  it("depth: a task is handed on three times and no further", async () => {
    const chain = [];
    for (const name of ["A", "B", "C", "D", "E"]) chain.push(await t.member(name));
    const [a, b, c, d, e] = chain as [
      (typeof chain)[0],
      (typeof chain)[0],
      (typeof chain)[0],
      (typeof chain)[0],
      (typeof chain)[0],
    ];
    for (let i = 0; i < 4; i++) await t.line(chain[i]!, chain[i + 1]!);
    t.script(a, handOff(b, "level one"));
    t.script(b, handOff(c, "level two"));
    t.script(c, handOff(d, "level three"));
    t.script(d, handOff(e, "level four"));
    const sent = await t.ask(a);
    await settled(sent.runId, 1);

    for (const task of ["level one", "level two", "level three"])
      expect(t.result(task)).toMatchObject({ ok: true, payload: { status: "done" } });
    expect(refusalOf(t.result("level four"))).toEqual({
      status: "refused",
      reason: "depth",
      message:
        "You can't hand this on: it has already been handed on 3 times, which is the limit. Do it yourself and report back.",
    });
    // Depths 0 to 3 ran; E was never started.
    const depths = [];
    let runId = sent.runId;
    for (;;) {
      const [child] = await listChildRuns(t.space, runId);
      if (!child) break;
      depths.push(child.depth);
      runId = child.id;
    }
    expect(depths).toEqual([1, 2, 3]);
    expect(t.fake.runs.some((r) => r.instructions.includes(`You are ${e.name},`))).toBe(false);
  });

  it("busy: one helper at a time, and an identical call joins the helper already at work", async () => {
    const lead = await t.member("Lead");
    const wren = await t.member("Wren");
    const quill = await t.member("Quill");
    await t.line(lead, wren, quill);
    t.script(lead, [
      // Held past the hold limit (150 ms): the model gets a handle and, here, ignores it.
      ...handOff(wren, "a long job", { follow: false }).slice(0, 1),
      ...handOff(quill, "another job meanwhile").slice(0, 1),
      // The same request again, as a model that retries would send it.
      { callTool: { name: "delegate", input: { agent: wren.slug, task: " a long  job " } } },
      ...fakeScripts.reply("all done"),
    ]);
    t.script(wren, fakeScripts.slow(700, 50, "the long job is done"));
    const sent = await t.ask(lead);
    const events = await settled(sent.runId, 1);

    const results = t.fake.toolResults.filter(
      (r) => r.name === "delegate" && /a long\s+job/.test((r.input as { task: string }).task),
    );
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ ok: true, payload: { status: "pending" }, waits: 0 });
    expect(refusalOf(t.result("another job meanwhile"))).toEqual({
      status: "refused",
      reason: "busy",
      message: `${wren.name} is still working on what you handed over, and you can have one helper at a time. Call wait with the handle you were given, then ask again.`,
    });
    // The retry did not start a second helper: it waited on the first and got its report.
    expect(results[1]!.waits).toBeGreaterThan(0);
    expect(results[1]).toMatchObject({
      ok: true,
      payload: { status: "done", agent: wren.name, state: "succeeded" },
    });
    expect(
      t.fake.runs.filter((r) => r.instructions.includes(`You are ${wren.name},`)),
    ).toHaveLength(1);
    expect(ofType(events, "delegation.finished")).toHaveLength(1);
  });

  it("budget: the caller's run must have room, and so must the helper's week", async () => {
    const poor = await t.member("Poor", { runCapMicrousd: 50_000 });
    const lead = await t.member("Lead");
    const wren = await t.member("Wren");
    const spent = await t.member("Spent", { weekCapMicrousd: 0 });
    await t.line(poor, wren);
    await t.line(lead, spent, wren);

    t.script(poor, handOff(wren, "with five cents left"));
    const first = await t.ask(poor);
    await settled(first.runId);
    // What is left is the cap less the run's estimate so far, which grows with its instructions.
    expect(refusalOf(t.result("with five cents left"))).toEqual({
      status: "refused",
      reason: "budget",
      message: expect.stringMatching(
        /^You have \$0\.0[1-5] left of this run's budget, and handing work to a helper needs at least \$0\.10\. Finish what you can yourself and tell the owner the budget is nearly used up\.$/,
      ),
    });

    t.script(lead, [
      ...handOff(spent, "to a helper with no week left").slice(0, 1),
      ...handOff(wren, "to a helper with room"),
    ]);
    const second = await t.ask(lead);
    await settled(second.runId, 1);
    const refusal = refusalOf(t.result("to a helper with no week left"));
    expect(refusal.reason).toBe("budget");
    expect(refusal.message).toMatch(
      new RegExp(
        `^You can't ask ${spent.name} now: ${spent.name}'s weekly budget \\(\\$0\\.00\\) is used up\\. It resets `,
      ),
    );
    expect(t.result("to a helper with room")).toMatchObject({ ok: true });
  });

  it("cross-workspace: a helper set up for another workspace is not brought into this one", async () => {
    const here = await t.workspace("here");
    const there = await t.workspace("there");
    const lead = await t.member("Lead", { defaultWorkspaceId: here.id });
    const drifter = await t.member("Drifter");
    const local = await t.member("Local", { defaultWorkspaceId: here.id });
    const away = await t.member("Away", { defaultWorkspaceId: there.id });
    await t.line(lead, local, away);
    await t.line(drifter, away);

    t.script(lead, [
      ...handOff(away, "across workspaces").slice(0, 1),
      ...handOff(local, "within the workspace"),
    ]);
    const sent = await t.ask(lead);
    await settled(sent.runId, 1);
    expect(refusalOf(t.result("across workspaces"))).toEqual({
      status: "refused",
      reason: "cross_workspace",
      message: `You can't ask ${away.name} from here: ${away.name} works in the workspace "there" and you are working in the workspace "here". Handing work across workspaces is not available. Do it yourself, or tell the owner this needs ${away.name}.`,
    });
    expect(t.result("within the workspace")).toMatchObject({ ok: true });

    // From a scratch folder too.
    t.script(drifter, handOff(away, "out of a scratch folder"));
    const scratch = await t.ask(drifter);
    await settled(scratch.runId);
    const refusal = refusalOf(t.result("out of a scratch folder"));
    expect(refusal.reason).toBe("cross_workspace");
    expect(refusal.message).toContain("you are working in a scratch folder");
  });
});
