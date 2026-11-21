// A lead and its team for the orchestration tests: the whole test engine of ../support/engine.ts
// (real kernel, real Postgres, real git, the fake harness) with orchestration registered through
// the extension point, as `apps/api` does it.
//
// Scripts are queued per agent and found again by the line "You are <name>, working for" the
// engine puts in every run's instructions, so which run plays what does not depend on the order
// runs start in (children run in parallel with their lead).
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { fakeScripts, createFakeHarness } from "@polvo/kernel/testing";
import type { FakeHarness, FakeScript, FakeStep, FakeToolResult } from "@polvo/kernel/testing";
import type { RunEvent } from "@polvo/kernel";
import {
  addDelegationEdge,
  ensureCurrentSegment,
  getChild,
  getChildByThread,
  listChildren,
  listSessionMessages,
  setChildState,
} from "@polvo/db";
import type { Agent, AgentCreate, Child, Message, Workspace } from "@polvo/db";

import { createOrchestration } from "../../src/index.js";
import type { EngineConfig, Orchestration, OrchestrationConfig } from "../../src/index.js";
import { TEAM_TOOLS } from "../delegation/support.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";

export interface Crew extends TestEngine {
  orch: Orchestration;
  fake: FakeHarness;
  ws: Workspace;
  /** A new agent ("Lead 3"); its default folder is the crew's workspace. */
  member(name: string, over?: Partial<AgentCreate>): Promise<Agent>;
  /** A member with `can_lead`. */
  lead(name?: string, over?: Partial<AgentCreate>): Promise<Agent>;
  /** `from` may spawn each of `to`. */
  line(from: Agent, ...to: Agent[]): Promise<void>;
  /** Queues what the agent's next run plays. */
  script(agent: Agent, steps: FakeScript): void;
  /** A message from the owner in the agent's default chat. */
  ask(agent: Agent, text?: string): Promise<{ runId: string; sessionId: string; threadId: string }>;
  /** Tool results of this name whose input matches. */
  results(name: string, match?: (input: Record<string, unknown>) => boolean): FakeToolResult[];
  /** The children of a lead chat, oldest first. */
  children(leadThreadId: string): Promise<Child[]>;
  /** Waits for a child of the lead to exist and returns it. */
  childOf(leadThreadId: string, title?: string): Promise<Child>;
  /** Messages of the chat's current segment. */
  messages(threadId: string): Promise<Message[]>;
  /** The engine and the orchestration have nothing in flight. */
  settle(): Promise<void>;
}

export interface CrewOptions {
  space: TestEngine["space"];
  config?: Partial<EngineConfig>;
  orchestration?: Partial<OrchestrationConfig>;
  dataDir?: string;
  /** Reuse these (a restart): no new workspace is made. */
  ws?: Workspace;
}

