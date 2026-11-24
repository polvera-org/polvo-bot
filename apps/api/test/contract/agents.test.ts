// The agents contract, live: the composed server with the real Claude and Cursor plugins on
// stand-in binaries, driven by the web app's own client (`apps/web/src/api/agents.ts`), every
// answer parsed with the shared schemas. Ends with the owner's journey: a skill, an agent with it,
// a message, and what the Claude plugin really handed the CLI.
import { getPool } from "@polvo/db";
import { agentEditorOptions, agentHelpResult, agentSchema, skillSchema, threadSchema } from "@polvo/shared";
import type { AgentCreateInput, AgentPatch, SkillCreateInput } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { SKIP_MESSAGE, dbReachable, finished, send, threadOf, until } from "../e2e/support/stack.js";
import { refusal, startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface AgentsClient {
  listAgents(): Promise<unknown[]>;
  getAgent(id: string): Promise<unknown>;
  createAgent(body: AgentCreateInput): Promise<unknown>;
  updateAgent(id: string, body: AgentPatch): Promise<unknown>;
  deleteAgent(id: string): Promise<void>;
  draftAgentInstructions(body: unknown): Promise<unknown>;
  reviseAgentInstructions(body: unknown): Promise<unknown>;
  getAgentEditorOptions(): Promise<unknown>;
}
interface SkillsClient {
  createSkill(body: SkillCreateInput): Promise<unknown>;
}

const agent = (v: unknown) => agentSchema.parse(v);

describe.skipIf(!reachable)("agents contract (web client against the composed server, real Claude plugin)", () => {
  let m: Manage;
  let web: AgentsClient;
  let skills: SkillsClient;

  beforeAll(async () => {
    m = await startManage({ mode: "real" });
    web = await m.web<AgentsClient>("api/agents.ts");
    skills = await m.web<SkillsClient>("api/skills.ts");
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("getAgentEditorOptions: tools in plain words, and the programs as this machine has them", async () => {
    const o = agentEditorOptions.parse(await web.getAgentEditorOptions());
    expect(o.tools.length).toBeGreaterThan(0);
    for (const t of o.tools) expect(t.label).not.toBe("");
    const claude = o.programs.find((p) => p.id === "claude")!;
    expect(claude).toMatchObject({ enabled: true, ready: true, reason: null });
    expect(claude.models.length).toBeGreaterThan(0);
    // Cursor is off by default; when it is on, the stand-in is installed but not signed in.
    expect(o.programs.find((p) => p.id === "cursor")).toMatchObject({ enabled: false, ready: false });
  });

  it("createAgent: name and job only; the look and the style are stored and answered", async () => {
    const a = agent(
      await web.createAgent({ name: "Scribe", job: "Keeps the meeting notes tidy", avatarSeed: "scribe-7", traits: ["warm", "thorough"] }),
    );
    expect(a).toMatchObject({ name: "Scribe", job: "Keeps the meeting notes tidy", avatarSeed: "scribe-7", directChat: true });
    expect(a.traits).toEqual(["warm", "thorough"]);
    expect(a.instructions).toContain("<!-- polvo:style -->");
    // A chat agent appears in Chats at once.
    const threads = await m.c.get<{ items: { agentId: string | null }[] }>("/api/threads");
    expect(threads.json.items.some((t) => t.agentId === a.id)).toBe(true);
  });

  it("listAgents and getAgent: the same agent, parsed", async () => {
    const list = z.array(agentSchema).parse(await web.listAgents());
    const scribe = list.find((a) => a.name === "Scribe")!;
    expect(agent(await web.getAgent(scribe.id))).toEqual(scribe);
  });

  it("updateAgent: grants and limits in the engine's terms; a trait change rewrites only its line", async () => {
    const opts = agentEditorOptions.parse(await web.getAgentEditorOptions());
    const tool = opts.tools[0]!.id;
    const id = z.array(agentSchema).parse(await web.listAgents()).find((a) => a.name === "Scribe")!.id;
    const a = agent(
      await web.updateAgent(id, {
        allowedTools: [tool],
        perRunLimitUsd: 0.5,
        weeklyLimitUsd: 5,
        harness: "claude",
        model: opts.programs.find((p) => p.id === "claude")!.models[0]!.id,
        traits: ["plain", "thorough"],
      }),
    );
    expect(a).toMatchObject({ allowedTools: [tool], perRunLimitUsd: 0.5, weeklyLimitUsd: 5, harness: "claude" });
    expect(a.traits).toEqual(["plain", "thorough"]);
    expect(a.instructions).not.toContain("Keep a warm, encouraging tone.");
    const row = await m.c.get<{ items: unknown[] }>("/api/agents");
    expect(row.status).toBe(200);
  });

  it("an unknown skill id is refused in plain words", async () => {
    const id = z.array(agentSchema).parse(await web.listAgents()).find((a) => a.name === "Scribe")!.id;
    const err = await refusal(web.updateAgent(id, { skills: ["00000000-0000-4000-8000-000000000000"] }));
    expect(err.status).toBe(400);
    expect(err.code).toBe("validation_error");
  });

  it("draftAgentInstructions and reviseAgentInstructions: 503 not_configured without a key, with the way out", async () => {
    const d = await refusal(web.draftAgentInstructions({ name: "Scribe", job: "Keeps notes" }));
    expect(d.status).toBe(503);
    expect(d.code).toBe("not_configured");
    expect(d.message).toMatch(/Settings/);
    const r = await refusal(web.reviseAgentInstructions({ name: "Scribe", instructions: "Be useful.", request: "shorter" }));
    expect(r.code).toBe("not_configured");
    // The shape it answers once a key is set.
    expect(agentHelpResult.safeParse({ instructions: "x", summary: "y" }).success).toBe(true);
  });

  it("journey: a skill, an agent with it, a message; the Claude plugin hands the CLI both", async () => {
    const skill = skillSchema.parse(
      await skills.createSkill({
        name: "tidy-notes",
        description: "Use this when you are asked to tidy meeting notes.",
        body: "# Tidy notes\n\n1. Group by decision.\n2. End with owners and dates. MARKER-SKILL-42\n",
      }),
    );
    const a = agent(
      await web.createAgent({
        name: "Notary",
        job: "Turns raw notes into a tidy summary",
        instructions: "You are Notary. MARKER-AGENT-17",
        skills: [skill.id],
        harness: "claude",
      }),
    );
    expect(a.skills).toEqual([skill.id]);
    const threadId = await threadOf(m.c, a.id);
    expect(threadSchema.safeParse((await m.c.get(`/api/threads/${threadId}`)).json).success).toBe(true);
    const { runId } = await send(m.c, threadId, "Tidy these: we agreed to ship on Friday.");
    const done = await finished(m.c, runId);
    expect(done.status).toBe("succeeded");

    const rec = await until(() => m.claudeRecords().find((r) => r.instructions?.includes("MARKER-AGENT-17")), "the CLI record");
    expect(rec.argv).toContain("--plugin-dir");
    expect(rec.argv).toContain("--append-system-prompt-file");
    expect(rec.pluginManifest?.name).toBe("polvo");
    expect(Object.keys(rec.skills)).toEqual(["tidy-notes"]);
    expect(rec.skills["tidy-notes"]).toContain("name: tidy-notes");
    expect(rec.skills["tidy-notes"]).toContain("Use this when you are asked to tidy meeting notes.");
    expect(rec.skills["tidy-notes"]).toContain("MARKER-SKILL-42");
  });

  it("deleteAgent: gone from the agents; its chat is archived with it, not deleted", async () => {
    const a = z.array(agentSchema).parse(await web.listAgents()).find((x) => x.name === "Notary")!;
    const threadId = await threadOf(m.c, a.id);
    await web.deleteAgent(a.id);
    expect((await refusal(web.getAgent(a.id))).status).toBe(404);
    expect(z.array(agentSchema).parse(await web.listAgents()).some((x) => x.id === a.id)).toBe(false);
    // Reading an archived agent thread is the chat routes' part (`integrate-chat`); here: the
    // thread and its messages are kept, archived.
    const kept = await getPool().query<{ n: number; archived: boolean }>(
      `select count(m.*)::int as n, bool_and(t.archived_at is not null) as archived
       from ${"space_" + m.spaceId.replace(/-/g, "")}.threads t
       left join ${"space_" + m.spaceId.replace(/-/g, "")}.sessions s on s.thread_id = t.id
       left join ${"space_" + m.spaceId.replace(/-/g, "")}.messages m on m.session_id = s.id
       where t.id = $1`,
      [threadId],
    );
    expect(kept.rows[0]).toMatchObject({ archived: true });
    expect(kept.rows[0]!.n).toBeGreaterThan(0);
  });
});
