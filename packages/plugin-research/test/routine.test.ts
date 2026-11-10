// The bundled routine end to end through `@polvo/automations`: enabling the plugin installs it
// switched off; switched on, it fires at 07:00 in the space's time zone, runs the real stages over
// fake outside services, and the editor's digest lands in the routine's own thread. The editor
// is a fake agent run that reads `research_stories` like the real one would.
import { createAgent, messages, runs, sessions, withSpaceDb, type TenantContext } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import {
  createMemoryLogger,
  createTestHost,
  type FakeServices,
  type TestHost,
} from "@polvo/kernel/testing";
import { createAutomations, type Automations } from "@polvo/automations";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { KEYS } from "../src/bundle/index.js";
import { SLOTS } from "../src/config.js";
import { createResearchPlugin } from "../src/plugin.js";
import {
  databaseAvailable,
  fixture,
  KEY_VALUE,
  openTestDb,
  SETTINGS,
  SKIP_MESSAGE,
  type TestDb,
} from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

/** The fakes hand out ids that only exist in memory; the automation tables point at them. */
function mirrorIntoDb(fakes: FakeServices, ctx: TenantContext): void {
  const start = fakes.runs.start.bind(fakes.runs);
  fakes.runs.start = async (space, input) => {
    const started = await start(space, input);
    await withSpaceDb(ctx, async (db) => {
      await db
        .insert(sessions)
        .values({ id: started.sessionId, agentId: input.agentId, originKind: "automation" })
        .onConflictDoNothing();
      await db
        .insert(runs)
        .values({
          id: started.runId,
          sessionId: started.sessionId,
          agentId: input.agentId,
          harness: "fake",
          status: "succeeded",
          rootRunId: started.runId,
        })
        .onConflictDoNothing();
    });
    return started;
  };
  const routineThread = fakes.sessions.routineThread.bind(fakes.sessions);
  fakes.sessions.routineThread = async (space, automationId) => {
    const ref = await routineThread(space, automationId);
    await withSpaceDb(ctx, (db) =>
      db
        .insert(sessions)
        .values({ id: ref.sessionId, kind: "routine", agentId: null, automationId })
        .onConflictDoNothing(),
    );
    return ref;
  };
  const post = fakes.sessions.post.bind(fakes.sessions);
  fakes.sessions.post = async (space, sessionId, msg) => {
    const posted = await post(space, sessionId, msg);
    await withSpaceDb(ctx, (db) =>
      db
        .insert(messages)
        .values({
          id: posted.messageId,
          sessionId,
          authorKind: msg.author.kind,
          text: msg.text,
          card: msg.card ?? null,
        })
        .onConflictDoNothing(),
    ).catch(() => undefined);
    return posted;
  };
}

