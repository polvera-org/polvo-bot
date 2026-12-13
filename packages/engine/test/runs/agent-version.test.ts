import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSkill, getRun, setAgentSkills, updateAgent, updateSkill } from "@polvo/db";
import type { RunRequest } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";

import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

describe.skipIf(!(await postgresReachable()))("run agent versions", () => {
  let db: TestDb;
  let t: TestEngine;
  const fake = createFakeHarness({ id: "version-test" });
  const seen: { req: RunRequest; hash: string | null | undefined; status: string | undefined }[] =
    [];
  let onResume: (() => Promise<void>) | undefined;
  const observe = async (req: RunRequest) => {
    const row = await getRun(t.space, req.runId);
    seen.push({ req, hash: row?.agentVersionHash, status: row?.status });
  };

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({
      space: await db.space(),
      harnesses: [
        {
          ...fake,
          async start(req) {
            await observe(req);
            return fake.start(req);
          },
          async resume(req) {
            await observe(req);
            await onResume?.();
            return fake.resume(req);
          },
        },
      ],
    });
  });

  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("records canonical payload bytes at dispatch and pins them across a fresh retry", async () => {
    const instructions = "Synthetic instructions\nwith café";
    const agent = await t.agent({ harness: fake.id, instructions: `  ${instructions}\n` });
    const files = [
      { path: "z.txt", content: "Z " },
      { path: "a.txt", content: "A\r\n" },
    ];
    const z = await createSkill(t.space, { name: "z-last", description: "Z", body: "end" });
    const a = await createSkill(t.space, {
      name: "a-first",
      description: "A",
      body: "start\n",
      files,
    });
    await setAgentSkills(t.space, agent.id, [z.id, a.id]);
    const { threadId } = await t.engine.threads.open(t.space, agent.id);

    async function send(text: string) {
      const sent = await t.engine.threads.send(t.space, threadId, {
        text,
        origin: owner(t.ownerId),
      });
      if (sent.kind !== "started") throw new Error(`Unexpected send result: ${sent.kind}`);
      expect((await t.done(sent.runId)).state).toBe("succeeded");
      return seen.filter(({ req }) => req.runId === sent.runId);
    }

    const expected = createHash("sha256")
      .update(
        JSON.stringify([
          1,
          instructions,
          [
            [
              "a-first",
              "A",
              "start\n",
              [
                ["a.txt", "A\r\n"],
                ["z.txt", "Z "],
              ],
            ],
            ["z-last", "Z", "end", []],
          ],
        ]),
      )
      .digest("hex");
    fake.script(fakeScripts.reply("First reply"));
    const [first] = await send("First turn");
    expect(first).toMatchObject({ hash: expected, status: "running" });
    expect(first!.req.instructions.startsWith(instructions)).toBe(true);

    await setAgentSkills(t.space, agent.id, [a.id, z.id]);
    await updateSkill(t.space, a.id, { files: [...files].reverse() });
    onResume = async () => {
      await updateSkill(t.space, a.id, { body: "edited during retry" });
      await updateAgent(t.space, agent.id, { instructions: "edited during retry" });
    };
    fake.script([{ exit: { code: 1, signal: null, stderrTail: "chat not found" } }]);
    fake.script(fakeScripts.reply("Fresh reply"));
    const attempts = await send("Different turn");
    onResume = undefined;
    expect(attempts.map(({ hash, status }) => [hash, status])).toEqual([
      [expected, "running"],
      [expected, "running"],
    ]);
    expect(attempts[1]!.req.context).toContain("conversation-record");
    expect(attempts[1]!.req.skills).toEqual(attempts[0]!.req.skills);
    expect(attempts[1]!.req.instructions.startsWith(instructions)).toBe(true);

    const hashes = [expected];
    const nextHash = async () => {
      fake.script(fakeScripts.reply("OK"));
      const [attempt] = await send("Repeat");
      expect(attempt?.hash).toMatch(/^[a-f0-9]{64}$/);
      expect(hashes).not.toContain(attempt!.hash);
      hashes.push(attempt!.hash!);
    };
    await updateAgent(t.space, agent.id, { instructions });
    await nextHash(); // skill body
    await updateAgent(t.space, agent.id, { instructions: "changed instructions" });
    await nextHash();
    await updateSkill(t.space, a.id, { description: "changed description" });
    await nextHash();
    await updateSkill(t.space, a.id, { files: [{ ...files[0]!, path: "m.txt" }, files[1]!] });
    await nextHash();
    await updateSkill(t.space, a.id, { files: [{ path: "m.txt", content: "Z" }, files[1]!] });
    await nextHash();
  });
});
