// A team for the delegation tests: the whole test engine of ../support/engine.ts (real kernel,
// real Postgres, real git, the fake harness) with delegation registered through the extension
// point, as `apps/api` will do it.
//
// Runs nest, and the fake harness hands out scripts in the order runs start. To keep that from
// deciding which agent plays what, scripts here are queued per agent and found again by the line
// "You are <name>, working for" the engine puts in every run's instructions.
import { defineTool } from "@polvo/kernel";
import type { RunEvent, RunRequest, ToolDef } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeScript, FakeStep, FakeToolResult } from "@polvo/kernel/testing";
import { addDelegationEdge } from "@polvo/db";
import type { Agent, AgentCreate } from "@polvo/db";
import { z } from "zod";

import { createBudgetService, createDelegation } from "../../src/index.js";
import type { Delegation, DelegationConfig, EngineConfig } from "../../src/index.js";
import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";

export const posted: string[] = [];

/** `test_read` and `test_extra` change nothing; `test_post` leaves the app and needs approval. */
export const TEAM_TOOLS: ToolDef[] = [
  ...["test_read", "test_extra"].map((name) =>
    defineTool({
      name,
      title: name,
      description: "Echoes.",
      input: z.object({}),
      output: z.object({ ok: z.boolean() }),
      effect: "read",
      execute: () => Promise.resolve({ output: { ok: true } }),
    }),
  ),
  defineTool({
    name: "test_post",
    title: "Post",
    description: "Posts text somewhere outside.",
    input: z.object({ text: z.string() }),
    output: z.object({ posted: z.string() }),
    effect: "outward",
    confirm: (i) =>
      Promise.resolve({ action: "Post", summary: `Post "${i.text}"`, binding: { text: i.text } }),
    execute(_i, ctx) {
      const binding = ctx.approved!.binding as { text: string };
      posted.push(binding.text);
      return Promise.resolve({ output: { posted: binding.text } });
    },
  }),
];

export interface Team extends TestEngine {
  delegation: Delegation;
  fake: FakeHarness;
  /** A new agent with a name no other agent of this team has ("Lead 1"). */
  member(name: string, over?: Partial<AgentCreate>): Promise<Agent>;
  /** `from` may delegate to each of `to`. */
  line(from: Agent, ...to: Agent[]): Promise<void>;
  /** Queues what the agent's next run plays. */
  script(agent: Agent, steps: FakeScript): void;
  /** A message from the owner in the agent's thread. */
  ask(agent: Agent, text?: string): Promise<{ runId: string; sessionId: string; threadId: string }>;
  /** What the harness was asked for a run, on whichever harness it ran. */
  request(runId: string): RunRequest;
  /** What the `delegate` call for this task got back. */
  result(task: string): FakeToolResult;
}

export interface TeamOptions {
  space: TestEngine["space"];
  config?: Partial<EngineConfig>;
  delegation?: Partial<DelegationConfig>;
  /** More harnesses than the default fake one (id `fake`). */
  harnesses?: (playbook: FakeScript) => FakeHarness[];
  dataDir?: string;
  router?: Parameters<typeof startEngine>[0]["router"];
}

export async function startTeam(o: TeamOptions): Promise<Team> {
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
  const others = o.harnesses?.(playbook) ?? [];
  const t = await startEngine({
    space: o.space,
    harnesses: [fake, ...others],
    tools: TEAM_TOOLS,
    ...(o.config ? { config: o.config } : {}),
    ...(o.dataDir ? { dataDir: o.dataDir } : {}),
    ...(o.router ? { router: o.router } : {}),
  });
  const delegation = createDelegation(t.engine, {
    registry: (id) => t.kernel.registry(id),
    budget: createBudgetService(),
    redactor: t.redactor,
    log: t.log,
    config: { shutdownWaitMs: 3000 },
    delegation: { progressEveryMs: 0, ...o.delegation },
  });
  t.engine.extend(delegation);

  let n = 0;
  const all = () => [fake, ...others];
  return Object.assign(t, {
    delegation,
    fake,
    member(name: string, over: Partial<AgentCreate> = {}) {
      n += 1;
      return t.agent({ name: `${name} ${n}`, description: `${name} of the test team.`, ...over });
    },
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
    request(runId: string) {
      const req = all()
        .flatMap((h) => h.runs)
        .find((r) => r.runId === runId);
      if (!req) throw new Error(`no harness was asked to run ${runId}`);
      return req;
    },
    result(task: string) {
      const found = all()
        .flatMap((h) => h.toolResults)
        .filter((r) => r.name === "delegate" && (r.input as { task?: string }).task === task);
      if (found.length === 0) throw new Error(`no delegate call for "${task}"`);
      return found.at(-1)!;
    },
  });
}

/** The steps of an agent that hands a task on and then reports. */
export function handOff(
  to: Agent | string,
  task: string,
  o: { context?: string; follow?: boolean; reply?: string } = {},
): FakeStep[] {
  return [
    {
      callTool: {
        name: "delegate",
        input: {
          agent: typeof to === "string" ? to : to.name,
          task,
          ...(o.context ? { context: o.context } : {}),
        },
        ...(o.follow === false ? { follow: false } : {}),
      },
    },
    ...fakeScripts.reply(o.reply ?? "handed off and done"),
  ];
}

export const refusalOf = (r: FakeToolResult) =>
  r.payload as { status: string; reason: string; message: string };

export const ofType = <T extends RunEvent["type"]>(events: RunEvent[], type: T) =>
  events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);
