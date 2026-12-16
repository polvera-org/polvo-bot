// The agent profile contract, live: `apps/web/src/api/agentProfile.ts` against the composed
// server (fake harness). The profile's facts come joined from the real tables; pausing really
// stops new work: a chat message, and work handed over by another agent, are both refused with
// the reason, and resuming lets work in again.
import { schemaNameForSpace } from "@polvo/db";
import { countRows, updateRows } from "@polvo/db/testing";
import { definePlugin, defineTool } from "@polvo/kernel";
import type { Plugin } from "@polvo/kernel";
import { fakeScripts } from "@polvo/kernel/testing";
import { agentEditorOptions, agentProfileSchema, agentSchema, agentSkillSchema, agentStatusSchema, skillSchema, spaceSchema } from "@polvo/shared";
import type { AgentCreateInput, AgentPatch, AgentPauseInput } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { SKIP_MESSAGE, dbReachable, finished, send, threadOf } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface ProfileClient {
  getAgentProfile(id: string): Promise<unknown>;
  listAgentStatus(): Promise<unknown[]>;
  listAgentSkills(id: string): Promise<unknown[]>;
  setAgentPaused(id: string, body: AgentPauseInput): Promise<unknown>;
}
interface AgentsClient {
  createAgent(body: AgentCreateInput): Promise<unknown>;
  getAgent(id: string): Promise<unknown>;
  updateAgent(id: string, body: AgentPatch): Promise<unknown>;
}

/** A plugin with one tool an agent opts into (the composed server's own tools are all every agent's). */
function noteKit(): Plugin {
  return definePlugin({
    manifest: {
      id: "notekit",
      name: "Note kit",
      version: "1.0.0",
      apiVersion: 1,
      summary: "Reads a note.",
      description: "For the agent profile contract test.",
      provides: ["tool_provider"],
      defaultEnabled: true,
    },
    enable(ctx) {
      ctx.register.tool(
        defineTool({
          name: "notekit_read",
          title: "Read a note",
          description: "Returns a note's text.",
          input: z.object({ name: z.string() }),
          output: z.object({ text: z.string() }),
          effect: "read",
          execute: () => Promise.resolve({ output: { text: "" } }),
        }),
      );
    },
  });
}

