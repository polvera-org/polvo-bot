// The skills contract, live: the composed server with the kernel's fake harness as `claude`,
// driven by the web app's own client (`apps/web/src/api/skills.ts` and, for giving a skill to an
// agent, `agents.ts`), every answer parsed with the shared schemas. The journey reads what the
// engine asked the harness for (`fake.runs`) and renders it the way `plugin-claude` writes it.
import { getSkill, schemaNameForSpace, updateSkill } from "@polvo/db";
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
  duplicateSkill(id: string, body: { name: string }): Promise<unknown>;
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

  describe("support files (#685)", () => {
    const refs = [
      { path: "references/style.md", content: "# Style\n\nShort lines. MARKER-FILE-1\n" },
      // 11 characters, 12 bytes: "é" is two in UTF-8.
      { path: "scripts/count.py", content: "print('é')\n" },
    ];
    const info = (files: { path: string; content: string }[]) =>
      files.map((f) => ({ path: f.path, bytes: Buffer.byteLength(f.content, "utf8") }));
    /** The message of every issue in a 400, to check the refused path is named. */
    const issues = (err: { details?: unknown }) =>
      ((err.details as { issues?: { message: string }[] } | undefined)?.issues ?? []).map((i) => i.message);

    it("createSkill: a new skill has no files unless given; given, they come back as paths and sizes, sorted", async () => {
      const plain = skill(await web.createSkill({ name: "no-files", description: "x" }));
      expect(plain.files).toEqual([]);
      const s = skill(await web.createSkill({ name: "with-files", description: "x", files: [refs[1]!, refs[0]!] }));
      expect(s.files).toEqual(info(refs));
      expect(s.files[1]).toEqual({ path: "scripts/count.py", bytes: 12 });
      expect(JSON.stringify(await web.getSkill(s.id))).not.toContain("MARKER-FILE-1");
      expect(z.array(skillSchema).parse(await web.listSkills()).find((x) => x.id === s.id)?.files).toEqual(info(refs));
      await web.deleteSkill(plain.id);
      await web.deleteSkill(s.id);
    });

    it("updateSkill: files alone replace the set; other fields stay", async () => {
      const s = skill(await web.updateSkill(skillId, { files: refs }));
      expect(s.files).toEqual(info(refs));
      expect(s.body).toContain("MARKER-SKILL-10");
      const one = skill(await web.updateSkill(skillId, { files: [refs[0]!] }));
      expect(one.files).toEqual(info([refs[0]!]));
    });

    it("updateSkill: without files keeps them; [] clears them", async () => {
      const kept = skill(await web.updateSkill(skillId, { description: "Use this when you are asked for the weekly report." }));
      expect(kept.files).toEqual(info([refs[0]!]));
      expect(skill(await web.updateSkill(skillId, { files: [] })).files).toEqual([]);
      expect(skill(await web.getSkill(skillId)).files).toEqual([]);
      // Left with files: the journey below checks the run gets them.
      expect(skill(await web.updateSkill(skillId, { files: refs })).files).toEqual(info(refs));
    });

    it.each([
      ["/etc/passwd", "an absolute path"],
      ["references/../../x.md", "a parent segment"],
      ["references//x.md", "an empty segment"],
      ["references\\x.md", "a backslash"],
      ["refs/a\0b.md", "a NUL"],
      [".env", "a leading dot"],
      ["-rf.md", "a leading hyphen"],
      ["refs/my file.md", "a space"],
      ["SKILL.md", "the top-level SKILL.md"],
      ["Skill.md", "the top-level SKILL.md in another case"],
    ])("refuses %j (%s) with a 400 naming it, on create and on patch", async (path) => {
      const files = [{ path, content: "x" }];
      const created = await refusal(web.createSkill({ name: "bad-files", description: "x", files }));
      expect(created.status).toBe(400);
      expect(issues(created).join("\n")).toContain(JSON.stringify(path));
      const patched = await refusal(web.updateSkill(skillId, { files }));
      expect(patched.status).toBe(400);
      expect(issues(patched).join("\n")).toContain(JSON.stringify(path));
    });

    it("refuses a duplicate path, NUL in content and a lone surrogate, naming the path", async () => {
      for (const files of [
        [refs[0]!, { path: refs[0]!.path, content: "again" }],
        [{ path: "assets/a.bin", content: "a\0b" }],
        [{ path: "assets/a.txt", content: "a\uD800b" }],
      ]) {
        const err = await refusal(web.updateSkill(skillId, { files }));
        expect(err.status).toBe(400);
        expect(issues(err).join("\n")).toContain(JSON.stringify(files.at(-1)!.path));
      }
    });

    it("refuses sets a run could not write: a path that is also a folder, a case-only twin, an over-long path", async () => {
      const long = `refs/${"a".repeat(300)}.md`;
      for (const [files, named] of [
        [[{ path: "references", content: "x" }, { path: "references/a.md", content: "x" }], '"references/a.md"'],
        [[{ path: "refs/A.md", content: "x" }, { path: "refs/a.md", content: "x" }], '"refs/a.md"'],
        [[{ path: long, content: "x" }], JSON.stringify(long.slice(0, 80))],
      ] as const) {
        const err = await refusal(web.updateSkill(skillId, { files: [...files] }));
        expect(err.status).toBe(400);
        expect(issues(err).join("\n")).toContain(named);
      }
      const created = await refusal(web.createSkill({ name: "twin-files", description: "x", files: [{ path: "A.md", content: "x" }, { path: "a.md", content: "x" }] }));
      expect(created.status).toBe(400);
    });

    it("takes 64 files and refuses a 65th, naming it", async () => {
      const files = Array.from({ length: 65 }, (_, i) => ({ path: `refs/f${String(i).padStart(2, "0")}.md`, content: "x" }));
      const many = skill(await web.createSkill({ name: "many-files", description: "x", files: files.slice(0, 64) }));
      expect(many.files).toHaveLength(64);
      const err = await refusal(web.updateSkill(many.id, { files }));
      expect(err.status).toBe(400);
      expect(issues(err).join("\n")).toContain('"refs/f64.md"');
      expect(skill(await web.getSkill(many.id)).files).toHaveLength(64);
      await web.deleteSkill(many.id);
    });

    it("takes 1 MiB of content in all, however it escapes in JSON, and refuses one byte more naming the file", async () => {
      // Newlines double in JSON: the request is well over 1 MiB, and still taken.
      const full = [
        { path: "a.md", content: "\n".repeat(512 * 1024) },
        { path: "b.md", content: "é".repeat(256 * 1024) },
      ];
      const big = skill(await web.createSkill({ name: "big-files", description: "x", files: full }));
      expect(big.files).toEqual([
        { path: "a.md", bytes: 512 * 1024 },
        { path: "b.md", bytes: 512 * 1024 },
      ]);
      const err = await refusal(web.updateSkill(big.id, { files: [full[0]!, { path: "b.md", content: `${full[1]!.content}x` }] }));
      expect(err.status).toBe(400);
      expect(issues(err).join("\n")).toContain('"b.md"');
      await web.deleteSkill(big.id);
    });

    describe("duplicateSkill (#704)", () => {
      const space = () => ({ id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) });
      const filesOf = async (id: string) => (await getSkill(space(), id))?.files;

      it("copies the page and every support file, content included, as the owner's own skill", async () => {
        const files = [...refs, { path: "assets/logo.svg", content: "<svg/>" }];
        const from = skill(await web.createSkill({ name: "to-copy", description: "Copy me.", body: "# Copy me\n\nRun scripts/count.py.\n", files }));
        const copy = skill(await web.duplicateSkill(from.id, { name: "to-copy-copy" }));
        expect(copy).toMatchObject({ name: "to-copy-copy", description: "Copy me.", body: from.body, files: from.files, isBundled: false, bundledVersion: null });
        expect(copy.id).not.toBe(from.id);
        expect(copy.files.map((f) => f.path)).toEqual(["assets/logo.svg", "references/style.md", "scripts/count.py"]);
        expect(await filesOf(copy.id)).toEqual(await filesOf(from.id));
        // The copy stands alone: changing its files leaves the original's.
        await web.updateSkill(copy.id, { files: [] });
        expect(skill(await web.getSkill(from.id)).files).toEqual(from.files);
        await web.deleteSkill(copy.id);
        await web.deleteSkill(from.id);
      });

      it("refuses a taken name (409), a bad name (400) and a missing skill (404)", async () => {
        const from = skill(await web.createSkill({ name: "copy-refusals", description: "x", files: refs }));
        expect((await refusal(web.duplicateSkill(from.id, { name: "copy-refusals" }))).status).toBe(409);
        expect((await refusal(web.duplicateSkill(from.id, { name: "Not A Name" }))).status).toBe(400);
        expect((await refusal(web.duplicateSkill("00000000-0000-4000-8000-000000000999", { name: "gone-copy" }))).status).toBe(404);
        expect(z.array(skillSchema).parse(await web.listSkills()).map((s) => s.name)).not.toContain("gone-copy");
        await web.deleteSkill(from.id);
      });

      it("checks the copied files' paths as a new skill's: a stored file outside the folder is refused, nothing made", async () => {
        const from = skill(await web.createSkill({ name: "copy-unsafe", description: "x", files: refs }));
        // A row written before the path rules (or by hand): the copy does not carry it on.
        await updateSkill(space(), from.id, { files: [{ path: "../escape.sh", content: "x" }] });
        const err = await refusal(web.duplicateSkill(from.id, { name: "copy-unsafe-copy" }));
        expect(err.status).toBe(400);
        expect(issues(err).join("\n")).toContain('"../escape.sh"');
        expect(z.array(skillSchema).parse(await web.listSkills()).map((s) => s.name)).not.toContain("copy-unsafe-copy");
        await web.deleteSkill(from.id);
      });
    });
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
    // The support files set through the API reach the run, to be written beside SKILL.md.
    expect(req.skills[0]!.files?.map((f) => f.path)).toEqual(["references/style.md", "scripts/count.py"]);
    expect(req.skills[0]!.files?.[0]?.content).toContain("MARKER-FILE-1");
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

  it("marketplace skills: changing only the support files marks the skill edited since install", async () => {
    const market = await m.web<MarketClient>("api/market.ts");
    const installed = new Set(z.array(skillSchema).parse(await web.listSkills()).filter((s) => s.isBundled).map((s) => s.id));
    const entry = z
      .array(marketEntrySchema)
      .parse(await market.listMarket())
      .find((e) => e.kind === "skill" && !e.installed)!;
    await market.installMarketEntry(entry.id);
    const mine = z.array(skillSchema).parse(await web.listSkills()).find((s) => s.isBundled && !installed.has(s.id))!;
    expect(mine.editedSinceInstall).toBe(false);
    const edited = skill(await web.updateSkill(mine.id, { files: [{ path: "references/mine.md", content: "Mine." }] }));
    expect(edited.files.map((f) => f.path)).toContain("references/mine.md");
    expect(edited.editedSinceInstall).toBe(true);
    expect(z.array(marketEntrySchema).parse(await market.listMarket()).find((e) => e.id === entry.id)?.edited).toBe(true);
  });

  it("marketplace skills: a copy carries the support files, content included, and is the owner's own (#704)", async () => {
    // Installs its own Market skill with support files, so the test stands alone.
    const market = await m.web<MarketClient>("api/market.ts");
    const entry = z
      .array(marketEntrySchema)
      .parse(await market.listMarket())
      .find((e) => e.id === "core/skill-craft")!;
    expect(entry, "the Market lists skill-craft").toBeDefined();
    if (!entry.installed) await market.installMarketEntry(entry.id);
    const mine = z.array(skillSchema).parse(await web.listSkills()).find((s) => s.isBundled && s.name === "skill-craft")!;
    expect(mine.files.length, "skill-craft ships support files").toBeGreaterThan(0);
    const copy = skill(await web.duplicateSkill(mine.id, { name: "skill-craft-copy" }));
    expect(copy).toMatchObject({ files: mine.files, isBundled: false, bundledVersion: null, editedSinceInstall: false });
    const space = { id: m.spaceId, schemaName: schemaNameForSpace(m.spaceId) };
    expect((await getSkill(space, copy.id))?.files).toEqual((await getSkill(space, mine.id))?.files);
    await web.deleteSkill(copy.id);
  });

  it("deleteSkill: gone, and taken off the agents that had it", async () => {
    await agents.updateAgent(agentId, { skills: [skillId] });
    await web.deleteSkill(skillId);
    expect((await refusal(web.getSkill(skillId))).status).toBe(404);
    expect(agentSchema.parse(await agents.getAgent(agentId)).skills).toEqual([]);
  });
});
