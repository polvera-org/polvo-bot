// A team for the tests of the engine's nested runs: the whole test engine of ./engine.ts (real
// kernel, real Postgres, real git, the fake harness) with one test host tool, `test_hand_off`,
// that starts a run under the calling one in the caller's folder (`runs.start` with `parent` and
// `shareParentWorkdir`) and answers with its outcome. No product tool starts such a run since the
// `delegate` tool was removed (#666); the engine still supports it, and these tests keep it honest.
//
// Runs nest, and the fake harness hands out scripts in the order runs start. To keep that from
// deciding which agent plays what, scripts here are queued per agent and found again by the line
// "You are <name>, working for" the engine puts in every run's instructions.
import { defineTool } from "@polvo/kernel";
import type { RunEvent, RunRequest, ToolDef } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeScript, FakeStep } from "@polvo/kernel/testing";
import type { Agent, AgentCreate } from "@polvo/db";
import { z } from "zod";

import type { EngineConfig } from "../../src/index.js";
import { owner, startEngine } from "./engine.js";
import type { TestEngine } from "./engine.js";

/** The test host tool that starts a run under the caller's. */
export const HAND_OFF_TOOL = "test_hand_off";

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
  fake: FakeHarness;
  /** A new agent with a name no other agent of this team has ("Lead 1"). */
  member(name: string, over?: Partial<AgentCreate>): Promise<Agent>;
  /** Queues what the agent's next run plays. */
  script(agent: Agent, steps: FakeScript): void;
  /** A message from the owner in the agent's thread. */
  ask(agent: Agent, text?: string): Promise<{ runId: string; sessionId: string; threadId: string }>;
  /** What the harness was asked for a run, on whichever harness it ran. */
  request(runId: string): RunRequest;
}

export interface TeamOptions {
  space: TestEngine["space"];
  config?: Partial<EngineConfig>;
  /** More harnesses than the default fake one (id `fake`). */
  harnesses?: (playbook: FakeScript) => FakeHarness[];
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
    ...(o.router ? { router: o.router } : {}),
  });
  t.engine.extend({
    name: "test-hand-off",
    hostTools: [
      {
        name: HAND_OFF_TOOL,
        description: "Starts a run of another agent under this one, in this run's folder.",
        input: z.object({ agentId: z.string(), task: z.string() }),
        async call(raw, { scope }) {
          const input = raw as { agentId: string; task: string };
          const started = await t.engine.runs.start(
            scope.space,
            {
              agentId: input.agentId,
              prompt: input.task,
              origin: { kind: "delegation", parentRunId: scope.runId },
            },
            { parent: scope, shareParentWorkdir: true },
          );
          for (;;) {
            const outcome = await t.engine.runs.wait(scope.space, started.runId, {
              timeoutMs: 60_000,
            });
            if (outcome) return { ok: true, output: { state: outcome.state } };
          }
        },
      },
    ],
  });

  let n = 0;
  const all = () => [fake, ...others];
  return Object.assign(t, {
    fake,
    member(name: string, over: Partial<AgentCreate> = {}) {
      n += 1;
      return t.agent({ name: `${name} ${n}`, description: `${name} of the test team.`, ...over });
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
  });
}

/** The steps of an agent that starts a run of `to` under its own, then reports. */
export function handOff(to: Agent, task: string, o: { reply?: string } = {}): FakeStep[] {
  return [
    { callTool: { name: HAND_OFF_TOOL, input: { agentId: to.id, task } } },
    ...fakeScripts.reply(o.reply ?? "handed off and done"),
  ];
}

export const ofType = <T extends RunEvent["type"]>(events: RunEvent[], type: T) =>
  events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);
