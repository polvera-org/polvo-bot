// Orchestration end to end (design 11, 12, 2.4), through the composed process over real HTTP with
// the fake harness. One story, in order:
//
//   1. The owner writes to a lead (`can_lead`). Its run spawns three stacked children with
//      disjoint files (alpha, beta, gamma), then edits the line beta edits, and ends. The children
//      run in slots of their own and report; the three reports reach the lead in one message.
//   2. The lead merges alpha (local), hits conflicts with beta (its own edit) and syncs the lead's
//      work into beta, sends gamma (over the space's lowered line limit) to the review queue,
//      spawns an independent child (delta) and tells beta to fix its markers.
//   3. The API restarts while beta works and delta's report waits in its batch window. After the
//      restart: beta is failed with the restart report, delta's report is delivered with it, and
//      gamma's review item is still open.
//   4. The lead tells beta to continue; beta fixes the markers and the lead merges it. The lead
//      asks for delta's pull request; the owner approves gamma in the review queue (merged), the
//      pull request's approval (`workspaces.push` and `openPr` stubbed: pr_open), and ticks the
//      pull request item off.
//   5. The lead's branch holds every stacked child's file, the resolved line and no markers; no
//      child copy is left; merged children's branches are gone; delta's branch is kept.
//
// The scripts are found by agent name ("You are <name>, working for" in every run's instructions),
// so which run plays what does not depend on the order runs start in. No step races the clock:
// the report batch window is a manual timer (`manualTimer`, through compose's `orchestration`
// option) that the test fires once the children it expects have reported, and children that must
// report after a lead run wait on a gate opened when that run went idle. The restart is `stop()`
// then `startStack()` over the same database and data directory (compose's `stop()` disposes
// orchestration before the engine ends the runs, so a working child stays busy in the database,
// as after a crash, and a report still in its batch window stays undelivered).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  ensureCurrentSegment,
  getChild,
  getPool,
  listSessionMessages,
  withSpaceDb,
} from "@polvo/db";
import type { Child, Message, TenantDb } from "@polvo/db";
import { OrchestrationService } from "@polvo/engine";
import type { MergeChildOutput } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";
import { fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeScript, FakeStep, FakeToolResult } from "@polvo/kernel/testing";
import {
  childListSchema,
  proposalDecisionResult,
  proposalSchema,
  reviewDecisionResult,
  reviewListSchema,
} from "@polvo/shared";
import type { ChildDto, ChildNoteCard } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  Client,
  SKIP_MESSAGE,
  dbReachable,
  gitRepo,
  manualTimer,
  removeDir,
  setupOwner,
  signIn,
  startStack,
  tempDir,
  threadOf,
  throwawayDb,
  until,
} from "./support/stack.js";
import type { Stack } from "./support/stack.js";

// stack.ts makes its fake harness inside `startStack`, and start-up (which wakes the lead after
// the restart) runs before `startStack` returns: the playbook is attached the moment a fake is made.
const made = vi.hoisted(() => ({ fake: null as ((fake: unknown) => void) | null }));
vi.mock("@polvo/kernel/testing", async (importOriginal) => {
  const m = await importOriginal<typeof import("@polvo/kernel/testing")>();
  return {
    ...m,
    createFakeHarness: (o?: Parameters<typeof m.createFakeHarness>[0]) => {
      const fake = m.createFakeHarness(o);
      made.fake?.(fake);
      return fake;
    },
  };
});

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const RESTART_REPORT =
  "A restart stopped this child before it finished. What it did so far is in its copy. Use message_child to let it continue.";
const PR_URL = "https://github.com/polvo-test/repo/pull/7";
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
const call = (name: string, input: Record<string, unknown>): FakeStep => ({
  callTool: { name, input },
});
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["--git-dir", dir, ...args], { stdio: "pipe" })
    .toString()
    .trim();
