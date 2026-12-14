// The space's own files root: shared knowledge and agent memory, read-only, by handle.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness } from "@polvo/kernel/testing";
import { deleteAgent } from "@polvo/db";

import { startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SECRET = "sk-spacefiles-test-0123456789abcdef";

describe.skipIf(!reachable)("space files root", () => {
  let db: TestDb;
  let t: TestEngine;
  let liveSlug: string;
  let goneSlug: string;
  let otherSlug: string;
  let memoryRoot: string;

  const put = (dir: string, rel: string, text: string | Buffer) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  };
  const refused = async (p: Promise<unknown>) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e as { code: string },
    );
    return err?.code;
  };

  beforeAll(async () => {
    db = await openTestDb();
    t = await startEngine({ space: await db.space(), harnesses: [createFakeHarness()], secrets: [SECRET] });
    const live = await t.agent({ name: "Ada" });
    const gone = await t.agent({ name: "Gone Agent" });
    liveSlug = live.slug;
    goneSlug = gone.slug;
    otherSlug = "other-space-agent";
    memoryRoot = path.dirname(t.knowledgeDir());
    put(t.memoryDir(live), "MEMORY.md", `# Mem\nkey ${SECRET}\n`);
    put(t.memoryDir(live), "notes/a.md", "hello");
    put(t.memoryDir(live), ".env", "TOKEN=abc");
    put(t.memoryDir(live), ".hidden/x.md", "no");
    put(t.memoryDir(live), "big.md", "x".repeat(300 * 1024));
    put(t.memoryDir(live), "blob.bin", Buffer.from([0, 1, 2, 3, 0, 0]));
    put(t.memoryDir(gone), "MEMORY.md", "old");
    put(t.knowledgeDir(), "INDEX.md", "# shared");
    put(memoryRoot, ".git/config", "[core]");
    // A link to the data dir inside memory, and one at the top level.
    symlinkSync(t.dataDir, path.join(t.memoryDir(live), "escape"));
    symlinkSync(t.dataDir, path.join(memoryRoot, "linked-root"));
    mkdirSync(path.join(t.dataDir, "agent-home"), { recursive: true });
    put(path.join(t.dataDir, "agent-home"), "secret.txt", "harness token");
    await deleteAgent(t.space, gone.id);
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("lists shared, a live agent and a former one with stable handles", async () => {
    const roots = await t.engine.spaceFiles.roots(t.space);
    expect(roots.map((r) => r.kind)).toEqual(["shared", "agent", "former"]);
    expect(roots[0]).toEqual({ handle: "shared", kind: "shared", label: "Shared knowledge", avatarSeed: null });
    expect(roots[1]).toMatchObject({ handle: liveSlug, label: "Ada" });
    expect(roots[1]!.avatarSeed).toBeTruthy();
    expect(roots[2]!.label).toBe("Former agent");
    expect(roots[2]!.handle).toMatch(/^former-[0-9a-f]{12}$/);
    expect(roots[2]!.handle).not.toContain(goneSlug);
    const again = await t.engine.spaceFiles.roots(t.space);
    expect(again).toEqual(roots);
    expect(JSON.stringify(roots)).not.toMatch(UUID);
    expect(JSON.stringify(roots)).not.toContain(goneSlug);
    expect(JSON.stringify(roots)).not.toContain("Gone Agent");
    // A link at the top level is not a root, nor is .git.
    expect(JSON.stringify(roots)).not.toContain("linked-root");
  });

  it("lists shared even when its folder does not exist", async () => {
    const lonely = await startEngine({ space: await db.space(), harnesses: [createFakeHarness()] });
    try {
      const roots = await lonely.engine.spaceFiles.roots(lonely.space);
      expect(roots.map((r) => r.handle)).toEqual(["shared"]);
      const tree = await lonely.engine.spaceFiles.tree(lonely.space, "shared");
      expect(tree).toMatchObject({ entries: [], total: 0, truncated: false });
    } finally {
      await lonely.dispose();
    }
  });

  it("lists and reads inside a root, no uuid anywhere", async () => {
    const tree = await t.engine.spaceFiles.tree(t.space, liveSlug);
    const names = tree.entries.map((e) => e.name);
    expect(names).toContain("MEMORY.md");
    expect(names).toContain("notes");
    expect(tree.entries.every((e) => e.sensitive === false)).toBe(true);
    expect(tree.entries.find((e) => e.name === "notes")!.path).toBe(`${liveSlug}/notes`);
    const sub = await t.engine.spaceFiles.tree(t.space, `${liveSlug}/notes`);
    expect(sub.entries.map((e) => e.path)).toEqual([`${liveSlug}/notes/a.md`]);
    const shared = await t.engine.spaceFiles.file(t.space, "shared/INDEX.md");
    expect(shared.content).toEqual({ kind: "text", text: "# shared" });
    for (const r of [tree, sub, shared]) {
      expect(JSON.stringify(r)).not.toMatch(UUID);
      expect(JSON.stringify(r)).not.toContain(t.dataDir);
    }
  });

  it("reads a former agent's folder through its handle", async () => {
    const former = (await t.engine.spaceFiles.roots(t.space)).find((r) => r.kind === "former")!;
    const f = await t.engine.spaceFiles.file(t.space, `${former.handle}/MEMORY.md`);
    expect(f.content).toEqual({ kind: "text", text: "old" });
    expect(JSON.stringify(f)).not.toContain(goneSlug);
  });

  it("masks a secret in text", async () => {
    const f = await t.engine.spaceFiles.file(t.space, `${liveSlug}/MEMORY.md`);
    expect(f.content.kind).toBe("text");
    expect(JSON.stringify(f)).not.toContain(SECRET);
  });

  it("answers too_large with the limit and binary as binary", async () => {
    const big = await t.engine.spaceFiles.file(t.space, `${liveSlug}/big.md`);
    expect(big.content).toEqual({ kind: "too_large", limit: 256 * 1024 });
    const bin = await t.engine.spaceFiles.file(t.space, `${liveSlug}/blob.bin`);
    expect(bin.content).toEqual({ kind: "binary" });
  });

  it.each([
    ["..", "../agent-home"],
    ["dotdot after handle", "shared/../agent-home/secret.txt"],
    ["traversal as handle", "../agent-home/secret.txt"],
    ["the git folder", ".git/config"],
    ["a git path under a root", "shared/.git/config"],
    ["a dotfile", "LIVE/.env"],
    ["a dot folder", "LIVE/.hidden/x.md"],
    ["absolute", "/etc/passwd"],
    ["backslash", "shared\\x"],
    ["a harness home name", "agent-home/secret.txt"],
    ["runs", "runs"],
    ["db", "db"],
    ["pages", "pages"],
    ["empty", ""],
  ])("refuses %s", async (_n, p) => {
    const q = p.replace("LIVE", liveSlug);
    const tree = await refused(t.engine.spaceFiles.tree(t.space, q));
    const file = await refused(t.engine.spaceFiles.file(t.space, q));
    expect(["invalid", "not_found"]).toContain(tree);
    expect(["invalid", "not_found"]).toContain(file);
  });

  it("does not list or follow a link inside memory", async () => {
    const tree = await t.engine.spaceFiles.tree(t.space, liveSlug);
    expect(tree.entries.map((e) => e.name)).not.toContain("escape");
    expect(await refused(t.engine.spaceFiles.file(t.space, `${liveSlug}/escape/agent-home/secret.txt`))).toBeDefined();
    expect(await refused(t.engine.spaceFiles.tree(t.space, `${liveSlug}/escape`))).toBeDefined();
    expect(await refused(t.engine.spaceFiles.tree(t.space, "linked-root"))).toBe("not_found");
  });

  it("does not list dotfiles, .env or .git", async () => {
    const tree = await t.engine.spaceFiles.tree(t.space, liveSlug);
    const names = tree.entries.map((e) => e.name);
    expect(names).not.toContain(".env");
    expect(names).not.toContain(".hidden");
    expect(await refused(t.engine.spaceFiles.file(t.space, `${liveSlug}/.env`))).toBeDefined();
  });

  it("answers not_found for an agent slug that is not in this space, and for an unknown handle", async () => {
    expect(await refused(t.engine.spaceFiles.tree(t.space, otherSlug))).toBe("not_found");
    expect(await refused(t.engine.spaceFiles.file(t.space, `${otherSlug}/MEMORY.md`))).toBe("not_found");
    expect(await refused(t.engine.spaceFiles.tree(t.space, "former-000000000000"))).toBe("not_found");
    // The gone agent's slug is no handle any more: only its former handle works.
    expect(await refused(t.engine.spaceFiles.tree(t.space, goneSlug))).toBe("not_found");
  });

  it("refuses a root as a file and a file as a folder", async () => {
    expect(await refused(t.engine.spaceFiles.file(t.space, "shared"))).toBe("invalid");
    expect(await refused(t.engine.spaceFiles.tree(t.space, "shared/INDEX.md"))).toBe("invalid");
  });
});
