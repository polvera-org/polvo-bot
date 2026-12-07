// What an agent merge reaches through `engine.memory` (#261): an agent folder's committed tree, a
// copy of it into a draft, a replace from the draft, a restore to an earlier commit, and the draft's
// folder read as the root `merged`. The engine finds the space's memory root and the agent's folder
// by slug; every file rule is `@polvo/workspaces`' (memory-merge.test.ts there). The workspaces are
// the real ones, wrapped to record what the engine asked of them.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness } from "@polvo/kernel/testing";
import type { Agent } from "@polvo/db";
import type { Workspaces } from "@polvo/workspaces";

import { startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("engine.memory for an agent merge", () => {
  const SECRET = "sk-merge-test-0123456789abcdef";
  const GONE = "00000000-0000-4000-8000-000000000000";
  let db: TestDb;
  let t: TestEngine;
  let ws: Workspaces;
  const asked: { method: string; root: string; dir: string; runAs: unknown }[] = [];
  let n = 0;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({
      space: await db.space(),
      harnesses: [createFakeHarness()],
      secrets: [SECRET],
      workspaces: (w) => {
        ws = w;
        const record =
          <K extends "memoryTree" | "copyMemory" | "replaceMemory" | "restoreMemory">(method: K) =>
          (o: Parameters<Workspaces[K]>[0]) => {
            asked.push({
              method,
              root: o.root,
              dir: o.dir,
              runAs: "runAs" in o ? o.runAs : undefined,
            });
            return (w[method] as (x: typeof o) => ReturnType<Workspaces[K]>)(o);
          };
        return {
          ...w,
          memoryTree: record("memoryTree"),
          copyMemory: record("copyMemory"),
          replaceMemory: record("replaceMemory"),
          restoreMemory: record("restoreMemory"),
        };
      },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const rootOf = (agent: Pick<Agent, "slug">) => path.dirname(t.memoryDir(agent));
  /** The agent's memory folder, made as its first run makes it, with `files` in it. */
  async function keep(agent: Agent, files: Record<string, string>): Promise<string> {
    const { dir } = await ws.ensureMemory({
      root: rootOf(agent),
      agentSlug: agent.slug,
      gid: null,
    });
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    }
    return dir;
  }
  /** A draft chat's folder under the data folder: `<data>/scratch/dN/.polvo/merge/<part>`. */
  const draftDir = (part: string) =>
    path.join(t.dataDir, "scratch", `d${++n}`, ".polvo", "merge", part);

  it("tree: the agent's folder at the last commit, found by its slug in the space's memory root", async () => {
    const ada = await t.agent({ name: "Ada" });
    await keep(ada, { "MEMORY.md": "# Ada\n" });
    asked.length = 0;
    const got = await t.engine.memory.tree(t.space, ada.id);
    expect(asked).toEqual([
      { method: "memoryTree", root: rootOf(ada), dir: ada.slug, runAs: undefined },
    ]);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", rootOf(ada), ...args], { encoding: "utf8" }).trim();
    expect(got).toEqual({
      commit: git("rev-parse", "HEAD"),
      tree: git("rev-parse", `HEAD:${ada.slug}`),
    });
    await expect(t.engine.memory.tree(t.space, GONE)).rejects.toMatchObject({ code: "not_found" });
  });

  it("copyTo, replaceFrom and restoreTo: the draft round trip, as the space's run user", async () => {
    const ada = await t.agent({ name: "Kept" });
    const bea = await t.agent({ name: "Merged" });
    const adaDir = await keep(ada, { "MEMORY.md": "# Kept\n", "a.md": "a\n" });
    await keep(bea, { "MEMORY.md": "# Merged\n", "b.md": "b\n" });
    const before = await t.engine.memory.tree(t.space, ada.id);

    asked.length = 0;
    const to = draftDir(path.join("from", "memory"));
    const copied = await t.engine.memory.copyTo(t.space, bea.id, to);
    expect(copied).toEqual({ files: ["MEMORY.md", "b.md"], skipped: 0 });
    expect(readFileSync(path.join(to, "b.md"), "utf8")).toBe("b\n");
    expect(asked).toEqual([
      { method: "copyMemory", root: rootOf(bea), dir: bea.slug, runAs: null },
    ]);

    const from = draftDir(path.join("out", "memory"));
    mkdirSync(from, { recursive: true });
    writeFileSync(path.join(from, "MEMORY.md"), "# Kept and merged\n");
    writeFileSync(path.join(from, "b.md"), "b\n");
    const replaced = await t.engine.memory.replaceFrom(t.space, ada.id, from, "Agent merge");
    expect(replaced.sha).not.toBeNull();
    expect([...replaced.files].sort()).toEqual(["MEMORY.md", "a.md", "b.md"]);
    expect(existsSync(path.join(adaDir, "a.md"))).toBe(false);
    expect(readFileSync(path.join(adaDir, "MEMORY.md"), "utf8")).toBe("# Kept and merged\n");

    const restored = await t.engine.memory.restoreTo(
      t.space,
      ada.id,
      before.commit!,
      "Undo agent merge",
    );
    expect(restored.sha).not.toBeNull();
    expect((await t.engine.memory.tree(t.space, ada.id)).tree).toBe(before.tree);
    expect(readFileSync(path.join(adaDir, "a.md"), "utf8")).toBe("a\n");
    expect(asked.map((a) => [a.method, a.dir])).toEqual([
      ["copyMemory", bea.slug],
      ["replaceMemory", ada.slug],
      ["restoreMemory", ada.slug],
      ["memoryTree", ada.slug],
    ]);
  });

  it("refusals: an unknown agent or commit is not_found, a draft without MEMORY.md is refused", async () => {
    const ada = await t.agent({ name: "Refused" });
    await keep(ada, { "MEMORY.md": "# Refused\n" });
    const from = draftDir(path.join("out", "memory"));
    mkdirSync(from, { recursive: true });
    writeFileSync(path.join(from, "notes.md"), "no index\n");
    await expect(t.engine.memory.replaceFrom(t.space, ada.id, from, "m")).rejects.toMatchObject({
      code: "refused",
      details: { code: "refused" },
    });
    await expect(
      t.engine.memory.restoreTo(t.space, ada.id, "a".repeat(40), "m"),
    ).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(t.engine.memory.copyTo(t.space, GONE, draftDir("from"))).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(t.engine.memory.replaceFrom(t.space, GONE, from, "m")).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(
      t.engine.memory.restoreTo(t.space, GONE, "a".repeat(40), "m"),
    ).rejects.toMatchObject({
      code: "not_found",
    });
    // An agent whose folder was never made has nothing to copy.
    const fresh = await t.agent({ name: "Fresh" });
    await expect(t.engine.memory.copyTo(t.space, fresh.id, draftDir("from"))).rejects.toMatchObject(
      {
        code: "not_found",
      },
    );
    // A draft folder that is not there is the draft's, not the agent's folder that is missing.
    const noDraft = draftDir(path.join("out", "memory"));
    await expect(t.engine.memory.replaceFrom(t.space, ada.id, noDraft, "m")).rejects.toMatchObject({
      code: "not_found",
      message: "That draft memory folder does not exist.",
    });
    const withIndex = draftDir(path.join("out", "memory"));
    mkdirSync(withIndex, { recursive: true });
    writeFileSync(path.join(withIndex, "MEMORY.md"), "# M\n");
    await expect(t.engine.memory.replaceFrom(t.space, fresh.id, withIndex, "m")).rejects.toMatchObject({
      code: "not_found",
      message: "That agent has no memory folder.",
    });
  });

  it("draftFiles: the draft's folder as the one root `merged`, redacted as `files` is", async () => {
    const dir = draftDir(path.join("out", "memory"));
    mkdirSync(path.join(dir, "notes"), { recursive: true });
    writeFileSync(path.join(dir, "MEMORY.md"), `# Merged\n- key ${SECRET}\n`);
    writeFileSync(path.join(dir, "notes", "plan.md"), "plan\n");
    writeFileSync(path.join(dir, ".hidden.md"), "dot\n");
    const files = t.engine.memory.draftFiles(t.space, dir);
    expect(await files.roots(t.space, "")).toEqual(["merged"]);
    const listed = await files.list(t.space, "", "merged");
    expect(listed.ok && listed.entries.map((e) => [e.path, e.kind])).toEqual([
      ["merged/notes", "folder"],
      ["merged/MEMORY.md", "file"],
    ]);
    const read = await files.read(t.space, "", "merged/MEMORY.md");
    expect(read).toMatchObject({
      ok: true,
      path: "merged/MEMORY.md",
      text: "# Merged\n- key [redacted]",
      totalLines: 2,
    });
    expect(await files.read(t.space, "", "merged/.hidden.md")).toMatchObject({
      ok: false,
      reason: "not_allowed",
    });
    expect(await files.read(t.space, "", "memory/MEMORY.md")).toMatchObject({
      ok: false,
      reason: "not_allowed",
    });
    const found = await files.search(t.space, "", "plan");
    expect(found).toMatchObject({ ok: true, hits: [{ path: "merged/notes/plan.md", line: 1 }] });
    // A draft folder that is not there yet has no root.
    expect(await t.engine.memory.draftFiles(t.space, draftDir("none")).roots(t.space, "")).toEqual(
      [],
    );
  });
});
