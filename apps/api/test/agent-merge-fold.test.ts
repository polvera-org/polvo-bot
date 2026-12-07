// An agent merge's moves (#260, parent #242): `foldAgent` moves the merged agent B's skills, team
// lines, routine steps and main-agent role to the kept agent A and retires B; `unfoldAgent` puts
// them back from the `FoldRecord`. Each step is safe to run again.
import { automationHash } from "@polvo/automations";
import {
  createSkill,
  fireAutomation,
  getAgent,
  getAutomation,
  getMainAgent,
  listAgentSkills,
  listAgentThreads,
  setAutomationEnabled,
  updateAutomation,
  withAgents,
} from "@polvo/db";
import { readWorkStatus, workStatusInput } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FOLD_STEPS, UNFOLD_STEPS, foldAgent, planFold, unfoldAgent } from "../src/agent-merge/fold.js";
import type { FoldDeps, FoldRecord } from "../src/agent-merge/fold.js";
import { createMarket } from "../src/market/service.js";
import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

type Graph = { nodes: { id: string; type: string; config: Record<string, unknown> }[]; edges: unknown[] };

describe.skipIf(!reachable)("agent merge: fold and unfold", () => {
  let w: World;
  let cookie: string;
  let spaceId: string;
  let space: SpaceRef;
  let f: FoldDeps;
  const deleted: string[] = [];

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    spaceId = s.spaceId;
    space = await w.spaceRef(spaceId);
    f = { deps: w.deps, market: createMarket(w.deps) };
    w.kernel.events.on("agent.deleted", (e) => {
      deleted.push(e.agentId);
    });
  });
  afterAll(async () => {
    await w?.close();
  });

  const call = async <T>(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<T> => {
    const r = await w.call(method, url, { cookie, space: spaceId, ...(body !== undefined ? { body } : {}) });
    expect(r.statusCode, `${method} ${url}: ${r.body}`).toBeLessThan(300);
    return (r.body ? r.json() : undefined) as T;
  };
  const newAgent = async (name: string, o: Record<string, unknown> = {}) =>
    (await call<{ id: string }>("POST", "/api/agents", { name, harness: "fake", model: "fake-1", ...o })).id;
  const draw = (fromAgentId: string, toAgentId: string) => call("POST", "/api/team/edges", { fromAgentId, toAgentId });
  const skillsOf = async (id: string) => (await listAgentSkills(space, id)).map((s) => s.id);
  const lines = async () =>
    (await withAgents(space, (tx) => tx.liveEdges())).map((e) => `${e.fromAgentId}>${e.toAgentId}`).sort();
  const chatsOf = async (agentId: string) => ({
    live: (await listAgentThreads(space, agentId, { children: true, limit: 500 })).map((t) => t.id).sort(),
    archived: (await listAgentThreads(space, agentId, { archived: true, children: true, limit: 500 })).map((t) => t.id).sort(),
  });
  const routine = async (id: string) => {
    const a = (await getAutomation(space, id))!;
    const view = (await w.automations.get(space, id))!;
    return { graph: a.graph as Graph, edited: view.source?.edited ?? null, enabled: a.enabled };
  };
  /** Rewrites a routine so its step `nodeId` asks `agentId` by id, as an unedited copy. */
  const bindTo = async (automationId: string, nodeId: string, agentId: string) => {
    const a = (await getAutomation(space, automationId))!;
    const g = a.graph as Graph;
    const graph = { ...g, nodes: g.nodes.map((n) => (n.id === nodeId ? { ...n, config: { ...n.config, agentId } } : n)) };
    const hash = automationHash({ name: a.name, description: a.description, graph });
    await updateAutomation(space, automationId, { graph, contentHash: hash, ...(a.sourceHash ? { sourceHash: hash } : {}) });
  };
  const leadOf = async (automationId: string, key: string) => {
    const fired = await fireAutomation(space, { automationId, triggerType: "core.manual", triggerKey: key });
    const status = await readWorkStatus(
      { readNote: (s, name) => w.engine.memory.sharedNote(s, name) },
      space,
      workStatusInput.parse({ fromHour: 0, toHour: 24, requireLead: true }),
      { exceptRunId: null, asker: { automationRunId: fired!.run.id } },
    );
    return status.lead;
  };

  it("folds a bundled main agent into a hand-made lead, then unfolds it", async () => {
    // B: the bundled lead a routine install adds to a space with no main agent.
    const added = await call<{ added: { kind: string; entryId: string; id: string }[] }>("POST", `/api/market/${encodeURIComponent("core/hourly-work-loop")}/install`);
    const b = added.added.find((x) => x.kind === "agent" && x.entryId === "core/lead")!.id;
    const loop = added.added.find((x) => x.kind === "automation")!.id;
    expect((await getMainAgent(space))?.id).toBe(b);
    // A: made by hand, can lead, has no skill. T: a teammate of B's.
    const a = await newAgent("Chief", { job: "Runs the team", canLead: true });
    const t = await newAgent("Mate");
    await draw(b, t);
    // The Work loop bound to B by id, unedited, switched on (as a copy from before #241 is).
    await bindTo(loop, "loop", b);
    await setAutomationEnabled(space, loop, true);
    expect(await routine(loop)).toMatchObject({ edited: false, enabled: true });
    await w.engine.threads.open(space, b);
    const aChats = await chatsOf(a);
    const bChats = await chatsOf(b);
    expect(aChats.live.length).toBeGreaterThan(0);
    expect(bChats.live.length).toBeGreaterThan(0);
    const aSkills = await skillsOf(a);
    const bSkills = await skillsOf(b);
    expect(aSkills).toEqual([]);
    expect(bSkills.length).toBeGreaterThan(0);
    const linesBefore = await lines();
    expect(await leadOf(loop, "before")).toBe("can_lead");

    const record = await planFold(f, space, { keepAgentId: a, fromAgentId: b });
    // Ids only, plain JSON; nothing changed yet.
    expect(JSON.parse(JSON.stringify(record))).toEqual(record);
    expect(record).toEqual({
      keepAgentId: a,
      fromAgentId: b,
      keepSkillIds: [],
      from: { skillIds: bSkills, credentialIds: [], defaultWorkspaceId: null, extraWorkspaceIds: [] },
      fromLines: [{ fromAgentId: b, toAgentId: t }],
      addedLines: [{ fromAgentId: a, toAgentId: t }],
      steps: [{ automationId: loop, nodeIds: ["loop"] }],
      mainAgent: { agentId: b, keepCouldLead: true },
      chatIds: bChats.live,
    } satisfies FoldRecord);
    expect(await lines()).toEqual(linesBefore);
    expect((await getMainAgent(space))?.id).toBe(b);

    await foldAgent(f, space, record);
    expect((await getMainAgent(space))?.id).toBe(a);
    const folded = await routine(loop);
    expect(folded.graph.nodes.find((n) => n.id === "loop")!.config.agentId).toBe(a);
    expect(folded).toMatchObject({ edited: false, enabled: true });
    expect(await skillsOf(a)).toEqual(expect.arrayContaining(bSkills));
    expect(await lines()).toEqual([`${a}>${t}`]);
    expect((await getAgent(space, b))!.deletedAt).not.toBeNull();
    expect(deleted).toContain(b);
    expect(await chatsOf(b)).toEqual({ live: [], archived: bChats.live });
    expect(await chatsOf(a)).toEqual(aChats);
    // The Work loop's gate reads A now, and A can lead.
    expect(await leadOf(loop, "folded")).toBe("can_lead");

    await unfoldAgent(f, space, record);
    expect((await getAgent(space, b))!.deletedAt).toBeNull();
    expect(await skillsOf(b)).toEqual(bSkills);
    expect(await chatsOf(b)).toEqual(bChats);
    expect((await getMainAgent(space))?.id).toBe(b);
    const back = await routine(loop);
    expect(back.graph.nodes.find((n) => n.id === "loop")!.config.agentId).toBe(b);
    expect(back).toMatchObject({ edited: false, enabled: true });
    expect(await skillsOf(a)).toEqual(aSkills);
    expect(await lines()).toEqual(linesBefore);
    expect(await chatsOf(a)).toEqual(aChats);
    expect(await leadOf(loop, "unfolded")).toBe("can_lead");
  });

  /**
   * A fresh scene: B the main agent with a skill A lacks, a line to a teammate T and one from a
   * teammate U, a chat, and a hand-made routine that asks it by id.
   */
  async function scene(tag: string) {
    const b = await newAgent(`Bee ${tag}`, { canLead: true });
    const a = await newAgent(`Ann ${tag}`);
    const t = await newAgent(`Tee ${tag}`);
    const u = await newAgent(`You ${tag}`);
    const skill = await createSkill(space, { name: `bee-skill-${tag}`, description: "Only B has it" });
    await call("PATCH", `/api/agents/${b}`, { skills: [skill.id] });
    await call("POST", `/api/agents/${b}/main`);
    await draw(b, t);
    await draw(u, b);
    const view = await w.automations.create(space, {
      name: `Asks B ${tag}`,
      graph: {
        nodes: [
          { id: "go", type: "core.manual", config: {}, position: { x: 0, y: 0 } },
          { id: "ask", type: "core.prompt_agent", config: { agentId: b, prompt: "Go" }, position: { x: 0, y: 100 } },
        ],
        edges: [{ id: "e1", source: "go", target: "ask" }],
      },
      enabled: true,
    });
    return { tag, a, b, t, u, routineId: view.automation.id };
  }
  type Scene = Awaited<ReturnType<typeof scene>>;

  /** What a fold and an unfold change, with the scene's ids as their roles. */
  async function stateOf(s: Scene) {
    const role = (id: string | null | undefined) =>
      (Object.entries({ A: s.a, B: s.b, T: s.t, U: s.u }).find(([, v]) => v === id)?.[0] ?? (id ? "other" : null));
    const ours = (k: string) => k.split(">").every((id) => role(id) !== "other");
    const r = await routine(s.routineId);
    const agentState = async (id: string) => {
      const row = (await getAgent(space, id))!;
      return {
        deleted: row.deletedAt !== null,
        canLead: row.canLead,
        skills: (await listAgentSkills(space, id)).map((x) => (x.name === `bee-skill-${s.tag}` ? "B's own" : x.name)).sort(),
        chats: await chatsOf(id).then((c) => ({ live: c.live.length, archived: c.archived.length })),
      };
    };
    return {
      main: role((await getMainAgent(space))?.id),
      lines: (await lines()).filter(ours).map((k) => k.split(">").map(role).join(">")).sort(),
      step: role(r.graph.nodes.find((n) => n.id === "ask")!.config.agentId as string),
      routine: { edited: r.edited, enabled: r.enabled },
      A: await agentState(s.a),
      B: await agentState(s.b),
    };
  }

  it("a fold stopped after each step and run again ends as one that ran through; the same for an unfold", async () => {
    const straight = await scene("s");
    const before = await stateOf(straight);
    expect(before).toMatchObject({ main: "B", lines: ["B>T", "U>B"], step: "B", routine: { edited: null, enabled: true } });
    const record = await planFold(f, space, { keepAgentId: straight.a, fromAgentId: straight.b });
    await foldAgent(f, space, record);
    const folded = await stateOf(straight);
    expect(folded).toMatchObject({ main: "A", lines: ["A>T", "U>A"], step: "A", B: { deleted: true } });
    // Run again with the same record: nothing more changes.
    await foldAgent(f, space, record);
    expect(await stateOf(straight)).toEqual(folded);
    await unfoldAgent(f, space, record);
    const unfolded = await stateOf(straight);
    expect(unfolded).toEqual(before);
    await unfoldAgent(f, space, record);
    expect(await stateOf(straight)).toEqual(before);

    for (let k = 1; k < FOLD_STEPS.length; k++) {
      const s = await scene(`f${k}`);
      const r = await planFold(f, space, { keepAgentId: s.a, fromAgentId: s.b });
      for (const step of FOLD_STEPS.slice(0, k)) await step(f, space, r);
      await foldAgent(f, space, r);
      expect(await stateOf(s), `fold stopped after step ${k}`).toEqual(folded);
    }
    for (let k = 1; k < UNFOLD_STEPS.length; k++) {
      const s = await scene(`u${k}`);
      const r = await planFold(f, space, { keepAgentId: s.a, fromAgentId: s.b });
      await foldAgent(f, space, r);
      for (const step of UNFOLD_STEPS.slice(0, k)) await step(f, space, r);
      await unfoldAgent(f, space, r);
      expect(await stateOf(s), `unfold stopped after step ${k}`).toEqual(before);
    }
  });

  it("a line that would join A to itself, or a second copy of a line A has, is not drawn", async () => {
    const a = await newAgent("Solo");
    const b = await newAgent("Twin");
    const t = await newAgent("Third");
    await draw(a, b);
    await draw(a, t);
    await draw(b, t);
    const before = await lines();
    const record = await planFold(f, space, { keepAgentId: a, fromAgentId: b });
    expect(record.addedLines).toEqual([]);
    expect(record.fromLines).toHaveLength(2);
    await foldAgent(f, space, record);
    expect((await lines()).filter((k) => k.includes(a) || k.includes(b))).toEqual([`${a}>${t}`]);
    await unfoldAgent(f, space, record);
    expect(await lines()).toEqual(before);
  });

  it("unfold is refused, with nothing changed, while a live agent has B's slug", async () => {
    const s = await scene("slug");
    const record = await planFold(f, space, { keepAgentId: s.a, fromAgentId: s.b });
    await foldAgent(f, space, record);
    const folded = await stateOf(s);
    // A new agent named as B was takes its slug.
    const taker = await newAgent("Bee slug");
    const r = await unfoldAgent(f, space, record).then(
      () => null,
      (e: unknown) => e as { statusCode?: number; code?: string; message: string; details?: unknown },
    );
    expect(r?.message).toMatch(/taken .+ place/);
    expect(await stateOf(s)).toEqual(folded);
    // Once that agent is gone, the undo goes through.
    await call("DELETE", `/api/agents/${taker}`);
    await unfoldAgent(f, space, record);
    expect(await stateOf(s)).toMatchObject({ main: "B", step: "B", B: { deleted: false } });
  });

  it("a plan is refused for one agent twice, a deleted agent, and a main agent whose place A cannot take", async () => {
    const a = await newAgent("Keeper", { directChat: false });
    const b = await newAgent("Leaver", { canLead: true });
    const refused = (o: { keepAgentId: string; fromAgentId: string }) =>
      planFold(f, space, o).then(
        () => "planned",
        (e: unknown) => (e as Error).message,
      );
    expect(await refused({ keepAgentId: a, fromAgentId: a })).toMatch(/itself/);
    await call("POST", `/api/agents/${b}/main`);
    expect(await refused({ keepAgentId: a, fromAgentId: b })).toMatch(/turn on direct chat for Keeper/);
    const gone = await newAgent("Gone");
    await call("DELETE", `/api/agents/${gone}`);
    expect(await refused({ keepAgentId: b, fromAgentId: gone })).toMatch(/agent/i);
    expect((await getMainAgent(space))?.id).toBe(b);
  });
});