export async function startCrew(o: CrewOptions): Promise<Crew> {
  const scripts = new Map<string, FakeScript[]>();
  const playbook: FakeScript = (req, mode) => {
    for (const [name, queue] of scripts) {
      if (!req.instructions.includes(`You are ${name}, working for`)) continue;
      const next = queue.shift();
      if (next) return typeof next === "function" ? next(req, mode) : next;
    }
    return fakeScripts.reply("done");
  };
  const fake = createFakeHarness({ defaultScript: playbook });
  const t = await startEngine({
    space: o.space,
    harnesses: [fake],
    tools: TEAM_TOOLS,
    config: { holdMs: 5000, ...o.config },
    ...(o.dataDir ? { dataDir: o.dataDir } : {}),
  });
  const orch = createOrchestration(t.engine, { reportBatchMs: 200, ...o.orchestration });
  t.engine.extend(orch.extension);
  // `startEngine` opened the space before the extension existed: open it again, as the API's
  // start-up does with every extension registered (recovery, then delivery).
  await t.engine.openSpace(t.space);
  const ws = o.ws ?? (await t.workspace());

  let n = 0;
  const member = (name: string, over: Partial<AgentCreate> = {}) => {
    n += 1;
    return t.agent({
      name: `${name} ${n}${Math.random().toString(36).slice(2, 6)}`,
      description: `${name} of the test crew.`,
      defaultWorkspaceId: ws.id,
      ...over,
    });
  };
  const disposeEngine = t.dispose.bind(t);
  return Object.assign(t, {
    orch,
    fake,
    ws,
    member,
    lead: (name = "Lead", over: Partial<AgentCreate> = {}) =>
      member(name, { canLead: true, ...over }),
    async line(from: Agent, ...to: Agent[]) {
      await t.db(async (d) => {
        for (const agent of to) await addDelegationEdge(d, from.id, agent.id);
      });
    },
    script(agent: Agent, steps: FakeScript) {
      scripts.set(agent.name, [...(scripts.get(agent.name) ?? []), steps]);
    },
    async ask(agent: Agent, text = "go") {
      const ref = await t.engine.threads.open(t.space, agent.id);
      const sent = await t.engine.threads.send(t.space, ref.threadId, {
        text,
        origin: owner(t.ownerId),
      });
      if (sent.kind !== "started") throw new Error("expected the run to start");
      return { runId: sent.runId, sessionId: sent.sessionId, threadId: ref.threadId };
    },
    results(name: string, match: (input: Record<string, unknown>) => boolean = () => true) {
      return fake.toolResults.filter(
        (r) => r.name === name && match((r.input ?? {}) as Record<string, unknown>),
      );
    },
    children: (leadThreadId: string) => t.db((d) => listChildren(d, leadThreadId)),
    childOf: (leadThreadId: string, title?: string) =>
      until(
        async () =>
          (await t.db((d) => listChildren(d, leadThreadId))).find(
            (c) => title === undefined || c.title === title,
          ),
        "a child",
      ),
    async messages(threadId: string) {
      return t.db(async (d) => {
        const s = await ensureCurrentSegment(d, threadId);
        return listSessionMessages(d, s.id);
      });
    },
    async settle() {
      for (let i = 0; i < 3; i++) {
        await t.engine.idle();
        await t.engine.internals.actions.proposals.idle();
        await orch.idle();
      }
      await t.engine.idle();
    },
    async dispose() {
      orch.dispose();
      await disposeEngine();
    },
  });
}

/** One `spawn` call, then the lead's reply. */
export function spawnStep(input: Record<string, unknown>): FakeStep {
  return { callTool: { name: "spawn", input } };
}

export function toolStep(name: string, input: Record<string, unknown>): FakeStep {
  return { callTool: { name, input } };
}

export const reply = (text = "ok"): FakeStep[] => fakeScripts.reply(text);

/**
 * A script in parts, read lazily by the fake: step lists are played; a function is called when the
 * run reaches it, and the run waits there while it returns `false` (a gate the test opens).
 * Returning nothing goes on at once: a test flag for "this much happened". No wall-clock race.
 */
export function gated(...parts: (FakeStep[] | (() => boolean | void))[]): FakeScript {
  return () =>
    (function* () {
      for (const part of parts) {
        if (typeof part === "function") while (part() === false) yield { sleepMs: 10 } as FakeStep;
        else yield* part;
      }
    })() as unknown as FakeStep[];
}

export const refusalOf = (r: FakeToolResult | undefined) =>
  r?.payload as { status: string; reason: string; message: string };

export const outputOf = <T>(r: FakeToolResult | undefined): T => r?.payload as T;

export const ofType = <T extends RunEvent["type"]>(events: RunEvent[], type: T) =>
  events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);

/** The child row of a child chat. */
export const childByThread = (t: TestEngine, threadId: string) =>
  t.db((d) => getChildByThread(d, threadId));

// --- merge-review ------------------------------------------------------------------------------

export interface Family {
  lead: Agent;
  kid: Agent;
  leadThreadId: string;
  child: Child;
  /** The lead's copy and the child's copy, on disk. */
  leadDir: string;
  childDir: string;
  /** The folder's mirror (a bare repository the host owns). */
  mirror: string;
  leadBranch: string;
  childBranch: string;
}

