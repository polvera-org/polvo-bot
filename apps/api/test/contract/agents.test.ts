// The agents contract, live: the composed server with the real Claude and Cursor plugins on
// stand-in binaries, driven by the web app's own client (`apps/web/src/api/agents.ts`), every
// answer parsed with the shared schemas. Ends with the owner's journey: a skill, an agent with it,
// a message, and what the Claude plugin really handed the CLI.
import { getThread, promptHash, schemaNameForSpace } from "@polvo/db";
import { countRows, selectRows } from "@polvo/db/testing";
import { agentEditorOptions, agentHelpResult, agentSchema, promptVersionSchema, skillSchema, spaceSettingsSchema, threadSchema } from "@polvo/shared";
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
  makeMainAgent(id: string): Promise<unknown>;
  draftAgentInstructions(body: unknown): Promise<unknown>;
  reviseAgentInstructions(body: unknown): Promise<unknown>;
  getAgentEditorOptions(): Promise<unknown>;
  listPromptVersions(id: string): Promise<unknown[]>;
  rollbackPrompt(id: string, versionId: string): Promise<unknown>;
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

  it("updateAgent: an agent whose name another one shares saves its changes, its name sent or not", async () => {
    // 0.2.1: the Market added a second "Ori"; the owner's own one must still save.
    const a = agent(await web.createAgent({ name: "Twin", job: "The first one" }));
    const b = agent(await web.createAgent({ name: "Twin", job: "The second one" }));
    expect(b.slug).not.toBe(a.slug);
    expect(agent(await web.updateAgent(a.id, { instructions: "Changed." }))).toMatchObject({ name: "Twin", instructions: "Changed." });
    expect(agent(await web.updateAgent(a.id, { name: "Twin", job: "Still the first" }))).toMatchObject({ name: "Twin", job: "Still the first" });
    await web.deleteAgent(b.id);
    await web.deleteAgent(a.id);
  });

  it("updateAgent keeps the prompt it replaces; listPromptVersions lists them and rollbackPrompt restores one", async () => {
    const a = agent(await web.createAgent({ name: "Historian", job: "Keeps the record", instructions: "First prompt." }));
    const versions = async () => z.array(promptVersionSchema).parse(await web.listPromptVersions(a.id));
    expect(await versions()).toEqual([]);
    // Changing something else leaves the history alone; the same text again too.
    await web.updateAgent(a.id, { job: "Keeps the whole record" });
    await web.updateAgent(a.id, { instructions: "First prompt." });
    expect(await versions()).toEqual([]);
    expect(agent(await web.updateAgent(a.id, { instructions: "Second prompt." })).instructions).toBe("Second prompt.");
    const [second, first] = await versions();
    expect([first, second].map((v) => [v!.version, v!.source, v!.instructions])).toEqual([
      [1, "initial", "First prompt."],
      [2, "owner", "Second prompt."],
    ]);
    expect(second).toMatchObject({ agentId: a.id, contentHash: promptHash("Second prompt."), proposalId: null });
    expect(second!.createdBy).toEqual(expect.any(String));
    // Restoring adds a version; nothing is rewritten.
    expect(agent(await web.rollbackPrompt(a.id, first!.id)).instructions).toBe("First prompt.");
    expect((await versions()).map((v) => [v.version, v.source, v.note])).toEqual([
      [3, "rollback", "Rolled back to v1"],
      [2, "owner", null],
      [1, "initial", null],
    ]);
    const err = await refusal(web.rollbackPrompt(a.id, "00000000-0000-4000-8000-000000000001"));
    expect(err.status).toBe(404);
    await web.deleteAgent(a.id);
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

  it("makeMainAgent: a hand-made agent becomes the main agent, leads, and gets the main agent's skills", async () => {
    const own = skillSchema.parse(await skills.createSkill({ name: "house-style", description: "How we write.", body: "# House style" }));
    const a = agent(await web.createAgent({ name: "Chief", job: "Runs the team", skills: [own.id] }));
    expect(a.canLead).toBe(false);
    const leadSkills = ["break-down-a-request", "catch-me-up", "keep-memory-tidy", "skill-craft", "work-loop"];

    const made = agent(await web.makeMainAgent(a.id));
    expect(made.canLead).toBe(true);
    const settings = spaceSettingsSchema.parse((await m.c.get("/api/space/settings")).json);
    expect(settings.mainAgentId).toBe(a.id);
    const all = z.array(skillSchema).parse((await m.c.get<{ items: unknown[] }>("/api/skills")).json.items);
    const nameOf = (id: string) => all.find((x) => x.id === id)?.name;
    // Its own skill stays first; the main agent's skills are added after it.
    expect(made.skills[0]).toBe(own.id);
    expect(made.skills.map(nameOf).slice(1).sort()).toEqual(leadSkills);

    // A second call changes nothing.
    const again = agent(await web.makeMainAgent(a.id));
    expect(again).toEqual(made);
    expect(z.array(skillSchema).parse((await m.c.get<{ items: unknown[] }>("/api/skills")).json.items)).toHaveLength(all.length);
  });

  it("makeMainAgent: an agent with direct chat off is refused in plain words, and nothing changes", async () => {
    const before = spaceSettingsSchema.parse((await m.c.get("/api/space/settings")).json).mainAgentId;
    const quiet = agent(await web.createAgent({ name: "Backroom", job: "Works out of sight", directChat: false }));
    const bad = await refusal(web.makeMainAgent(quiet.id));
    expect(bad).toMatchObject({ status: 409 });
    expect(bad.message).toMatch(/direct chat/);
    expect(agent(await web.getAgent(quiet.id)).canLead).toBe(false);
    expect(spaceSettingsSchema.parse((await m.c.get("/api/space/settings")).json).mainAgentId).toBe(before);
  });

  it("deleteAgent: gone from the agents; its chat is archived with it, not deleted", async () => {
    const a = z.array(agentSchema).parse(await web.listAgents()).find((x) => x.name === "Notary")!;
    const threadId = await threadOf(m.c, a.id);
    await web.deleteAgent(a.id);
    expect((await refusal(web.getAgent(a.id))).status).toBe(404);
    expect(z.array(agentSchema).parse(await web.listAgents()).some((x) => x.id === a.id)).toBe(false);
    // Reading an archived agent thread is the chat routes' part (`integrate-chat`); here: the
    // thread and its messages are kept, archived.
    const space = { id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) };
    expect((await getThread(space, threadId))?.archivedAt).not.toBeNull();
    let messages = 0;
    for (const s of await selectRows<{ id: string }>(space, "sessions", { thread_id: threadId }))
      messages += await countRows(space, "messages", { session_id: s.id });
    expect(messages).toBeGreaterThan(0);
    // A deleted agent cannot be made the main agent.
    expect(await refusal(web.makeMainAgent(a.id))).toMatchObject({ status: 409 });
  });
});
