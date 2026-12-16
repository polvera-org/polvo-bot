// memoryChanges, undoMemory and listMemory (agent memory design, phase 2): what a memory commit
// changed in one agent's folder, its undo as a new commit, and the folder's listing. The run-user
// cases use a stand-in for setpriv that drops nothing: it runs what follows `--` as the test's own
// user (as in memory-index.test.ts).
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { createLocalLauncher } from "@polvo/kernel/harness";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { MEMORY_DIFF_MAX_FILES, createWorkspaces, memoryLogDate } from "../src/index.js";
import { makeFixture, sh, type Fixture } from "./helpers.js";

describe("memory history", () => {
  let f: Fixture;
  let root: string;
  let ada: string;
  let kepler: string;
  beforeAll(async () => {
    f = makeFixture({ ws: { maxPatchBytes: 4096, maxDiffBytes: 8192 } });
    root = path.join(f.data, "memory", "space1");
    ada = (await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null })).dir;
    kepler = (await f.ws.ensureMemory({ root, agentSlug: "kepler", gid: null })).dir;
  });
  afterAll(() => f.cleanup());

  const commit = async (message: string) => {
    const r = await f.ws.commitMemory({ root, message });
    if (!r.sha) throw new Error("nothing committed");
    return r.sha;
  };

  test("changes: per file status, numbers and a patch, only the agent's folder", async () => {
    writeFileSync(path.join(ada, "MEMORY.md"), "# Memory\n- tabs\n");
    writeFileSync(path.join(ada, "old.md"), "gone soon\n");
    writeFileSync(path.join(kepler, "MEMORY.md"), "kepler's\n");
    const first = await commit("run 1");
    const r1 = await f.ws.memoryChanges({ root, dir: "ada", sha: first });
    expect(r1.stat.files.map((x) => [x.path, x.status])).toEqual([
      ["MEMORY.md", "A"],
      ["old.md", "A"],
    ]);
    expect(r1.total).toBe(2);

    writeFileSync(path.join(ada, "MEMORY.md"), "# Memory\n- spaces\n");
    rmSync(path.join(ada, "old.md"));
    mkdirSync(path.join(ada, "topics"));
    writeFileSync(path.join(ada, "topics", "git.md"), "merge, not rebase\n");
    writeFileSync(path.join(ada, "logo.bin"), Buffer.from([0, 1, 2, 0, 255, 0]));
    writeFileSync(path.join(kepler, "MEMORY.md"), "kepler's, changed\n");
    const second = await commit("run 2");
    const r = await f.ws.memoryChanges({ root, dir: "ada", sha: second });
    const by = new Map(r.stat.files.map((x) => [x.path, x]));
    expect([...by.keys()].sort()).toEqual(["MEMORY.md", "logo.bin", "old.md", "topics/git.md"]);
    expect(by.get("MEMORY.md")).toMatchObject({ status: "M", ins: 1, del: 1, binary: false });
    expect(by.get("old.md")).toMatchObject({ status: "D", del: 1 });
    expect(by.get("topics/git.md")).toMatchObject({ status: "A", ins: 1 });
    expect(by.get("logo.bin")).toMatchObject({ status: "A", binary: true });
    const patch = new Map(r.patches.map((p) => [p.path, p]));
    expect(patch.get("MEMORY.md")!.patch).toContain("diff --git a/MEMORY.md b/MEMORY.md");
    expect(patch.get("MEMORY.md")!.patch).toContain("-- tabs\n+- spaces");
    expect(patch.get("logo.bin")!.patch).toBeNull();
    expect(r.truncated).toBe(false);
    // kepler's change is in the same commit, never in ada's view
    expect(JSON.stringify(r)).not.toContain("kepler");
    expect((await f.ws.memoryChanges({ root, dir: "kepler", sha: second })).total).toBe(1);
  });

  test("changes are bounded: a big patch is left out, many files are counted", async () => {
    writeFileSync(path.join(ada, "big.md"), "x".repeat(100) + "\n".repeat(1) + "y\n".repeat(3000));
    const many = MEMORY_DIFF_MAX_FILES + 5;
    mkdirSync(path.join(ada, "many"));
    for (let i = 0; i < many; i++) writeFileSync(path.join(ada, "many", `n${i}.md`), `${i}\n`);
    const sha = await commit("run big");
    const r = await f.ws.memoryChanges({ root, dir: "ada", sha });
    expect(r.total).toBe(many + 1);
    expect(r.stat.files).toHaveLength(MEMORY_DIFF_MAX_FILES);
    expect(r.truncated).toBe(true);
    const big = r.patches.find((p) => p.path === "big.md");
    if (big) expect(big).toMatchObject({ patch: null, truncated: true });
    const shown = r.patches.reduce((n, p) => n + (p.patch ? Buffer.byteLength(p.patch) : 0), 0);
    expect(shown).toBeLessThanOrEqual(8192);
    rmSync(path.join(ada, "big.md"));
    rmSync(path.join(ada, "many"), { recursive: true });
    await commit("clean up");
  });

  test("changes refuse a bad sha, an unknown commit and a folder that is not a slug", async () => {
    await expect(f.ws.memoryChanges({ root, dir: "ada", sha: "HEAD" })).rejects.toMatchObject({ code: "config" });
    await expect(f.ws.memoryChanges({ root, dir: "../x", sha: "a".repeat(40) })).rejects.toMatchObject({
      code: "config",
    });
    await expect(f.ws.memoryChanges({ root, dir: "ada", sha: "a".repeat(40) })).rejects.toMatchObject({
      code: "notfound",
    });
  });

  test("undo is a new commit that restores the folder and leaves later edits and other agents alone", async () => {
    writeFileSync(path.join(ada, "MEMORY.md"), "# Memory\n- one\n- two\n- three\n- four\n- five\n");
    writeFileSync(path.join(ada, "keep.md"), "kept\n");
    await commit("base");
    // The run to undo: edits line one, adds a file, deletes keep.md; kepler changes too.
    writeFileSync(path.join(ada, "MEMORY.md"), "# Memory\n- ONE\n- two\n- three\n- four\n- five\n");
    writeFileSync(path.join(ada, "added.md"), "added by the run\n");
    rmSync(path.join(ada, "keep.md"));
    writeFileSync(path.join(kepler, "MEMORY.md"), "kepler's run\n");
    const bad = await commit("Memory after run r1");
    // A later edit to another line of the same file, not committed yet.
    writeFileSync(path.join(ada, "MEMORY.md"), "# Memory\n- ONE\n- two\n- three\n- four\n- FIVE\n");
    const headBefore = sh(root, "rev-parse", "HEAD");

    const r = await f.ws.undoMemory({ root, dir: "ada", sha: bad, runAs: null, message: "Undo run r1" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.files.sort()).toEqual(["MEMORY.md", "added.md", "keep.md"]);
    expect(readFileSync(path.join(ada, "MEMORY.md"), "utf8")).toBe("# Memory\n- one\n- two\n- three\n- four\n- FIVE\n");
    expect(existsSync(path.join(ada, "added.md"))).toBe(false);
    expect(readFileSync(path.join(ada, "keep.md"), "utf8")).toBe("kept\n");
    expect(readFileSync(path.join(kepler, "MEMORY.md"), "utf8")).toBe("kepler's run\n");
    // history only grows: the undo's parent is the old head, the bad commit is still there
    expect(sh(root, "rev-parse", "HEAD")).toBe(r.sha);
    expect(sh(root, "rev-parse", `${r.sha}^`)).toBe(headBefore);
    expect(sh(root, "log", "-1", "--format=%s")).toBe("Undo run r1");
    expect(sh(root, "cat-file", "-t", bad)).toBe("commit");
    expect(sh(root, "status", "--porcelain")).toBe("");
    // a second undo of the same commit finds nothing to do
    expect(await f.ws.undoMemory({ root, dir: "ada", sha: bad, runAs: null })).toEqual({
      ok: false,
      reason: "nothing",
      files: [],
    });
  });

  test("undo conflict: nothing written, history unchanged", async () => {
    writeFileSync(path.join(ada, "MEMORY.md"), "# Memory\n- alpha\n");
    await commit("before");
    writeFileSync(path.join(ada, "MEMORY.md"), "# Memory\n- beta\n");
    const bad = await commit("the run");
    writeFileSync(path.join(ada, "MEMORY.md"), "# Memory\n- gamma\n");
    const head = sh(root, "rev-parse", "HEAD");
    const r = await f.ws.undoMemory({ root, dir: "ada", sha: bad, runAs: null });
    expect(r).toEqual({ ok: false, reason: "conflict", files: ["MEMORY.md"] });
    expect(readFileSync(path.join(ada, "MEMORY.md"), "utf8")).toBe("# Memory\n- gamma\n");
    expect(sh(root, "rev-parse", "HEAD")).toBe(head);
    expect(sh(root, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
    await commit("settle");
  });

  test("undo refuses to write through a folder swapped for a link", async () => {
    mkdirSync(path.join(ada, "sub"));
    writeFileSync(path.join(ada, "sub", "keep.md"), "keep\n");
    await commit("sub");
    writeFileSync(path.join(ada, "sub", "note.md"), "note\n");
    const bad = await commit("adds sub/note.md");
    // the folder becomes a link to a host folder
    const outside = path.join(f.tmp, "host");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "note.md"), "note\n");
    rmSync(path.join(ada, "sub"), { recursive: true });
    symlinkSync(outside, path.join(ada, "sub"));
    const r = await f.ws.undoMemory({ root, dir: "ada", sha: bad, runAs: null }).catch((e: unknown) => e);
    // either git sees the link and the undo stops, or the confinement check refuses
    if (r instanceof Error) expect(r).toMatchObject({ code: "refused" });
    else expect(r).toMatchObject({ ok: false });
    expect(readFileSync(path.join(outside, "note.md"), "utf8")).toBe("note\n");
    rmSync(path.join(ada, "sub"));
    await commit("settle link");
  });

  test("a run's commit holds only its folders; another agent's edit waits for its own run and undoes alone", async () => {
    const shared = (await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null })).knowledgeDir;
    await f.ws.commitMemory({ root, message: "settle before" });
    // Kepler's run writes first, then Ada's run (which also writes the shared folder) ends first.
    writeFileSync(path.join(kepler, "MEMORY.md"), "kepler, concurrent\n");
    writeFileSync(path.join(ada, "MEMORY.md"), "ada, concurrent\n");
    writeFileSync(path.join(shared, "INDEX.md"), "- ops.md\n");
    const a = await f.ws.commitMemory({ root, message: "Memory after run A", folders: ["ada", "_shared"] });
    expect(a.files.sort()).toEqual(["_shared/INDEX.md", "ada/MEMORY.md"]);
    expect(sh(root, "show", "--name-only", "--format=", a.sha!).split("\n").sort()).toEqual([
      "_shared/INDEX.md",
      "ada/MEMORY.md",
    ]);
    // Kepler's run ends: its commit records its own file.
    const k = await f.ws.commitMemory({ root, message: "Memory after run K", folders: ["kepler", "_shared"] });
    expect(k.files).toEqual(["kepler/MEMORY.md"]);
    expect(sh(root, "rev-parse", `${k.sha}^`)).toBe(a.sha);
    // An edit of Ada's after her run is not in Kepler's undo.
    writeFileSync(path.join(ada, "MEMORY.md"), "ada, later\n");
    const u = await f.ws.undoMemory({ root, dir: "kepler", sha: k.sha!, runAs: null });
    expect(u.ok).toBe(true);
    if (!u.ok) return;
    expect(sh(root, "show", "--name-only", "--format=", u.sha).split("\n")).toEqual(["kepler/MEMORY.md"]);
    expect(readFileSync(path.join(kepler, "MEMORY.md"), "utf8")).toBe("kepler's run\n");
    // Ada's later edit stays uncommitted, for her next run's commit.
    expect(sh(root, "status", "--porcelain").trim()).toBe("M ada/MEMORY.md");
    // A folder neither on disk nor in history is left out, not an error.
    expect(await f.ws.commitMemory({ root, folders: ["nobody"] })).toMatchObject({ sha: null, files: [] });
    await expect(f.ws.commitMemory({ root, folders: ["../x"] })).rejects.toMatchObject({ code: "config" });
    await commit("settle after");
  });

  test("listing newest first: the first file, then the most recent, chosen from every file found", async () => {
    const dir = (await f.ws.ensureMemory({ root, agentSlug: "newest", gid: null })).dir;
    const at = (name: string, iso: string) => {
      writeFileSync(path.join(dir, name), "x");
      utimesSync(path.join(dir, name), new Date(iso), new Date(iso));
    };
    // By path these come first; by time, last. MEMORY.md is the oldest of all.
    at("0-old.md", "2026-10-02T00:00:00Z");
    at("1-old.md", "2026-10-03T00:00:00Z");
    at("2-old.md", "2026-10-04T00:00:00Z");
    at("z-new.md", "2026-11-25T00:00:00Z");
    at("y-mid.md", "2026-11-10T00:00:00Z");
    at("MEMORY.md", "2026-10-01T00:00:00Z");
    const byPath = await f.ws.listMemory({ dir, runAs: null, maxFiles: 2 });
    expect(byPath.files.map((x) => x.path)).toEqual(["0-old.md", "1-old.md"]);
    const newest = await f.ws.listMemory({ dir, runAs: null, maxFiles: 3, order: "newest", first: "MEMORY.md" });
    expect(newest.files.map((x) => x.path)).toEqual(["MEMORY.md", "z-new.md", "y-mid.md"]);
    expect(newest).toMatchObject({ totalFiles: 6, truncated: true, partial: false });
    // Without that file there, just the most recent.
    const other = await f.ws.listMemory({ dir, runAs: null, maxFiles: 2, order: "newest", first: "INDEX.md" });
    expect(other.files.map((x) => x.path)).toEqual(["z-new.md", "y-mid.md"]);
  });

  test("listing with files set aside: left out of the list and the totals, returned by path", async () => {
    const dir = (await f.ws.ensureMemory({ root, agentSlug: "aside", gid: null })).dir;
    mkdirSync(path.join(dir, "log"));
    const at = (name: string, iso: string, body = "x") => {
      writeFileSync(path.join(dir, name), body);
      utimesSync(path.join(dir, name), new Date(iso), new Date(iso));
    };
    at("MEMORY.md", "2026-10-01T00:00:00Z", "12");
    at("log/2026-12-15.md", "2026-12-15T09:00:00Z", "abc");
    at("log/2026-12-14.md", "2026-12-14T09:00:00Z", "abcd");
    at("log/notes.md", "2026-12-13T09:00:00Z");
    at("old.md", "2026-10-02T00:00:00Z");
    const r = await f.ws.listMemory({
      dir,
      runAs: null,
      maxFiles: 2,
      order: "newest",
      first: "MEMORY.md",
      aside: (p) => memoryLogDate(p) !== null,
    });
    expect(r.files.map((x) => x.path)).toEqual(["MEMORY.md", "log/notes.md"]);
    expect(r).toMatchObject({ totalFiles: 3, totalBytes: 4, truncated: true });
    expect(r.aside?.map((x) => [x.path, x.bytes])).toEqual([
      ["log/2026-12-14.md", 4],
      ["log/2026-12-15.md", 3],
    ]);
    // Without the option, no `aside`, and every file counts.
    const all = await f.ws.listMemory({ dir, runAs: null });
    expect(all.aside).toBeUndefined();
    expect(all.totalFiles).toBe(5);
  });

  test("listing: regular files with sizes and times, no links, no other agent", async () => {
    const dir = (await f.ws.ensureMemory({ root, agentSlug: "lister", gid: null })).dir;
    writeFileSync(path.join(dir, "MEMORY.md"), "12345");
    mkdirSync(path.join(dir, "topics"));
    writeFileSync(path.join(dir, "topics", "a.md"), "abc");
    const host = path.join(f.tmp, "host-dir");
    mkdirSync(host, { recursive: true });
    writeFileSync(path.join(host, "secret.md"), "secret");
    symlinkSync(host, path.join(dir, "linked-dir"));
    symlinkSync(path.join(host, "secret.md"), path.join(dir, "linked.md"));
    const r = await f.ws.listMemory({ dir, runAs: null });
    expect(r.files.map((x) => [x.path, x.bytes])).toEqual([
      ["MEMORY.md", 5],
      ["topics/a.md", 3],
    ]);
    expect(r.files[0]!.modifiedAt).toBeInstanceOf(Date);
    expect(r).toMatchObject({ totalFiles: 2, totalBytes: 8, truncated: false, partial: false });
    expect(JSON.stringify(r)).not.toContain("kepler");
    const capped = await f.ws.listMemory({ dir, runAs: null, maxFiles: 1 });
    expect(capped).toMatchObject({ totalFiles: 2, totalBytes: 8, truncated: true });
    expect(capped.files).toHaveLength(1);
    // the folder itself must be a real folder inside the data directory
    await expect(f.ws.listMemory({ dir: path.join(dir, "linked-dir"), runAs: null })).rejects.toMatchObject({
      code: "confinement",
    });
    await expect(f.ws.listMemory({ dir: f.tmp, runAs: null })).rejects.toMatchObject({ code: "confinement" });
  });
});