const hasRef = (mirror: string, branch: string) => {
  try {
    git(mirror, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`);
    return true;
  } catch {
    return false;
  }
};

/** Scripts queued per agent name; every run goes through `play`. */
class Playbook {
  private readonly queues = new Map<string, FakeScript[]>();
  add(agent: string, script: FakeScript): void {
    this.queues.set(agent, [...(this.queues.get(agent) ?? []), script]);
  }
  pending(agent: string): number {
    return this.queues.get(agent)?.length ?? 0;
  }
  /** Routes every run of this fake harness through the playbook. */
  attach(fake: FakeHarness): void {
    const play: FakeScript = (req, mode) => {
      for (const [name, queue] of this.queues) {
        if (!req.instructions.includes(`You are ${name}, working for`)) continue;
        const next = queue.shift();
        if (next) return typeof next === "function" ? next(req, mode) : next;
      }
      return fakeScripts.reply("Noted.");
    };
    for (let i = 0; i < 200; i++) fake.script(play);
  }
}

/** A flag the test raises; `gated` holds a run until it is up. */
interface Gate {
  up: boolean;
}

/** The steps, started only once the gate is up (the fake reads a script's steps lazily). */
function gated(gate: Gate, steps: FakeStep[]): FakeScript {
  return () =>
    (function* () {
      while (!gate.up) yield { sleepMs: 10 } as FakeStep;
      yield* steps;
    })() as unknown as FakeStep[];
}

/** `fakeScripts.hang()` that says when a run picked it (stop it only after that). */
function hangScript(): { script: FakeScript; playing: Promise<void> } {
  let picked!: () => void;
  const playing = new Promise<void>((resolve) => (picked = resolve));
  return {
    script: () => {
      picked();
      return fakeScripts.hang();
    },
    playing,
  };
}

describe.skipIf(!reachable)("orchestration end to end", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;
  let c: Client;
  let spaceId: string;
  let space: SpaceRef;
  let wsId: string;
  let leadThreadId: string;
  const book = new Playbook();
  made.fake = (fake) => book.attach(fake as FakeHarness);
  const kids = { alpha: "", beta: "", gamma: "", delta: "" };
  const copies: Record<string, string> = {};
  let betaHang: ReturnType<typeof hangScript>;
  let gammaItemId: string;
  // The lead's batch window: open until the test fires it.
  const batch = manualTimer();
  const orchestration = { timer: batch.timer };
  // Up once the lead's first (second) run went idle and the lead's own idle delivery is over: a
  // child held by one reports after that, so that delivery cannot take its report.
  const leadIdle: Gate[] = [{ up: false }, { up: false }];

  const inSpace = <T>(fn: (d: TenantDb) => Promise<T>) =>
    withSpaceDb({ spaceId: space.id, schemaName: space.schemaName }, fn);
  const childRow = (id: string) => inSpace((d) => getChild(d, id)) as Promise<Child>;
  const children = async (): Promise<ChildDto[]> => {
    const r = await c.get(`/api/threads/${leadThreadId}/children`);
    expect(r.status, r.text).toBe(200);
    return childListSchema.parse(r.json).items;
  };
  const child = async (title: string) => (await children()).find((k) => k.title === title)!;
  const leadMessages = () =>
    inSpace(async (d) => listSessionMessages(d, (await ensureCurrentSegment(d, leadThreadId)).id));
  const notes = async (): Promise<{ message: Message; card: ChildNoteCard }[]> =>
    (await leadMessages())
      .filter(
        (m) =>
          m.authorKind === "system" && (m.card as { kind?: string } | null)?.kind === "child_note",
      )
      .map((m) => ({ message: m, card: m.card as ChildNoteCard }));
  const results = (name: string, title?: string): FakeToolResult[] =>
    stack.fake.toolResults.filter(
      (r) =>
        r.name === name && (title === undefined || (r.input as { child?: string }).child === title),
    );
  const result = async (name: string, title?: string, n = 1): Promise<FakeToolResult> =>
    until(() => results(name, title)[n - 1], `${name}${title ? ` ${title}` : ""} #${n}`, 20_000);
  // Drains everything; a batch window that opens meanwhile ends at once (orchestration's `idle`
  // waits for pending timers).
  const settle = async () => {
    const orch = stack.composed.kernel.services.get(OrchestrationService);
    const pump = setInterval(() => batch.fire(), 20);
    try {
      for (let i = 0; i < 3; i++) {
        await stack.composed.engine.idle();
        await orch.idle();
      }
    } finally {
      clearInterval(pump);
    }
  };
  const segmentOf = (threadId: string) => inSpace((d) => ensureCurrentSegment(d, threadId));
  const mirror = async () => {
    const { spaces } = stack.composed.engine.internals;
    return spaces.paths(await spaces.resolve(space)).mirror(wsId);
  };

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    stack = await startStack({ dbUrl: db.url, dataDir, orchestration });
    c = new Client(stack.urls.api);
  });
  afterAll(async () => {
    await stack?.stop();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  it("a lead spawns three stacked children; they run in slots and their reports reach it batched", async () => {
    const s = await setupOwner(c);
    spaceId = s.spaceId;
    const { rows } = await getPool().query<{ schema_name: string; slug: string; timezone: string }>(
      "select schema_name, slug, timezone from spaces where id = $1",
      [spaceId],
    );
    space = {
      id: spaceId,
      schemaName: rows[0]!.schema_name,
      slug: rows[0]!.slug,
      timezone: rows[0]!.timezone,
    };

    // A repository with a line both the lead and beta edit, and an origin for delta's pull request.
    const repo = gitRepo(dataDir);
    const g = (...a: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=T",
          "-c",
          "user.email=t@test.invalid",
          "-c",
          "commit.gpgsign=false",
          ...a,
        ],
        { cwd: repo, stdio: "pipe" },
      );
    writeFileSync(path.join(repo, "shared.txt"), "one\ntwo\nthree\n");
    g("add", "-A");
    g("commit", "-q", "-m", "shared");
    g("remote", "add", "origin", "https://github.com/polvo-test/repo.git");
    const ws = await c.post<{ id: string }>("/api/workspaces", {
      name: "Repo",
      source: { kind: "path", path: repo },
    });
    expect(ws.status, ws.text).toBe(201);
    wsId = ws.json.id;
    await until(
      async () =>
        (
          await c.get<{ items: { id: string; status: string }[] }>("/api/workspaces")
        ).json.items.find((w) => w.id === wsId && w.status === "ready"),
      "the folder to be ready",
    );
    const limits = await c.patch<{ mergeMaxLines: number }>("/api/space/settings", {
      mergeMaxLines: 50,
    });
    expect(limits.status, limits.text).toBe(200);
    expect(limits.json.mergeMaxLines).toBe(50);

    const agent = async (name: string, over: Record<string, unknown> = {}) => {
      const r = await c.post<{ id: string; canLead?: boolean }>("/api/agents", {
        name,
        harness: "claude",
        defaultWorkspaceId: wsId,
        ...over,
      });
      expect(r.status, r.text).toBe(201);
      return r.json;
    };
    const lead = await agent("Lead", { canLead: true });
    expect(lead.canLead).toBe(true);
    const team = {
      alpha: await agent("Alpha"),
      beta: await agent("Beta"),
      gamma: await agent("Gamma"),
      delta: await agent("Delta"),
    };
    const edges = await c.call("PUT", "/api/team/edges", {
      lines: Object.values(team).map((t) => ({ fromAgentId: lead.id, toAgentId: t.id })),
    });
    expect(edges.status, edges.text).toBe(200);
    leadThreadId = await threadOf(c, lead.id);
    // The lead's idle delivery reads the lead's queue on its way (reports.ts, step 4): the first
    // read after the n-th idle is that delivery; the gate goes up once orchestration is idle.
    const orch = stack.composed.kernel.services.get(OrchestrationService);
    const threads = stack.composed.engine.threads;
    const realQueued = threads.queued.bind(threads);
    let idles = 0;
    let armed: Gate | undefined;
    threads.onIdle((run) => {
      if (run.threadId === leadThreadId) armed = leadIdle[idles++];
    });
    threads.queued = async (s, threadId) => {
      const waiting = await realQueued(s, threadId);
      const g = threadId === leadThreadId ? armed : undefined;
      if (g) {
        armed = undefined;
        void orch.idle().then(() => (g.up = true));
      }
      return waiting;
    };

    // The children wait for the lead's run to end, so all three report after it: one batch.
    book.add("Lead", [
      call("spawn", { agent: "Alpha", task: "Add a.txt", title: "alpha" }),
      call("spawn", { agent: "Beta", task: "Change line two of shared.txt", title: "beta" }),
      call("spawn", { agent: "Gamma", task: "Add big.txt", title: "gamma" }),
      // The lead's own edit, on the line beta changes.
      { writeFile: { path: "shared.txt", content: "one\ntwo (lead)\nthree\n" } },
      ...fakeScripts.reply("Three children started."),
    ]);
    book.add(
      "Alpha",
      gated(leadIdle[0]!, [
        { writeFile: { path: "a.txt", content: "alpha\n" } },
        ...fakeScripts.reply("alpha: added a.txt"),
      ]),
    );
    book.add(
      "Beta",
      gated(leadIdle[0]!, [
        { writeFile: { path: "shared.txt", content: "one\ntwo (beta)\nthree\n" } },
        ...fakeScripts.reply("beta: changed line two"),
      ]),
    );
    book.add(
      "Gamma",
      gated(leadIdle[0]!, [
        { writeFile: { path: "big.txt", content: lines(60) } },
        ...fakeScripts.reply("gamma: added big.txt"),
      ]),
    );
    // The lead's next run, woken by the reports (checked in the next block).
    book.add("Lead", [
      call("merge_child", { child: "alpha" }),
      call("merge_child", { child: "beta" }),
      call("sync_child", { child: "beta" }),
      call("merge_child", { child: "gamma" }),
      call("spawn", {
        agent: "Delta",
        task: "Add d.txt on its own branch",
        title: "delta",
        base: "branch",
      }),
      call("message_child", { child: "beta", text: "Fix the conflict markers in shared.txt." }),
      ...fakeScripts.reply("Merged alpha; beta and gamma are on their way."),
    ]);
    // Beta's next run is the one the restart stops; delta reports after the lead's run ended.
    betaHang = hangScript();
    book.add("Beta", betaHang.script);
    book.add(
      "Delta",
      gated(leadIdle[1]!, [
        { writeFile: { path: "d.txt", content: "delta\n" } },
        ...fakeScripts.reply("delta: added d.txt"),
      ]),
    );

    const sent = await c.post<{ run: { id: string } | null }>(
      `/api/threads/${leadThreadId}/messages`,
      { text: "Split the work in three." },
    );
    expect(sent.status, sent.text).toBe(201);

    for (const title of ["alpha", "beta", "gamma"] as const) {
      const r = await result("spawn", undefined, ["alpha", "beta", "gamma"].indexOf(title) + 1);
      expect(r.payload, JSON.stringify(r.response)).toMatchObject({
        title,
        kind: "stacked",
        state: "queued",
      });
      kids[title] = (r.payload as { child: string }).child;
    }

    // All three reported while the batch window was open; when it ends, one message carries the
    // three reports to the lead.
    for (const title of ["alpha", "beta", "gamma"] as const)
      await until(
        async () => (await childRow(kids[title])).state === "reported",
        `${title} to report`,
        20_000,
      );
    expect((await notes()).filter((n) => n.card.entries.length > 0)).toEqual([]);
    expect(batch.pending()).toBe(1);
    batch.fire();
    const first = await until(
      async () => (await notes()).find((n) => n.card.entries.length > 0),
      "the first report message",
      20_000,
    );
    expect(first.card.entries.map((e) => e.title).sort()).toEqual(["alpha", "beta", "gamma"]);
    expect(first.card.entries.every((e) => e.state === "reported")).toBe(true);
    expect(first.message.text).toContain("Host message: news from your children.");
    expect(first.message.text).toContain("gamma: added big.txt");
    // Marked delivered once the message is stored (design 11.5 step 8).
    for (const id of [kids.alpha, kids.beta, kids.gamma])
      await until(
        async () => (await childRow(id)).deliveredAt,
        "the reports to be marked delivered",
      );

    // Each child ran in a slot of its own, in its own copy.
    const childRuns = stack.fake.runs
      .filter((r) => /You are (Alpha|Beta|Gamma), working for/.test(r.instructions))
      .slice(0, 3);
    expect(new Set(childRuns.map((r) => r.env.POLVO_RUN_SLOT)).size).toBe(3);
    expect(new Set(childRuns.map((r) => r.workdir)).size).toBe(3);
    for (const r of childRuns)
      copies[/You are (\w+),/.exec(r.instructions)![1]!.toLowerCase()] = r.workdir;
  });

  it("the lead merges alpha, takes beta's conflicts back to it, sends gamma to review and spawns an independent child", async () => {
    const alpha = (await result("merge_child", "alpha")).payload as MergeChildOutput;
    expect(alpha).toMatchObject({ state: "merged" });
    expect(alpha.sha).toMatch(/^[0-9a-f]{40}$/);

    const beta = (await result("merge_child", "beta")).payload as MergeChildOutput;
    expect(beta).toMatchObject({ state: "conflicts", conflicts: ["shared.txt"] });
    const sync = (await result("sync_child", "beta")).payload as {
      state: string;
      conflicts: string[];
    };
    expect(sync).toMatchObject({ state: "conflicts", conflicts: ["shared.txt"] });
    expect(readFileSync(path.join(copies.beta!, "shared.txt"), "utf8")).toContain("<<<<<<<");

    const gamma = (await result("merge_child", "gamma")).payload as MergeChildOutput;
    expect(gamma).toMatchObject({ state: "in_review", reasons: ["lines"], lines: 60, files: 1 });

    const delta = await result("spawn", undefined, 4);
    expect(delta.payload).toMatchObject({ title: "delta", kind: "independent" });
    kids.delta = (delta.payload as { child: string }).child;
    expect((await result("message_child", "beta")).payload).toMatchObject({ queued: false });

    const review = reviewListSchema.parse((await c.get("/api/review")).json);
    expect(review.items).toHaveLength(1);
    expect(review.items[0]).toMatchObject({
      kind: "child_merge",
      state: "open",
      reasons: ["lines"],
      child: { id: kids.gamma, state: "in_review" },
    });
    gammaItemId = review.items[0]!.id;
    expect(await child("alpha")).toMatchObject({ state: "merged", closed: true });
  });

  it("the API restarts while beta works: beta fails with the restart report, delta's waiting report arrives with it, the review item stays open", async () => {
    await betaHang.playing;
    await until(async () => (await childRow(kids.beta)).state === "running", "beta to run");
    const d = await until(async () => {
      const row = await childRow(kids.delta);
      // The state is written a moment before the report is stored and its window opens.
      return row.state === "reported" && batch.pending() === 1 ? row : null;
    }, "delta to report");
    // Delta's report is stored and waits in its batch window (never fired) when the process goes
    // down; stopping drops the window, so only start-up can deliver it.
    expect(d.deliveredAt).toBeNull();
    expect(batch.pending()).toBe(1);
    copies.delta = (await segmentOf(d.childThreadId)).checkoutPath!;
    const before = (await notes()).length;

    await stack.stop();
    expect(batch.pending()).toBe(0);
    // What the lead does with the news, and beta's next run: queued before start-up delivers it.
    book.add("Lead", [
      call("message_child", {
        child: "beta",
        text: "Continue: fix the conflict markers in shared.txt.",
      }),
      call("merge_child", { child: "delta" }),
      ...fakeScripts.reply("Beta continues; delta's pull request is asked for."),
    ]);
    book.add("Beta", [
      { writeFile: { path: "shared.txt", content: "one\ntwo (lead and beta)\nthree\n" } },
      ...fakeScripts.reply("beta: markers fixed"),
    ]);
    book.add("Lead", [
      call("merge_child", { child: "beta" }),
      ...fakeScripts.reply("Merged beta."),
    ]);
    stack = await startStack({ dbUrl: db.url, dataDir, orchestration });
    c = new Client(stack.urls.api);
    await signIn(c);
    c.space = spaceId;

    // The review queue is rows: gamma's item is open after the restart.
    const review = reviewListSchema.parse((await c.get("/api/review")).json);
    expect(review.items.map((i) => ({ id: i.id, state: i.state }))).toEqual([
      { id: gammaItemId, state: "open" },
    ]);

    const news = await until(
      async () => (await notes()).slice(before).find((n) => n.card.entries.length > 0),
      "the report message after the restart",
      20_000,
    );
    expect(news.card.entries.map((e) => [e.title, e.state]).sort()).toEqual([
      ["beta", "failed"],
      ["delta", "reported"],
    ]);
    expect(news.card.entries.find((e) => e.title === "beta")!.summary).toContain(RESTART_REPORT);
    expect(news.message.text).toContain("delta: added d.txt");
    for (const id of [kids.beta, kids.delta])
      await until(
        async () => (await childRow(id)).deliveredAt,
        "the reports to be marked delivered",
      );
  });

  it("after the restart: beta fixes its markers and is merged; the owner approves gamma and delta's pull request", async () => {
    // Stubs: delta's pull request goes nowhere real.
    const pushed: string[] = [];
    const ws = stack.composed.engine.internals.deps.workspaces;
    Object.assign(ws, {
      push: (ref: { branch: string }) => {
        pushed.push(ref.branch);
        return Promise.resolve({ sha: "0".repeat(40) });
      },
      openPr: () => Promise.resolve({ url: PR_URL, compareUrl: null, number: 7 }),
    });

    expect((await result("message_child", "beta")).payload).toMatchObject({ queued: false });
    expect((await result("merge_child", "delta")).payload).toMatchObject({ state: "in_review" });
    // Beta's report: delivered when the lead's run ends, or when its batch window ends (now).
    await until(
      async () => ["reported", "merged"].includes((await childRow(kids.beta)).state),
      "beta to report again",
      20_000,
    );
    batch.fire();
    const beta = (await result("merge_child", "beta")).payload as MergeChildOutput;
    expect(beta, JSON.stringify(beta)).toMatchObject({ state: "merged" });
    expect(book.pending("Lead")).toBe(0);
    await settle();

    // The owner approves gamma from the review queue: the lead is idle, so it merges now.
    const approved = await c.post(`/api/review/${gammaItemId}/decision`, { decision: "approve" });
    expect(approved.status, approved.text).toBe(200);
    const decided = reviewDecisionResult.parse(approved.json);
    expect(decided).toMatchObject({ outcome: "merged", item: { id: gammaItemId, state: "done" } });
    expect(await child("gamma")).toMatchObject({ state: "merged", closed: true });

    // Delta's pull request: a proposal on the lead's chat, in the queue. The owner approves it
    // at its route, then ticks the item off.
    const entry = await until(async () => {
      const r = reviewListSchema.parse((await c.get("/api/review")).json);
      return r.entries.find((e) => e.kind === "proposal");
    }, "the pull request proposal");
    expect(entry).toMatchObject({
      link: `/chat/${leadThreadId}`,
      actions: ["approve", "reject", "open"],
      state: "waiting",
    });
    // The approval names the commit and text of the card the owner looked at.
    const shown = proposalSchema.parse((await c.get(`/api/proposals/${entry.sourceId}`)).json);
    const yes = await c.post(`/api/proposals/${entry.sourceId}/decision`, {
      decision: "approve",
      tipSha: shown.tipSha,
      textVersion: shown.textVersion,
    });
    expect(yes.status, yes.text).toBe(200);
    expect(proposalDecisionResult.parse(yes.json).outcome).toBe("publishing");
    const pr = await until(async () => {
      const r = reviewListSchema.parse((await c.get("/api/review")).json);
      return r.items.find((i) => i.kind === "pull_request" && i.child.id === kids.delta);
    }, "the pull request item");
    expect(pr).toMatchObject({ state: "open", prUrl: PR_URL, child: { state: "pr_open" } });
    expect(pushed).toEqual([(await child("delta")).branch]);
    const done = await c.post(`/api/review/${pr.id}/decision`, { decision: "done" });
    expect(done.status, done.text).toBe(200);
    expect(reviewDecisionResult.parse(done.json).item.state).toBe("done");
    await settle();
  });

  it("ends with every stacked child in the lead's branch, no markers, no child copy, and an empty queue", async () => {
    const all = await children();
    expect(Object.fromEntries(all.map((k) => [k.title, [k.state, k.closed]]))).toEqual({
      alpha: ["merged", true],
      beta: ["merged", true],
      gamma: ["merged", true],
      delta: ["pr_open", true],
    });
    expect(reviewListSchema.parse((await c.get("/api/review")).json)).toEqual({
      entries: [],
      count: 0,
      items: [],
      ready: [],
      open: 0,
    });

    const lead = await segmentOf(leadThreadId);
    const m = await mirror();
    const at = (file: string) => git(m, "show", `${lead.branch}:${file}`);
    expect(at("a.txt")).toBe("alpha");
    expect(at("big.txt").split("\n")).toHaveLength(60);
    expect(at("shared.txt")).toBe("one\ntwo (lead and beta)\nthree");
    expect(git(m, "ls-tree", "--name-only", lead.branch!).split("\n").sort()).toEqual([
      "README.md",
      "a.txt",
      "big.txt",
      "shared.txt",
    ]);
    // The lead's folder has it too, with nothing left over.
    expect(readFileSync(path.join(lead.checkoutPath!, "shared.txt"), "utf8")).toBe(
      "one\ntwo (lead and beta)\nthree\n",
    );
    expect(
      execFileSync("git", ["status", "--porcelain"], { cwd: lead.checkoutPath!, stdio: "pipe" })
        .toString()
        .trim(),
    ).toBe("");

    for (const k of all) {
      expect(existsSync(copies[k.title]!), `${k.title}'s copy`).toBe(false);
      expect((await segmentOf(k.threadId)).checkoutPath).toBeNull();
      // Merged children's branches are deleted; the independent child's branch is its pull request.
      expect(hasRef(m, k.branch!), `${k.title}'s branch`).toBe(k.title === "delta");
    }
  });
});
