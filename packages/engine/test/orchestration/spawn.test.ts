// `spawn` (design 11.2, 11.4): who gets the tool, the limit, the two kinds of child and the
// refusals that keep a child from starting on the wrong commit or without budget.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getSession, getThread, listSessionRuns } from "@polvo/db";
import { checkoutRefOf } from "../../src/sessions/workdir.js";

import { EngineError } from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { gitIn, ofType, outputOf, refusalOf, reply, spawnStep, startCrew } from "./support.js";
import type { Crew } from "./support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface Spawned {
  child: string;
  chat: string;
  agent: string;
  title: string;
  kind: "stacked" | "independent" | "scratch";
  branch: string | null;
  state: string;
}

describe.skipIf(!reachable)("spawn", () => {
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

  const mirror = async () => {
    const rt = await t.engine.internals.spaces.resolve(t.space);
    return t.engine.internals.spaces.paths(rt).mirror(t.ws.id);
  };
  const sessionOf = (threadId: string) =>
    (async () => {
      const thread = await getThread(t.space, threadId);
      return getSession(t.space, thread!.currentSessionId!);
    })();

  it("is offered only to an agent that may lead, in a chat that is not a child chat", async () => {
    const plain = await t.member("Plain");
    const kid = await t.member("Kid");
    await t.line(plain, kid);
    t.script(plain, [
      spawnStep({ agent: kid.name, task: "not allowed", title: "no-lead" }),
      ...reply(),
    ]);
    const sent = await t.ask(plain);
    await t.done(sent.runId);
    const r = t.results("spawn", (i) => i.title === "no-lead")[0]!;
    expect(r.ok).toBe(false);
    expect(await t.children(sent.threadId)).toHaveLength(0);
  });

  it("a child cannot spawn, even when its agent may lead", async () => {
    const lead = await t.lead();
    const kid = await t.lead("Kid lead");
    await t.line(lead, kid);
    await t.line(kid, lead);
    t.script(lead, [
      spawnStep({ agent: kid.name, task: "try to go deeper", title: "deep" }),
      ...reply(),
    ]);
    t.script(kid, [
      spawnStep({ agent: lead.name, task: "grandchild", title: "grand" }),
      ...reply("tried"),
    ]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const child = await t.childOf(sent.threadId, "deep");
    await t.settle();
    const r = t.results("spawn", (i) => i.title === "grand")[0]!;
    expect(r.ok).toBe(false);
    expect(await t.children(child.childThreadId)).toHaveLength(0);
  });

  it("cuts a stacked child at the lead's tip, after committing the lead's unsaved work", async () => {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    t.script(lead, [
      { writeFile: { path: "notes.txt", content: "the lead's unsaved work\n" } },
      spawnStep({ agent: kid.name, task: "Read the notes\nand more", context: "see notes.txt" }),
      ...reply(),
    ]);
    t.script(kid, reply("I read the notes."));
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const out = outputOf<Spawned>(
      t.results("spawn", (i) => i.task === "Read the notes\nand more")[0],
    );
    expect(out).toMatchObject({
      agent: kid.name,
      title: "Read the notes",
      kind: "stacked",
      state: "queued",
    });

    const child = await t.childOf(sent.threadId, "Read the notes");
    expect(child.kind).toBe("stacked");
    const childSession = await sessionOf(child.childThreadId);
    const leadSession = await sessionOf(sent.threadId);
    expect(out.branch).toBe(childSession!.branch);
    // The child's copy has the lead's edit, committed on the lead's branch first.
    expect(readFileSync(path.join(childSession!.checkoutPath!, "notes.txt"), "utf8")).toBe(
      "the lead's unsaved work\n",
    );
    const m = await mirror();
    const leadTip = gitIn(m, "rev-parse", `refs/heads/${leadSession!.branch}`);
    expect(child.baseSha).toBe(leadTip);
    expect(gitIn(m, "log", "-1", "--format=%s", leadTip)).toBe("Before spawning: Read the notes");
    expect(childSession!.baseSha).toBe(leadTip);
    // The task the child got names its branch; the lead's transcript shows the child.
    const firstRun = (await listSessionRuns(t.space, childSession!.id))[0]!;
    const task = t.fake.runs.find((r) => r.runId === firstRun.id)!;
    expect(task.prompt).toContain(`on the branch ${childSession!.branch}`);
    expect(task.prompt).toContain("Read the notes\nand more");
    expect(task.prompt).toContain("see notes.txt");
    // Its lead merges it (#308): it does not push, said by its task and its run's guide.
    expect(task.prompt).toContain("Do not push and do not open a pull request");
    expect(task.instructions).toContain("Do not push and do not open a pull request");
    const started = ofType(await t.events(sent.runId), "child.started");
    expect(started).toEqual([
      expect.objectContaining({ childId: child.id, kind: "stacked", title: "Read the notes" }),
    ]);
    await t.settle();
  });

  it("starts an independent child from the base branch, without the lead's edits", async () => {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    t.script(lead, [
      { writeFile: { path: "draft.txt", content: "not committed\n" } },
      spawnStep({ agent: kid.name, task: "fresh start", base: "branch" }),
      ...reply(),
    ]);
    t.script(kid, reply("Started fresh."));
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const child = await t.childOf(sent.threadId, "fresh start");
    expect(child.kind).toBe("independent");
    const childSession = await sessionOf(child.childThreadId);
    expect(existsSync(path.join(childSession!.checkoutPath!, "draft.txt"))).toBe(false);
    expect(child.baseSha).toBe(gitIn(await mirror(), "rev-parse", "refs/heads/main"));
    // Nothing of the lead's was committed for it.
    const leadSession = await sessionOf(sent.threadId);
    const rt = await t.engine.internals.spaces.resolve(t.space);
    const leadRef = checkoutRefOf(t.engine.internals.spaces, rt, leadSession!)!;
    expect(await t.engine.internals.deps.workspaces.isClean(leadRef)).toBe(false);
    // Whether it pushes is its own run's to say (#308), not the task's: the task ends with a report
    // and leaves it to the instructions. Not a computer run: its pull request goes through the
    // lead's proposal, so its run's guide says not to push (the computer run's line is pinned in
    // guide.test.ts).
    const firstRun = (await listSessionRuns(t.space, childSession!.id))[0]!;
    const task = t.fake.runs.find((r) => r.runId === firstRun.id)!;
    expect(task.prompt).not.toMatch(/do not push|gh pr create/i);
    expect(task.prompt).toContain("is in your instructions");
    expect(task.instructions).toContain("Do not push and do not open a pull request");
    expect(task.instructions).not.toContain("gh pr create");
    await t.settle();
  });

  it("redacts the task whole before it cuts it to the child's title and the started event", async () => {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    // An obviously fake key across the title's 60-character cut, another across the event's 2000.
    const sk = "sk-fake-not-a-real-key-0000";
    const task = `${"a".repeat(50)} ${sk}\n${"b".repeat(1911)} ${sk} and the rest`;
    t.script(lead, [spawnStep({ agent: kid.name, task, base: "branch" }), ...reply()]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    const [started] = ofType(await t.events(sent.runId), "child.started");
    expect(started!.title).not.toContain("sk-fake");
    expect(started!.task).not.toContain("sk-fake");
    await t.settle();
  });

  it("refuses a stacked child when the lead's work cannot be committed (commit_failed)", async () => {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    const actions = t.engine.internals.actions;
    const real = actions.commitRef;
    actions.commitRef = () => Promise.reject(new EngineError("conflict", "the disk is full"));
    try {
      t.script(lead, [
        { writeFile: { path: "x.txt", content: "x\n" } },
        spawnStep({ agent: kid.name, task: "on a stale commit?" }),
        ...reply(),
      ]);
      const sent = await t.ask(lead);
      await t.done(sent.runId);
      const r = refusalOf(t.results("spawn", (i) => i.task === "on a stale commit?")[0]);
      expect(r.reason).toBe("commit_failed");
      expect(r.message).toContain("the disk is full");
      expect(await t.children(sent.threadId)).toHaveLength(0);
    } finally {
      actions.commitRef = real;
    }
  });

  it("refuses when the child's agent has no budget (budget)", async () => {
    const lead = await t.lead();
    const kid = await t.member("Broke");
    await t.line(lead, kid);
    const budget = t.engine.internals.deps.budget;
    const real = budget.planRun.bind(budget);
    budget.planRun = (s, q) =>
      q.agentId === kid.id
        ? Promise.resolve({
            ok: false as const,
            cap: "agent_week" as const,
            resetsAt: new Date(Date.now() + 86_400_000).toISOString(),
            capMicrousd: 1_000_000,
            spentMicrousd: 1_000_000,
          })
        : real(s, q);
    try {
      t.script(lead, [spawnStep({ agent: kid.name, task: "costly" }), ...reply()]);
      const sent = await t.ask(lead);
      await t.done(sent.runId);
      const r = refusalOf(t.results("spawn", (i) => i.task === "costly")[0]);
      expect(r.reason).toBe("budget");
      expect(r.message).toContain("weekly budget");
      expect(await t.children(sent.threadId)).toHaveLength(0);
    } finally {
      budget.planRun = real;
    }
  });

  it("refuses agents off the team and unknown agents", async () => {
    const lead = await t.lead();
    const stranger = await t.member("Stranger");
    t.script(lead, [
      spawnStep({ agent: stranger.name, task: "stranger" }),
      spawnStep({ agent: "Nobody At All", task: "nobody" }),
      spawnStep({ agent: lead.name, task: "elsewhere", folder: "no-such-folder" }),
      ...reply(),
    ]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    expect(refusalOf(t.results("spawn", (i) => i.task === "stranger")[0]).reason).toBe(
      "not_on_team",
    );
    expect(refusalOf(t.results("spawn", (i) => i.task === "nobody")[0]).reason).toBe(
      "unknown_agent",
    );
    expect(refusalOf(t.results("spawn", (i) => i.task === "elsewhere")[0]).reason).toBe(
      "unknown_folder",
    );
  });

  it("allows as many live children as the space allows, and refuses the next (limit)", async () => {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    const steps = Array.from({ length: 6 }, (_, i) =>
      spawnStep({ agent: kid.name, task: `job ${i}`, title: `limit job ${i}` }),
    );
    t.script(lead, [...steps, ...reply()]);
    // Each kid writes a file: a child with work to merge holds its place (one that changed nothing
    // would be `done` and free it).
    for (let i = 0; i < 5; i++)
      t.script(kid, [{ writeFile: { path: `job-${i}.txt`, content: "x\n" } }, ...reply()]);
    const sent = await t.ask(lead);
    await t.done(sent.runId, 60_000);
    const results = t.results("spawn", (i) => String(i.title).startsWith("limit job"));
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    const refused = results.filter((r) => !r.ok);
    expect(refused.map((r) => refusalOf(r).reason)).toEqual(["limit"]);
    expect(refusalOf(refused[0]).message).toContain("You have 5 open children");
    expect(await t.children(sent.threadId)).toHaveLength(5);
    await t.settle();
  });
});