describe("memory history as the run user", () => {
  let f: Fixture;
  let root: string;
  let ada: string;
  let log: string;
  const runAs = { uid: 61001, gid: 61001 };
  beforeAll(async () => {
    const pre = makeFixture();
    const fake = path.join(pre.tmp, "setpriv");
    log = path.join(pre.tmp, "setpriv.log");
    writeFileSync(
      fake,
      `#!/bin/sh\necho "$*" >> '${log}'\nwhile [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n`,
    );
    chmodSync(fake, 0o755);
    const python = path.join(pre.tmp, "python3");
    writeFileSync(python, '#!/bin/sh\nshift 4\nexec "$@"\n');
    chmodSync(python, 0o755);
    writeFileSync(log, "");
    const launcher = createLocalLauncher({ bins: { setpriv: fake, python } });
    f = { ...pre, ws: createWorkspaces({ dataDir: pre.data, launcher }) };
    root = path.join(f.data, "memory", "space1");
    ada = (await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null })).dir;
  });
  afterAll(() => f.cleanup());

  test.skipIf(process.platform === "win32")("undo writes the files back as the run user", async () => {
    writeFileSync(path.join(ada, "MEMORY.md"), "before\n");
    await f.ws.commitMemory({ root, message: "base" });
    writeFileSync(path.join(ada, "MEMORY.md"), "after\n");
    const bad = (await f.ws.commitMemory({ root, message: "run" })).sha!;
    writeFileSync(log, "");
    const r = await f.ws.undoMemory({ root, dir: "ada", sha: bad, runAs });
    expect(r.ok).toBe(true);
    expect(readFileSync(path.join(ada, "MEMORY.md"), "utf8")).toBe("before\n");
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("61001");
    expect(calls).toContain("/usr/bin/tee");
    expect(calls).toContain("/bin/mv");
  });

  // GNU find's -printf: the workspace image (Linux) has it, macOS's find does not.
  test.skipIf(process.platform !== "linux")("listing walks the folder as the run user", async () => {
    writeFileSync(path.join(ada, "MEMORY.md"), "12345");
    symlinkSync(f.tmp, path.join(ada, "out"));
    writeFileSync(log, "");
    const r = await f.ws.listMemory({ dir: ada, runAs });
    expect(r.files.map((x) => [x.path, x.bytes])).toEqual([["MEMORY.md", 5]]);
    expect(readFileSync(log, "utf8")).toContain("/usr/bin/find -P");
  });
});
