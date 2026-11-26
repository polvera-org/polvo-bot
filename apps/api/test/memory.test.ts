// Agent memory over HTTP (agent memory design, phase 2): a run that writes its memory carries the
// count on the run and in the chat, its files and diff, its undo (a new commit, once, the owner's);
// a run that wrote nothing is a 404; an agent's folder listing; another space reaches none of it.
import { existsSync } from "node:fs";
import path from "node:path";

import { addMember, getSpace } from "@polvo/db";
import { fakeScripts } from "@polvo/kernel/testing";
import {
  isTerminalRunState,
  memoryFolderSchema,
  messageCreateResult,
  runMemoryChangesSchema,
  runMemoryUndoResultSchema,
  runSchema,
  spaceSchema,
} from "@polvo/shared";
import type { RunDto } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("agent memory routes", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let userId: string;
  let other: string;
  let agentId: string;
  let threadId: string;
  let memoryDir: string;
  let wrote: RunDto;
  let quiet: RunDto;

  const call = (method: "GET" | "POST", url: string, o: { space?: string } = {}) =>
    w.call(method, url, { cookie, space: o.space ?? space });

  async function send(text: string): Promise<RunDto> {
    const r = await w.call("POST", `/api/threads/${threadId}/messages`, { cookie, space, body: { text, timezone: "UTC" } });
    expect(r.statusCode).toBe(201);
    const { run } = messageCreateResult.parse(r.json());
    await until(async () => {
      const got = runSchema.parse((await call("GET", `/api/runs/${run!.id}`)).json());
      return isTerminalRunState(got.status);
    }, `run ${run!.id}`);
    await w.engine.idle();
    return runSchema.parse((await call("GET", `/api/runs/${run!.id}`)).json());
  }

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    userId = s.userId;
    const a = await w.call("POST", "/api/agents", { cookie, space, body: { name: "Mnemo", harness: "fake", model: "fake-1" } });
    expect(a.statusCode).toBe(201);
    agentId = a.json<{ id: string }>().id;
    const ref = await w.spaceRef(space);
    threadId = (await w.engine.threads.open(ref, agentId)).threadId;
    const row = await getSpace(space);
    const slug = a.json<{ slug: string }>().slug;
    memoryDir = path.join(w.dataDir, "memory", row!.schemaName.slice("space_".length), slug);
    // The agent writes through the memory link in its folder, as a real one would.
    w.harness.script((req) => [
      { writeFile: { path: `.polvo/memory/${path.basename(req.memoryDir!)}/MEMORY.md`, content: "# Memory\n- the owner prefers tabs\n" } },
      ...fakeScripts.reply("noted"),
    ]);
    wrote = await send("remember: tabs");
    w.harness.script(fakeScripts.reply("nothing to keep"));
    quiet = await send("hello");
    const created = await w.call("POST", "/api/spaces", { cookie, body: { name: "Elsewhere" } });
    expect(created.statusCode).toBe(201);
    other = spaceSchema.parse(created.json()).id;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("a run that wrote its memory carries the count, on the run and in the chat", async () => {
    expect(wrote.status).toBe("succeeded");
    expect(wrote.memory).toEqual({ files: 1, undone: false });
    expect(quiet.memory).toBeNull();
    const page = await call("GET", `/api/threads/${threadId}/messages`);
    const runs = page.json<{ runs: unknown[] }>().runs.map((r) => runSchema.parse(r));
    expect(runs.find((r) => r.id === wrote.id)?.memory).toEqual({ files: 1, undone: false });
    expect(runs.find((r) => r.id === quiet.id)?.memory).toBeNull();
  });

  it("lists the run's memory files with a diff; a run without a change is a 404", async () => {
    const r = await call("GET", `/api/runs/${wrote.id}/memory`);
    expect(r.statusCode).toBe(200);
    const m = runMemoryChangesSchema.parse(r.json());
    expect(m).toMatchObject({ runId: wrote.id, agentId, total: 1, additions: 2, deletions: 0, truncated: false, undoSha: null });
    expect(m.files).toEqual([
      expect.objectContaining({ path: "MEMORY.md", status: "added", binary: false, hidden: false, truncated: false }),
    ]);
    expect(m.files[0]!.patch).toContain("+- the owner prefers tabs");
    expect(m.files[0]!.patch).not.toContain(w.dataDir);
    expect((await call("GET", `/api/runs/${quiet.id}/memory`)).statusCode).toBe(404);
    expect((await call("GET", "/api/runs/00000000-0000-4000-8000-000000000000/memory")).statusCode).toBe(404);
  });

  it("lists the agent's memory folder", async () => {
    const r = await call("GET", `/api/agents/${agentId}/memory`);
    expect(r.statusCode).toBe(200);
    const f = memoryFolderSchema.parse(r.json());
    expect(f).toMatchObject({ agentId, totalFiles: 1, truncated: false });
    expect(f.files.map((x) => x.path)).toEqual(["MEMORY.md"]);
    expect(f.totalBytes).toBe(f.files[0]!.bytes);
    expect((await call("GET", "/api/agents/00000000-0000-4000-8000-000000000000/memory")).statusCode).toBe(404);
  });

  it("another space reaches none of it", async () => {
    expect((await call("GET", `/api/runs/${wrote.id}/memory`, { space: other })).statusCode).toBe(404);
    expect((await call("POST", `/api/runs/${wrote.id}/memory/undo`, { space: other })).statusCode).toBe(404);
    expect((await call("GET", `/api/agents/${agentId}/memory`, { space: other })).statusCode).toBe(404);
    expect(existsSync(path.join(memoryDir, "MEMORY.md"))).toBe(true);
  });

  it("only the owner undoes", async () => {
    await addMember({ spaceId: space, userId, role: "member" });
    try {
      expect((await call("POST", `/api/runs/${wrote.id}/memory/undo`)).statusCode).toBe(403);
      expect((await call("GET", `/api/runs/${wrote.id}/memory`)).statusCode).toBe(200);
    } finally {
      await addMember({ spaceId: space, userId, role: "owner" });
    }
  });

  it("undo is a new commit, once; a run without a change has nothing to undo", async () => {
    const r = await call("POST", `/api/runs/${wrote.id}/memory/undo`);
    expect(r.statusCode).toBe(200);
    const u = runMemoryUndoResultSchema.parse(r.json());
    expect(u.files).toEqual(["MEMORY.md"]);
    expect(u.run.memory).toEqual({ files: 1, undone: true });
    expect(existsSync(path.join(memoryDir, "MEMORY.md"))).toBe(false);
    const after = runMemoryChangesSchema.parse((await call("GET", `/api/runs/${wrote.id}/memory`)).json());
    expect(after.undoSha).toMatch(/^[0-9a-f]{40}$/);
    expect(after.files.map((x) => x.path)).toEqual(["MEMORY.md"]);
    const again = await call("POST", `/api/runs/${wrote.id}/memory/undo`);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: { code: "conflict", details: { reason: "memory_undone" } } });
    expect((await call("POST", `/api/runs/${quiet.id}/memory/undo`)).statusCode).toBe(404);
    expect(memoryFolderSchema.parse((await call("GET", `/api/agents/${agentId}/memory`)).json()).totalFiles).toBe(0);
  });
});