describe.skipIf(!available)("the research digest routine", () => {
  let db: TestDb;
  let host: TestHost;
  let automations: Automations;
  let space: SpaceRef;
  let at = new Date("2031-03-03T09:59:30.000Z"); // 06:59:30 in São Paulo

  beforeAll(async () => {
    db = await openTestDb();
    space = await db.space({ timezone: "America/Sao_Paulo" });
  });
  afterAll(async () => {
    await automations?.idle().catch(() => undefined);
    await automations?.stop().catch(() => undefined);
    await host?.dispose();
    await db.cleanup();
  });

  it("installs switched off, fires at 07:00 local, runs every stage and posts the digest to its thread", async () => {
    const ctx = { spaceId: space.id, schemaName: space.schemaName };
    const fx = fixture();
    automations = createAutomations({
      kernel: () => host.kernel,
      log: createMemoryLogger(),
      now: () => at,
      timers: { set: () => 0, clear: () => undefined },
    });
    host = await createTestHost({
      plugins: [createResearchPlugin({ clients: fx.clients, now: () => at })],
      host: [automations.host],
      config: { research: SETTINGS },
      secrets: { research: { [SLOTS.openrouter]: KEY_VALUE } },
      enable: [],
      space,
    });
    mirrorIntoDb(host.fakes, ctx);
    await automations.openSpace(space);
    // The installer puts the bundled agent in the space before the routine that names it.
    const editor = await withSpaceDb(ctx, (tdb) =>
      createAgent(tdb, {
        name: "Iris",
        slug: "iris",
        harness: "fake",
        sourcePlugin: "research",
        sourceKey: KEYS.agent,
      }),
    );

    await host.kernel.enable(space.id, "research");
    await automations.idle();
    // The tools are invocable the way the engine's Tools service would offer them, with the plugin's secrets.
    for (const r of host.registry.tools().filter((t) => t.pluginId === "research"))
      host.fakes.tools.add(r.value, { secrets: host.secrets("research") });

    const [installed] = await automations.list(space);
    expect(installed).toBeDefined();
    expect(installed!.automation).toMatchObject({
      enabled: false,
      sourcePlugin: "research",
      sourceKey: KEYS.digest,
    });
    expect(installed!.issues).toEqual([]);
    expect(installed!.automation.requiresPlugins).toEqual(["research"]);
    const graph = installed!.automation.graph as {
      nodes: { id: string; config: Record<string, unknown> }[];
    };
    expect(graph.nodes.find((n) => n.id === "editor")!.config.agentId).toBe(editor.id);

    const id = installed!.automation.id;
    const on = await automations.update(space, id, { enabled: true });
    expect(on).toMatchObject({ armed: true, triggerSummary: "Every day at 07:00" });
    expect(on.nextRunAt?.toISOString()).toBe("2031-03-03T10:00:00.000Z");

    // The editor: reads the stories, then answers with a digest.
    host.fakes.runs.respond(() => null);
    at = new Date("2031-03-03T10:00:05.000Z");
    await automations.tick();
    await automations.idle();

    const [run] = await automations.listRuns(space, id);
    expect(run).toBeDefined();
    expect(host.fakes.runs.started).toHaveLength(1);
    const started = host.fakes.runs.started[0]!;
    expect(started.input.agentId).toBe(editor.id);
    expect(started.input.prompt).toMatch(/research_stories/);

    const stories = await host.fakes.tools.invoke(space, {
      tool: "research_stories",
      input: { limit: 5 },
      origin: { kind: "owner", userId: "owner" },
      grants: { tools: ["research_stories"], credentials: "plugin_slots" },
    });
    expect(stories.status).toBe("ok");
    const list = (
      stories as { output: { stories: { headline: string; outlets: number; dossier: unknown }[] } }
    ).output.stories;
    expect(list.length).toBeGreaterThan(0);
    const lead = list[0]!;
    expect(lead.headline).toMatch(/Lantern/);
    expect(lead.dossier).not.toBeNull();
    const text = `# Research digest, 2031-03-03\n\n**${lead.headline}** (${lead.outlets} outlets)`;
    host.fakes.runs.finish(started.run.runId, { summary: text, costMicrousd: 50_000 });
    await automations.idle();

    const detail = (await automations.getRun(space, run!.id))!;
    expect(detail.run.status).toBe("succeeded");
    const steps = Object.fromEntries(detail.nodes.map((n) => [n.nodeId, n]));
    for (const s of [
      "collect",
      "enrich",
      "cluster",
      "corroborate",
      "score",
      "dossier",
      "editor",
      "post",
    ])
      expect(steps[s]!.status, s).toBe("succeeded");
    const runId = (steps.collect!.output as { researchRunId: number }).researchRunId;
    for (const s of ["enrich", "cluster", "corroborate", "score", "dossier"])
      expect((steps[s]!.output as { researchRunId: number }).researchRunId).toBe(runId);
    expect((steps.dossier!.output as { counts: Record<string, number> }).counts.dossiers).toBe(1);

    // The digest is in the routine's own thread, nowhere else.
    const thread = await host.fakes.sessions.routineThread(space, id);
    const posts = host.fakes.sessions.messages;
    expect(posts.every((m) => m.sessionId === thread.sessionId)).toBe(true);
    expect(posts.at(-1)!.msg.text).toBe(text);

    // What it cost: the paid stage calls plus the agent run, all in whole micro-USD.
    const stageCost = ["collect", "enrich", "cluster", "corroborate", "score", "dossier"].reduce(
      (sum, s) => sum + (steps[s]!.output as { costMicrousd: number }).costMicrousd,
      0,
    );
    expect(stageCost).toBeGreaterThan(0);
    expect(detail.run.costMicrousd).toBe(stageCost + 50_000);
  });
});
