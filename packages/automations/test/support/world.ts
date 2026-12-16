// One call builds everything a runner test needs: a real kernel with the fake services, a space
// in the test database, the automations package wired to both, a clock the test moves by hand,
// and timers that never fire (the test calls `tick()` instead of waiting).
import { createAgent } from "@polvo/db";
import { insertFixtureMessage, insertFixtureRun, insertFixtureSession } from "@polvo/db/testing";
import {
  definePlugin,
  type Bundle,
  type NodeType,
  type Plugin,
  type SpaceRef,
  type ToolDef,
} from "@polvo/kernel";
import {
  createMemoryLogger,
  createTestHost,
  type FakeServices,
  type MemoryLogger,
  type TestHost,
} from "@polvo/kernel/testing";

import {
  createAutomations,
  type Automations,
  type AutomationsDeps,
  type Timers,
  type Transition,
} from "../../src/index.js";
import type { TestDb } from "./db.js";

export interface Clock {
  now: () => Date;
  advance(ms: number): void;
  set(iso: string): void;
}

export function createClock(iso = "2026-11-09T12:00:00.000Z"): Clock {
  let at = new Date(iso).getTime();
  return {
    now: () => new Date(at),
    advance(ms) {
      at += ms;
    },
    set(next) {
      at = new Date(next).getTime();
    },
  };
}

/** Timers that never fire: a retry or a wake-up happens when the test calls `tick()`. */
export const noTimers: Timers = { set: () => 0, clear: () => undefined };

/**
 * The fakes hand out ids of sessions, runs and messages that exist only in their memory. The
 * automation tables point at those rows with foreign keys, as they will with the real engine,
 * so this writes a matching row for every id a fake hands out.
 */
export function mirrorIntoDb(fakes: FakeServices, at: SpaceRef): void {
  const start = fakes.runs.start.bind(fakes.runs);
  fakes.runs.start = async (space, input) => {
    const started = await start(space, input);
    await insertFixtureSession(at, {
      id: started.sessionId,
      agentId: input.agentId,
      originKind: "automation",
    });
    await insertFixtureRun(at, {
      id: started.runId,
      sessionId: started.sessionId,
      agentId: input.agentId,
      harness: "fake",
      status: "succeeded",
    });
    return started;
  };
  const routineThread = fakes.sessions.routineThread.bind(fakes.sessions);
  fakes.sessions.routineThread = async (space, automationId) => {
    const ref = await routineThread(space, automationId);
    await insertFixtureSession(at, {
      id: ref.sessionId,
      kind: "routine",
      agentId: null,
      automationId,
    });
    return ref;
  };
  const post = fakes.sessions.post.bind(fakes.sessions);
  fakes.sessions.post = async (space, sessionId, msg) => {
    const posted = await post(space, sessionId, msg);
    await insertFixtureMessage(at, {
      id: posted.messageId,
      sessionId,
      authorKind: msg.author.kind,
      text: msg.text,
      card: msg.card ?? null,
    }).catch(() => undefined); // a session the test made up has no row to point at
    return posted;
  };
}

/** A plugin `sample` that registers the given tools and nodes. */
export function samplePlugin(o: {
  tools?: ToolDef[];
  nodes?: NodeType[];
  bundle?: Bundle;
}): Plugin {
  return definePlugin({
    manifest: {
      id: "sample",
      name: "Sample",
      version: "1.0.0",
      apiVersion: 1,
      summary: "Tools and steps for tests.",
      description: "Tools and steps for tests.",
      provides: ["tool_provider", "automation_node", "bundled_content"],
    },
    ...(o.bundle ? { bundle: o.bundle } : {}),
    enable(ctx) {
      for (const tool of o.tools ?? []) ctx.register.tool(tool);
      for (const n of o.nodes ?? []) ctx.register.node(n);
    },
  });
}

export interface World {
  space: SpaceRef;
  host: TestHost;
  fakes: FakeServices;
  log: MemoryLogger;
  clock: Clock;
  automations: Automations;
  transitions: Transition[];
  /** An agent row, for `core.prompt_agent`. */
  agentId: string;
  /**
   * A second instance of the package over the same kernel, fakes and database: the app after a
   * restart. The first one must have been stopped or killed.
   */
  restart(o?: { onTransition?: (t: Transition) => void }): Promise<Automations>;
  dispose(): Promise<void>;
}

export async function createWorld(
  db: TestDb,
  o: {
    plugins?: Plugin[];
    /** Tools, nodes and bundled content of a plugin named `sample`. The tools become invocable. */
    tools?: ToolDef[];
    nodes?: NodeType[];
    bundle?: Bundle;
    enable?: "all" | string[];
    timezone?: string;
    now?: string;
    onTransition?: (t: Transition) => void;
    /** Passed to `createAutomations`: a short trigger `arm` deadline. */
    armTimeoutMs?: number;
    /** Passed to `createAutomations`: what installs a bundled automation's agents. */
    bundleDeps?: AutomationsDeps["bundleDeps"];
    /** Passed to `createAutomations`: what brings a bundled automation's skills up to date. */
    refreshSkills?: AutomationsDeps["refreshSkills"];
    /** Leave the space closed, so the test decides when recovery and arming happen. */
    open?: boolean;
    /**
     * The same space, database and clock under a new kernel and new fakes: the whole app after
     * a restart. Dispose of the old world first.
     */
    from?: World;
  } = {},
): Promise<World> {
  const { space } = o.from ?? (await db.space(o.timezone ? { timezone: o.timezone } : {}));
  const clock = o.from?.clock ?? createClock(o.now);
  const transitions: Transition[] = [];
  // eslint-disable-next-line prefer-const -- the kernel is built with `automations.host` in it
  let host!: TestHost;
  const instances: Automations[] = [];
  const log = createMemoryLogger();
  const make = (onTransition?: (t: Transition) => void): Automations => {
    const instance = createAutomations({
      kernel: () => host.kernel,
      log,
      now: clock.now,
      timers: noTimers,
      ...(o.armTimeoutMs !== undefined ? { armTimeoutMs: o.armTimeoutMs } : {}),
      ...(o.bundleDeps ? { bundleDeps: o.bundleDeps } : {}),
      ...(o.refreshSkills ? { refreshSkills: o.refreshSkills } : {}),
      onTransition: (t) => {
        transitions.push(t);
        onTransition?.(t);
      },
    });
    instances.push(instance);
    return instance;
  };
  const automations = make(o.onTransition);
  const plugins = [...(o.plugins ?? [])];
  if (o.tools || o.nodes || o.bundle) plugins.push(samplePlugin(o));
  host = await createTestHost({
    plugins,
    ...(o.enable ? { enable: o.enable } : {}),
    host: [automations.host],
    space,
  });
  mirrorIntoDb(host.fakes, space);
  for (const tool of o.tools ?? []) host.fakes.tools.add(tool);
  const agentId =
    o.from?.agentId ??
    (await createAgent(space, { name: "Editor", slug: "editor", harness: "fake" })).id;
  if (o.open !== false) await automations.openSpace(space);
  return {
    space,
    host,
    fakes: host.fakes,
    log,
    clock,
    automations,
    transitions,
    agentId,
    async restart(r = {}) {
      const next = make(r.onTransition);
      await next.openSpace(space);
      return next;
    },
    async dispose() {
      for (const instance of instances) {
        await instance.idle().catch(() => undefined);
        await instance.stop().catch(() => undefined);
      }
      await host.dispose();
    },
  };
}