describe.skipIf(!reachable)("agent profile contract (web client against the composed server)", () => {
  let m: Manage;
  let web: ProfileClient;
  let agents: AgentsClient;
  let ada: string;
  let bea: string;
  const profile = async (id: string) => agentProfileSchema.parse(await web.getAgentProfile(id));
  const space = () => ({ id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) });

  beforeAll(async () => {
    m = await startManage({ mode: "fake", extraPlugins: [noteKit()] });
    web = await m.web<ProfileClient>("api/agentProfile.ts");
    agents = await m.web<AgentsClient>("api/agents.ts");
    ada = agentSchema.parse(await agents.createAgent({ name: "Ada", job: "Leads the work", harness: "claude", canLead: true })).id;
    bea = agentSchema.parse(await agents.createAgent({ name: "Bea", job: "Looks things up", avatarSeed: "bea-1" })).id;
    expect((await m.c.post("/api/team/edges", { fromAgentId: ada, toAgentId: bea })).status).toBe(201);
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("getAgentProfile: the facts, joined; helpers both ways; where it came from", async () => {
    const p = await profile(ada);
    expect(p).toMatchObject({
      agentId: ada,
      paused: false,
      readiness: { status: "ready", reason: null },
      access: { workspace: null, logins: [] },
      thinksWith: { harness: "claude", harnessName: "Claude Code", model: null, modelName: null },
      source: { kind: "yours", entryId: null, edited: false, updateAvailable: false },
      recentWork: [],
    });
    // A tool of a plugin that is on, by its own title; one whose plugin is gone, in plain words.
    const options = agentEditorOptions.parse((await m.c.get("/api/agent-editor/options")).json);
    const tool = options.tools.find((t) => t.id === "notekit_read" && !t.alwaysOn)!;
    await agents.updateAgent(ada, { allowedTools: [tool.id, "gone_tool"] });
    // Then the tools every agent has, unlisted: web search and web questions, which never ask first.
    expect((await profile(ada)).access.tools).toEqual([
      { id: tool.id, label: tool.label, does: tool.label.charAt(0).toLowerCase() + tool.label.slice(1), asksFirst: expect.any(Boolean) },
      { id: "gone_tool", label: "gone tool", does: "use gone tool", asksFirst: true },
      { id: "search_web", label: "Search the web", does: "search the web", asksFirst: false },
      { id: "ask_web", label: "Ask the web", does: "ask the web", asksFirst: false },
    ]);
    expect(p.canAsk).toEqual([{ id: bea, name: "Bea", job: "Looks things up", avatarSeed: "bea-1" }]);
    expect((await profile(bea)).askedBy.map((x) => x.id)).toEqual([ada]);
    // No program of its own: polvo picks, and the profile says nothing about one.
    expect((await profile(bea)).thinksWith).toBeNull();
  });

  // #329: the helpers are drawn from the seed the agent's own DTO sends, never its name or Polvo.
  it("people: one with no seed of its own, or a blank one, comes with its slug, as the agent itself does", async () => {
    const { slug } = agentSchema.parse(await agents.getAgent(bea));
    // rows saved before seeds were validated: none, or a blank one
    for (const seed of [null, "  "]) {
      await updateRows(space(), "agents", { id: bea }, { avatar_seed: seed });
      expect(agentSchema.parse(await agents.getAgent(bea)).avatarSeed).toBe(slug);
      expect((await profile(ada)).canAsk).toEqual([{ id: bea, name: "Bea", job: "Looks things up", avatarSeed: slug }]);
    }
    await agents.updateAgent(bea, { avatarSeed: "bea-1" });
  });

  it("spend: this week against the space's per-agent limit, then its own", async () => {
    expect((await profile(ada)).spend).toMatchObject({ weekUsd: 0, limitUsd: 60, limitFrom: "space", estimated: false });
    await agents.updateAgent(ada, { weeklyLimitUsd: 3 });
    expect((await profile(ada)).spend).toMatchObject({ limitUsd: 3, limitFrom: "agent" });
  });

  it("recentWork: what it did, newest first, in its own words", async () => {
    const { runId } = await send(m.c, await threadOf(m.c, ada), "Outline for lesson 4\nwith the diagrams");
    await finished(m.c, runId);
    const p = await profile(ada);
    expect(p.recentWork[0]).toMatchObject({ id: runId, title: "Outline for lesson 4", outcome: "done" });
    expect(p.spend.weekUsd).toBeGreaterThan(0);
  });

  it("listAgentStatus: one per agent", async () => {
    const all = z.array(agentStatusSchema).parse(await web.listAgentStatus());
    expect(all.map((s) => s.agentId).sort()).toEqual([ada, bea].sort());
    expect(all.every((s) => s.readiness.status === "ready" && !s.paused)).toBe(true);
  });

  it("setAgentPaused: a paused agent refuses a chat message with the reason; resumed, it takes work", async () => {
    const s = agentStatusSchema.parse(await web.setAgentPaused(ada, { paused: true }));
    expect(s).toMatchObject({ agentId: ada, paused: true, readiness: { status: "paused" } });
    expect((await profile(ada)).readiness.reason).toMatch(/resume/);
    expect(z.array(agentStatusSchema).parse(await web.listAgentStatus()).find((x) => x.agentId === ada)!.paused).toBe(true);

    const thread = await threadOf(m.c, ada);
    const r = await m.c.post<{ error: { code: string; message: string; details: unknown } }>(`/api/threads/${thread}/messages`, { text: "Anything?" });
    expect(r.status).toBe(409);
    expect(r.json.error.message).toBe("Ada is paused, so it takes no new work. Resume it on its page first.");
    expect(r.json.error.details).toMatchObject({ reason: "paused" });

    expect(agentStatusSchema.parse(await web.setAgentPaused(ada, { paused: false })).readiness.status).toBe("ready");
    const { runId } = await send(m.c, thread, "Now?");
    await finished(m.c, runId);
  });

  it("a paused helper refuses work handed to it; the asking agent is told why", async () => {
    await web.setAgentPaused(bea, { paused: true });
    m.fake!.script(fakeScripts.appTool("spawn", { agent: "Bea", task: "Look into it.", title: "Look", folder: "none" }));
    const before = m.fake!.toolResults.length;
    const { runId } = await send(m.c, await threadOf(m.c, ada), "Ask Bea to look into it.");
    await finished(m.c, runId);
    const result = m.fake!.toolResults[before]!;
    expect(JSON.stringify(result.payload)).toMatch(/paused/);
    expect(await countRows(space(), "runs", { agent_id: bea })).toBe(0);
    await web.setAgentPaused(bea, { paused: false });
  });

  it("readiness: a program switched off blocks it, with where to fix it", async () => {
    // Off first: an agent working without asking is never moved to a harness that cannot.
    await agents.updateAgent(bea, { harness: "cursor", autonomy: false });
    expect((await profile(bea)).readiness).toEqual({
      status: "blocked",
      reason: "Its program, cursor, is switched off.",
      fixLabel: "Open cursor",
      fixTo: "/plugins/cursor",
    });
  });

  it("listAgentSkills: its own skills, in its order, name and description only", async () => {
    expect(await web.listAgentSkills(bea)).toEqual([]);
    const mk = async (name: string, description: string) =>
      skillSchema.parse((await m.c.post("/api/skills", { name, description, body: "# Steps" })).json).id;
    const review = await mk("review-pr", "Review a pull request");
    const plan = await mk("plan-week", "Plan the week");
    await mk("not-hers", "Attached to nobody");
    await agents.updateAgent(bea, { skills: [review, plan] });
    const got = z.array(agentSkillSchema).parse(await web.listAgentSkills(bea));
    expect(got).toEqual([
      { name: "review-pr", description: "Review a pull request" },
      { name: "plan-week", description: "Plan the week" },
    ]);
    // Only the two fields: the body stays on the server.
    expect(Object.keys((await web.listAgentSkills(bea))[0] as object).sort()).toEqual(["description", "name"]);
  });

  it("404 for an unknown agent and for another space's", async () => {
    expect((await refusal(web.getAgentProfile("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
    const other = spaceSchema.parse((await m.c.post("/api/spaces", { name: "Other" })).json);
    const there = await m.c.call<{ id: string }>("POST", "/api/agents", { name: "Zed", job: "Elsewhere" }, { "x-space-id": other.id });
    expect(there.status).toBe(201);
    expect((await refusal(web.getAgentProfile(there.json.id))).status).toBe(404);
    expect((await refusal(web.setAgentPaused(there.json.id, { paused: true }))).status).toBe(404);
    expect((await refusal(web.listAgentSkills(there.json.id))).status).toBe(404);
    expect((await refusal(web.listAgentSkills("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
  });
});
