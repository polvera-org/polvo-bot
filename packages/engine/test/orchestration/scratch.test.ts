// Children with no folder (`scratch`): no copy, no branch, no merge. They run in a scratch folder
// of their own, end `done` when they answer (which frees their place under the limit), and their
// report is the result. A lead with no folder spawns only these; a lead with one asks with
// `folder: "none"`.
import { existsSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeScripts } from "@polvo/kernel/testing";
import type { FakeStep } from "@polvo/kernel/testing";
import {
  countLiveChildren,
  createThread,
  ensureCurrentSegment,
  getChild,
  getThread,
  updateSpaceSettings,
} from "@polvo/db";
import type { Agent, Message } from "@polvo/db";

import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { until } from "../support/engine.js";
import {
  childRow,
  gated,
  hangScript,
  lastResult,
  leadRun,
  outputOf,
  refusalOf,
  reply,
  spawnStep,
  startCrew,
  toolStep,
} from "./support.js";
import type { Crew } from "./support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface Spawned {
  child: string;
  kind: "stacked" | "independent" | "scratch";
  branch: string | null;
}

const reportsIn = (messages: Message[]) =>
  messages.filter(
    (m) => m.authorKind === "system" && (m.card as { kind?: string } | null)?.kind === "child_note",
  );

describe.skipIf(!reachable)("scratch children", () => {
  let db: TestDb;
  let t: Crew;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space() });
    // Two places per lead, so a third child fits only when the first two freed theirs.
    await updateSpaceSettings(t.space, { maxChildren: 2 });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const segmentOf = (threadId: string) => ensureCurrentSegment(t.space, threadId);
  const settledAs = (id: string, state: string) =>
    until(async () => (await childRow(t, id))?.state === state, `the child to be ${state}`);

  /** A lead with no folder and two teammates, who also have none. */
  async function scratchTeam(): Promise<{ lead: Agent; a: Agent; b: Agent }> {
    const lead = await t.lead("Desk lead", { defaultWorkspaceId: null });
    const a = await t.member("Reader", { defaultWorkspaceId: null });
    const b = await t.member("Writer", { defaultWorkspaceId: null });
    await t.line(lead, a, b);
    return { lead, a, b };
  }

  it("a lead with no folder spawns two scratch children that run at once, report, end done and free their places", async () => {
    const { lead, a, b } = await scratchTeam();
    // Each child waits until both are playing: the test hangs unless they run at the same time.
    let playing = 0;
    const both = () => playing >= 2;
    t.script(
      a,
      gated(() => void (playing += 1), both, reply("pricing: 3 tiers")),
    );
    t.script(
      b,
      gated(() => void (playing += 1), both, reply("draft: done")),
    );
    t.script(lead, [
      spawnStep({ agent: a.name, task: "Research pricing", title: "pricing" }),
      spawnStep({ agent: b.name, task: "Write the intro", title: "intro" }),
      ...reply(),
    ]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);

    const spawned = t
      .results("spawn", (i) => i.title === "pricing" || i.title === "intro")
      .map((r) => outputOf<Spawned>(r));
    expect(spawned).toHaveLength(2);
    for (const s of spawned) expect(s).toMatchObject({ kind: "scratch", branch: null });

    const kids = await t.children(sent.threadId);
    expect(kids.map((c) => c.kind)).toEqual(["scratch", "scratch"]);
    for (const c of kids) await settledAs(c.id, "done");
    await t.settle();
    expect(playing).toBe(2);

    // Each worked in a scratch folder of its own: no folder, no branch, no copy.
    for (const c of kids) {
      const s = await segmentOf(c.childThreadId);
      expect(s.workspaceId).toBeNull();
      expect(s.branch).toBeNull();
      expect(s.checkoutPath).toBeTruthy();
    }

    // Both reports reached the lead, and neither child counts toward the limit any more.
    const delivered = reportsIn(await t.messages(sent.threadId));
    const text = delivered.map((m) => m.text).join("\n");
    expect(text).toContain("pricing: 3 tiers");
    expect(text).toContain("draft: done");
    expect(await countLiveChildren(t.space, sent.threadId)).toBe(0);
    for (const c of kids) expect((await childRow(t, c.id))!.deliveredAt).not.toBeNull();

    // A third fits under the limit of 2.
    t.script(a, reply("more"));
    await leadRun(t, lead, [spawnStep({ agent: a.name, task: "One more", title: "third" })]);
    const third = t.results("spawn", (i) => i.title === "third")[0];
    expect(third?.ok).toBe(true);
  });

  it('a lead with a folder gets a scratch child with folder: "none", and stacked by default', async () => {
    const lead = await t.lead("Repo lead");
    // A teammate whose own default folder is the crew's workspace: the child still gets none.
    const kid = await t.member("Repo kid");
    await t.line(lead, kid);
    t.script(kid, reply("notes"));
    t.script(kid, reply("code"));
    t.script(lead, [
      // First: the limit of 2 would refuse it after the other two.
      spawnStep({ agent: kid.name, task: "No base", title: "based", folder: "None", base: "lead" }),
      spawnStep({ agent: kid.name, task: "Take notes", title: "notes", folder: "none" }),
      spawnStep({ agent: kid.name, task: "Write code", title: "code" }),
      ...reply(),
    ]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    await t.settle();

    const notes = outputOf<Spawned>(t.results("spawn", (i) => i.title === "notes")[0]);
    const code = outputOf<Spawned>(t.results("spawn", (i) => i.title === "code")[0]);
    expect(notes).toMatchObject({ kind: "scratch", branch: null });
    expect(code.kind).toBe("stacked");
    expect(code.branch).toMatch(/^agent\//);
    expect(refusalOf(t.results("spawn", (i) => i.title === "based")[0]).reason).toBe(
      "needs_repository",
    );

    const row = (await t.children(sent.threadId)).find((c) => c.title === "notes")!;
    const s = await segmentOf(row.childThreadId);
    expect(s.workspaceId).toBeNull();
    expect(s.branch).toBeNull();
    const leadSession = await segmentOf(sent.threadId);
    expect(s.checkoutPath).not.toBe(leadSession.checkoutPath);
    // Its task says it has no repository and that its report is the result.
    const task = (await t.messages(row.childThreadId))[0]!.text;
    expect(task).toContain("You have no repository");
    expect(task).toContain("your report is the result");
    await settledAs(row.id, "done");
  });

  it("refuses merge_child, sync_child and run_checks for a scratch child, and so does the owner's merge", async () => {
    const { lead, a } = await scratchTeam();
    t.script(a, reply("answer"));
    t.script(lead, [spawnStep({ agent: a.name, task: "Look it up", title: "lookup" }), ...reply()]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const child = await t.childOf(sent.threadId, "lookup");
    await settledAs(child.id, "done");
    await t.settle();

    await leadRun(t, lead, [
      toolStep("merge_child", { child: child.id }),
      toolStep("sync_child", { child: child.id }),
      toolStep("run_checks", { child: child.id }),
    ]);
    const sentence = `${a.name}'s work has no folder: its report is the result.`;
    for (const tool of ["merge_child", "sync_child", "run_checks"]) {
      const r = refusalOf(lastResult(t, tool, child.id));
      expect(r, tool).toMatchObject({ reason: "no_folder", message: sentence });
    }
    await expect(
      t.orch.merge(t.space, child.id, { by: { userId: t.ownerId } }),
    ).rejects.toMatchObject({ code: "conflict", detail: { reason: "no_folder" } });
    expect((await childRow(t, child.id))!.state).toBe("done");
  });

  it("message_child sends a done child back to work, and it ends done again", async () => {
    const { lead, a } = await scratchTeam();
    t.script(a, reply("first answer"));
    t.script(lead, [spawnStep({ agent: a.name, task: "Answer", title: "again" }), ...reply()]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const child = await t.childOf(sent.threadId, "again");
    await settledAs(child.id, "done");
    await t.settle();
    const firstRun = (await childRow(t, child.id))!.lastRunId;

    t.script(a, reply("second answer"));
    await leadRun(t, lead, [toolStep("message_child", { child: child.id, text: "Go deeper" })]);
    const r = lastResult(t, "message_child", child.id)!;
    expect(r.ok).toBe(true);
    expect(outputOf<{ state: string }>(r).state).toBe("queued");
    await settledAs(child.id, "done");
    await t.settle();
    const row = (await childRow(t, child.id))!;
    expect(row.lastRunId).not.toBe(firstRun);
    const text = reportsIn(await t.messages(sent.threadId))
      .map((m) => m.text)
      .join("\n");
    expect(text).toContain("second answer");
  });

  it("dropping a done scratch child removes its scratch folder (m4)", async () => {
    const { lead, a } = await scratchTeam();
    t.script(a, [{ writeFile: { path: "notes.md", content: "draft\n" } }, ...reply("notes written")]);
    t.script(lead, [spawnStep({ agent: a.name, task: "Write notes", title: "notes" }), ...reply()]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const child = await t.childOf(sent.threadId, "notes");
    await settledAs(child.id, "done");
    await t.settle();
    const before = await segmentOf(child.childThreadId);
    expect(before.checkoutPath).toBeTruthy();
    expect(existsSync(before.checkoutPath!)).toBe(true);

    await leadRun(t, lead, [toolStep("stop_child", { child: child.id, discard: true })]);
    expect(lastResult(t, "stop_child", child.id)!.ok).toBe(true);
    const row = (await childRow(t, child.id))!;
    expect(row.closedAt).not.toBeNull();
    expect(existsSync(before.checkoutPath!)).toBe(false);
    expect((await segmentOf(child.childThreadId)).checkoutPath).toBeNull();
  });

  it("message_child refuses to wake a done child when the lead is at its limit (M3)", async () => {
    const lead = await t.lead("Full lead", { defaultWorkspaceId: null });
    const a = await t.member("Done one", { defaultWorkspaceId: null });
    const b = await t.member("Busy one", { defaultWorkspaceId: null });
    const c = await t.member("Busy two", { defaultWorkspaceId: null });
    await t.line(lead, a, b, c);
    t.script(a, reply("answer"));
    t.script(lead, [spawnStep({ agent: a.name, task: "Answer", title: "finished" }), ...reply()]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const finished = await t.childOf(sent.threadId, "finished");
    await settledAs(finished.id, "done");
    await t.settle();

    // While children hang, `settle` would wait for them: the lead's runs are awaited one by one.
    const leadOnly = async (steps: FakeStep[]) => {
      t.script(lead, [...steps, ...reply()]);
      const run = await t.ask(lead);
      await t.engine.runs.wait(t.space, run.runId, { timeoutMs: 15_000 });
    };
    // Two working children fill the two places.
    const hangB = hangScript();
    const hangC = hangScript();
    t.script(b, hangB.script);
    t.script(c, hangC.script);
    await leadOnly([
      spawnStep({ agent: b.name, task: "Forever", title: "busy b" }),
      spawnStep({ agent: c.name, task: "Forever", title: "busy c" }),
    ]);
    await Promise.all([hangB.playing, hangC.playing]);
    expect(await countLiveChildren(t.space, sent.threadId)).toBe(2);

    await leadOnly([toolStep("message_child", { child: finished.id, text: "Once more" })]);
    const r = refusalOf(lastResult(t, "message_child", finished.id));
    expect(r.reason).toBe("limit");
    expect((await childRow(t, finished.id))!.state).toBe("done");

    const busy = await Promise.all(["busy b", "busy c"].map((x) => t.childOf(sent.threadId, x)));
    await leadOnly(busy.map((k) => toolStep("stop_child", { child: k.id })));
    await t.settle();
  });

  it("stop_child stops a running scratch child", async () => {
    const { lead, a } = await scratchTeam();
    const hang = hangScript();
    t.script(a, hang.script);
    t.script(lead, [spawnStep({ agent: a.name, task: "Forever", title: "forever" }), ...reply()]);
    const sent = await t.ask(lead);
    await t.engine.runs.wait(t.space, sent.runId, { timeoutMs: 15_000 });
    const child = await t.childOf(sent.threadId, "forever");
    await hang.playing;
    await settledAs(child.id, "running");
    await leadRun(t, lead, [toolStep("stop_child", { child: child.id })]);
    const r = lastResult(t, "stop_child", child.id)!;
    expect(r.ok).toBe(true);
    expect((await childRow(t, child.id))!.state).toBe("stopped");
  });

  // #650: a scratch child has no branch, so the lead is not told its work is on one.
  it("the owner's stop with discard tells the lead it was dropped, naming no branch", async () => {
    const { lead, a } = await scratchTeam();
    const hang = hangScript();
    t.script(a, hang.script);
    t.script(lead, [spawnStep({ agent: a.name, task: "Forever", title: "dropped" }), ...reply()]);
    const sent = await t.ask(lead);
    await t.engine.runs.wait(t.space, sent.runId, { timeoutMs: 15_000 });
    const child = await t.childOf(sent.threadId, "dropped");
    await hang.playing;
    await settledAs(child.id, "running");
    t.script(lead, reply());
    await t.orch.stop(t.space, child.id, { discard: true, by: { userId: t.ownerId } });
    let note = "";
    await until(async () => {
      note = (await t.messages(sent.threadId)).map((m) => m.text).find((x) => x?.includes("The owner stopped dropped")) ?? "";
      return note !== "";
    }, "the lead's note");
    expect(note).toContain("The owner stopped dropped and dropped it.");
    expect(note).not.toMatch(/branch/i);
  });
});

describe.skipIf(!reachable)("scratch children after a restart", () => {
  let db: TestDb;
  let before: Crew;
  let t: Crew;
  let leadThreadId: string;
  let busyChildId: string;
  let orphanThreadId: string;

  beforeAll(async () => {
    db = await openTestDb();
    const space = await db.space();
    before = await startCrew({ space });
    const lead = await before.lead("Restart lead", { defaultWorkspaceId: null });
    const kid = await before.member("Restart kid", { defaultWorkspaceId: null });
    await before.line(lead, kid);
    before.script(lead, [
      spawnStep({ agent: kid.name, task: "work forever", title: "forever" }),
      ...reply(),
    ]);
    before.script(kid, fakeScripts.hang());
    const sent = await before.ask(lead);
    leadThreadId = sent.threadId;
    await before.engine.runs.wait(space, sent.runId, { timeoutMs: 15_000 });
    const child = await before.childOf(leadThreadId, "forever");
    busyChildId = child.id;
    await until(
      async () => (await getChild(before.space, child.id))?.state === "running",
      "the child to run",
    );
    // A crash inside spawn: a scratch child chat with no row.
    orphanThreadId = (
      await createThread(before.space, {
        agentId: kid.id,
        origin: "child",
        parentThreadId: leadThreadId,
      })
    ).id;
    before.orch.dispose();
    before.crash();
    t = await startCrew({ space, dataDir: before.dataDir, ws: before.ws });
  });
  afterAll(async () => {
    await t?.dispose();
    await before?.dispose();
    await db?.cleanup();
  });

  it("fails a working scratch child with a report that names no copy, and archives an orphan", async () => {
    await t.settle();
    const child = (await getChild(t.space, busyChildId))!;
    expect(child.state).toBe("failed");
    expect(child.deliveredAt).not.toBeNull();
    const delivered = reportsIn(await t.messages(leadThreadId));
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.text).toContain(
      "A restart stopped this child before it finished. What it said so far is in its chat.",
    );
    expect(delivered[0]!.text).not.toContain("in its copy");
    expect((await getThread(t.space, orphanThreadId))!.archivedAt).not.toBeNull();
  });
});