/**
 * A lead with one child that ran once and reported, having changed nothing itself: the test then
 * plays the child's work by editing its copy (a merge commits it first). `leadSteps` run before
 * the spawn, in the lead's run (a file it writes is committed before the child is cut).
 */
export async function family(
  t: Crew,
  o: {
    title?: string;
    leadSteps?: FakeStep[];
    base?: "lead" | "branch";
    lead?: Agent;
    kid?: Agent;
  } = {},
): Promise<Family> {
  const lead = o.lead ?? (await t.lead());
  const kid = o.kid ?? (await t.member("Kid"));
  if (!o.lead || !o.kid) await t.line(lead, kid);
  const title = o.title ?? `child ${Math.random().toString(36).slice(2, 8)}`;
  t.script(lead, [
    ...(o.leadSteps ?? []),
    spawnStep({ agent: kid.name, task: `Do ${title}`, title, ...(o.base ? { base: o.base } : {}) }),
    ...reply(),
  ]);
  t.script(kid, reply(`${title}: done`));
  const sent = await t.ask(lead);
  await t.done(sent.runId);
  const first = await t.childOf(sent.threadId, title);
  // The kid answers without writing: it ends `done` (nothing to merge). The tests put its work
  // into its copy afterwards, as if it wrote it during its run, so the row is set to what the
  // host would have made of that: `reported`.
  await until(async () => {
    const s = (await t.db((d) => getChild(d, first.id)))?.state;
    return s === "reported" || s === "done";
  }, "the child to report");
  await t.settle();
  await t.db((d) => setChildState(d, first.id, "reported", { from: ["done"] }));
  const child = (await t.db((d) => getChild(d, first.id)))!;
  const { leadSession, childSession } = await t.db(async (d) => ({
    leadSession: await ensureCurrentSegment(d, sent.threadId),
    childSession: await ensureCurrentSegment(d, child.childThreadId),
  }));
  const rt = await t.engine.internals.spaces.resolve(t.space);
  return {
    lead,
    kid,
    leadThreadId: sent.threadId,
    child,
    leadDir: leadSession.checkoutPath!,
    childDir: childSession.checkoutPath!,
    mirror: t.engine.internals.spaces.paths(rt).mirror(childSession.workspaceId!),
    leadBranch: leadSession.branch!,
    childBranch: childSession.branch!,
  };
}

/** Plays `steps` (then a reply) in a new run of the lead's default chat, and waits for all to settle. */
export async function leadRun(t: Crew, lead: Agent, steps: FakeStep[]): Promise<string> {
  t.script(lead, [...steps, ...reply()]);
  const sent = await t.ask(lead);
  await t.done(sent.runId);
  await t.settle();
  return sent.runId;
}

/**
 * `fakeScripts.hang()` that says when a run picked it. Wait for `playing` before stopping that
 * run: a run stopped before its harness picked its script leaves the hang for the chat's next run.
 */
export function hangScript(): { script: FakeScript; playing: Promise<void> } {
  let picked!: () => void;
  const playing = new Promise<void>((resolve) => {
    picked = resolve;
  });
  return {
    script: () => {
      picked();
      return fakeScripts.hang();
    },
    playing,
  };
}

/** The latest result of a tool called with this child. */
export const lastResult = (t: Crew, name: string, childId: string) =>
  t.results(name, (i) => i.child === childId).at(-1);

/** Writes a file under a copy, making folders. */
export function put(dir: string, rel: string, content: string): void {
  const file = path.join(dir, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** `n` numbered lines. */
export const lines = (n: number, tag = "line"): string =>
  Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join("\n") + "\n";

export const childRow = (t: Crew, id: string) => t.db((d) => getChild(d, id));

/** A git command in a repository the test owns (a mirror, read only). */
export const gitIn = (dir: string, ...args: string[]): string =>
  execFileSync("git", ["--git-dir", dir, ...args], { stdio: "pipe" })
    .toString()
    .trim();
