// The skills contract, live: the composed server with the kernel's fake harness as `claude`,
// driven by the web app's own client (`apps/web/src/api/skills.ts` and, for giving a skill to an
// agent, `agents.ts`), every answer parsed with the shared schemas. The journey reads what the
// engine asked the harness for (`fake.runs`) and renders it the way `plugin-claude` writes it.
import { skillDirName, skillMarkdown } from "@polvo/plugin-claude";
import { agentSchema, marketEntrySchema, skillDraftResult, skillSchema } from "@polvo/shared";
import type { AgentCreateInput, AgentPatch, SkillCreateInput, SkillPatch } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { SKIP_MESSAGE, dbReachable, finished, send, threadOf, until } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface SkillsClient {
  listSkills(): Promise<unknown[]>;
  getSkill(id: string): Promise<unknown>;
  createSkill(body: SkillCreateInput): Promise<unknown>;
  updateSkill(id: string, body: SkillPatch): Promise<unknown>;
  deleteSkill(id: string): Promise<void>;
  draftSkill(body: unknown): Promise<unknown>;
}
interface AgentsClient {
  createAgent(body: AgentCreateInput): Promise<unknown>;
  updateAgent(id: string, body: AgentPatch): Promise<unknown>;
  getAgent(id: string): Promise<unknown>;
  deleteAgent(id: string): Promise<void>;
}
interface MarketClient {
  listMarket(): Promise<unknown[]>;
  installMarketEntry(id: string): Promise<unknown>;
}
interface SkillsLib {
  listingOf(skill: unknown, market: unknown[]): { id: string } | null;
  updateFor(skill: unknown, market: unknown[]): unknown;
}

const skill = (v: unknown) => skillSchema.parse(v);

describe.skipIf(!reachable)("skills contract (web client against the composed server, fake harness)", () => {
  let m: Manage;
  let web: SkillsClient;
  let agents: AgentsClient;
  let skillId: string;
  let agentId: string;

  beforeAll(async () => {
    m = await startManage({ mode: "fake" });
    web = await m.web<SkillsClient>("api/skills.ts");
    agents = await m.web<AgentsClient>("api/agents.ts");
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("createSkill: name, when to use it, the page", async () => {
    const s = skill(
      await web.createSkill({
        name: "weekly-report",
        description: "Use this when you are asked for the weekly report.",
        body: "# Weekly report\n\nThree bullets, then risks. MARKER-SKILL-9\n",
      }),
    );
    expect(s).toMatchObject({ name: "weekly-report", isBundled: false, bundledVersion: null, editedSinceInstall: false });
    skillId = s.id;
  });

  it("createSkill: a taken name is 409 conflict; a bad name is 400", async () => {
    const taken = await refusal(web.createSkill({ name: "weekly-report", description: "x" }));
    expect(taken.status).toBe(409);
    const bad = await refusal(web.createSkill({ name: "Weekly Report", description: "x" }));
    expect(bad.status).toBe(400);
  });

  it("listSkills and getSkill", async () => {
    const list = z.array(skillSchema).parse(await web.listSkills());
    expect(list.map((s) => s.id)).toContain(skillId);
    expect(skill(await web.getSkill(skillId)).name).toBe("weekly-report");
  });

  it("updateSkill: the page changes", async () => {
    const s = skill(await web.updateSkill(skillId, { body: "# Weekly report\n\nFour bullets, then risks. MARKER-SKILL-10\n" }));
    expect(s.body).toContain("MARKER-SKILL-10");
  });

  it("draftSkill: 503 not_configured without a key", async () => {
    const err = await refusal(web.draftSkill({ purpose: "Write the weekly report" }));
    expect(err.status).toBe(503);
    expect(err.code).toBe("not_configured");
    expect(skillDraftResult.safeParse({ name: "a", description: "b", body: "c", summary: "d" }).success).toBe(true);
  });

  it("journey: give the skill to an agent, send it a message; the run gets the skill and the instructions", async () => {
    const a = agentSchema.parse(
      await agents.createAgent({ name: "Reporter", job: "Writes the weekly report", instructions: "You are Reporter. MARKER-AGENT-3" }),
    );
    agentId = a.id;
    // Attach, as the skill page's "who has it" switch does.
    expect(agentSchema.parse(await agents.updateAgent(a.id, { skills: [skillId] })).skills).toEqual([skillId]);
    const threadId = await threadOf(m.c, a.id);
    const { runId } = await send(m.c, threadId, "The weekly report, please.");
    expect((await finished(m.c, runId)).status).toBe("succeeded");

    const req = await until(() => m.fake!.runs.find((r) => r.instructions.includes("MARKER-AGENT-3")), "the run request");
    expect(req.skills).toHaveLength(1);
    expect(req.skills[0]).toMatchObject({ name: "weekly-report", description: "Use this when you are asked for the weekly report." });
    // Exactly what the Claude plugin writes to `claude-plugin/skills/weekly-report/SKILL.md`.
    const md = skillMarkdown(req.skills[0]!, skillDirName(req.skills[0]!.name));
    expect(md).toContain("name: weekly-report");
    expect(md).toContain("MARKER-SKILL-10");
  });

  it("detach: the next run has no skill", async () => {
    expect(agentSchema.parse(await agents.updateAgent(agentId, { skills: [] })).skills).toEqual([]);
    const threadId = await threadOf(m.c, agentId);
    const before = m.fake!.runs.length;
    const { runId } = await send(m.c, threadId, "Again, without the skill.");
    await finished(m.c, runId);
    const req = m.fake!.runs.slice(before).find((r) => r.instructions.includes("MARKER-AGENT-3"))!;
    expect(req.skills).toEqual([]);
  });

  it("deleteAgent: refused while the agent is working", async () => {
    const threadId = await threadOf(m.c, agentId);
    m.fake!.script([{ hang: true }]);
    const { runId } = await send(m.c, threadId, "Take your time.");
    await until(async () => (await m.c.get<{ status: string }>(`/api/runs/${runId}`)).json.status === "running", "the run to start");
    const err = await refusal(agents.deleteAgent(agentId));
    expect(err.status).toBe(409);
    expect(err.message).toMatch(/working right now/);
    await m.c.post(`/api/runs/${runId}/cancel`, {});
    await finished(m.c, runId);
  });

  it("marketplace skills: the screen finds the listing and whether it is newer (skills/lib.ts)", async () => {
    const market = await m.web<MarketClient>("api/market.ts");
    const lib = await m.web<SkillsLib>("routes/skills/lib.ts");
    const entries = z.array(marketEntrySchema).parse(await market.listMarket());
    const first = entries.find((e) => e.kind === "skill")!;
    await market.installMarketEntry(first.id);
    const mine = z.array(skillSchema).parse(await web.listSkills()).find((s) => s.isBundled)!;
    expect(mine.bundledVersion).toBe(first.version);
    const after = z.array(marketEntrySchema).parse(await market.listMarket());
    expect(lib.listingOf(mine, after)?.id).toBe(first.id);
    expect(lib.updateFor(mine, after)).toBeNull();
    // Edited: the source hash differs from the content hash.
    const edited = skill(await web.updateSkill(mine.id, { body: `${mine.body}\nMine.` }));
    expect(edited.editedSinceInstall).toBe(true);
    expect(z.array(marketEntrySchema).parse(await market.listMarket()).find((e) => e.id === first.id)?.edited).toBe(true);
  });

  it("deleteSkill: gone, and taken off the agents that had it", async () => {
    await agents.updateAgent(agentId, { skills: [skillId] });
    await web.deleteSkill(skillId);
    expect((await refusal(web.getSkill(skillId))).status).toBe(404);
    expect(agentSchema.parse(await agents.getAgent(agentId)).skills).toEqual([]);
  });
});
