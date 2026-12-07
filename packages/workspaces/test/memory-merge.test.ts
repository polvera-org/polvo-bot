// memoryTree, copyMemory, replaceMemory and restoreMemory (agent merge, #261): what an agent merge
// needs of the memory repository. The run-user cases use a stand-in for setpriv that drops nothing:
// it runs what follows `--` as the test's own user and logs its arguments (as in
// memory-history.test.ts).
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { createLocalLauncher } from "@polvo/kernel/harness";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { MEMORY_MERGE_MAX_BYTES, MEMORY_MERGE_MAX_FILES, createWorkspaces } from "../src/index.js";
import { makeFixture, sh, type Fixture } from "./helpers.js";

/** Every entry under `dir` (files with their text, links with their target), by path; none: {}. */
function contents(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  const visit = (rel: string) => {
    for (const name of readdirSync(path.join(dir, rel)).sort()) {
      const child = rel ? `${rel}/${name}` : name;
      const st = lstatSync(path.join(dir, child));
      if (st.isSymbolicLink()) out[child] = "<link>";
      else if (st.isDirectory()) visit(child);
      else out[child] = readFileSync(path.join(dir, child), "utf8");
    }
  };
  visit("");
  return out;
}

/** Writes `files` under `dir`, making folders. */
function put(dir: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
}

describe("memory operations of an agent merge", () => {
  let f: Fixture;
  let root: string;
  let ada: string;
  let bea: string;
  let scratch: string;
  let n = 0;
  beforeAll(async () => {
    f = makeFixture();
    root = path.join(f.data, "memory", "space1");
    ada = (await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null })).dir;
    bea = (await f.ws.ensureMemory({ root, agentSlug: "bea", gid: null })).dir;
    scratch = path.join(f.data, "scratch", "space1");
    mkdirSync(scratch, { recursive: true });
  });
  afterAll(() => f.cleanup());

  const head = () => sh(root, "rev-parse", "HEAD");
  const commit = async (message: string) => (await f.ws.commitMemory({ root, message })).sha;
  /** A fresh draft output folder of a chat: `<scratch>/cN/.polvo/merge/out/memory`. */
  const draft = (files: Record<string, string>) => {
    const dir = path.join(scratch, `c${++n}`, ".polvo", "merge", "out", "memory");
    mkdirSync(dir, { recursive: true });
    put(dir, files);
    return dir;
  };
  const copyTarget = () => path.join(scratch, `c${++n}`, ".polvo", "merge", "from", "memory");

  test("memoryTree: the folder's committed tree, unmoved by another agent's change, moved by its own", async () => {
    // Nothing committed yet: the seeded empty MEMORY.md is no committed file.
    const empty = await f.ws.memoryTree({ root, dir: "ada" });
    expect(empty.tree).toBeNull();
    put(ada, { "MEMORY.md": "# Ada\n- tea\n" });
    const first = await f.ws.memoryTree({ root, dir: "ada" });
    expect(first.commit).toBe(head());
    expect(first.tree).toBe(sh(root, "rev-parse", "HEAD:ada"));
    // What was uncommitted in the folder is committed first, alone.
    expect(sh(root, "show", "--name-only", "--format=", "HEAD")).toBe("ada/MEMORY.md");

    put(bea, { "MEMORY.md": "# Bea\n" });
    const again = await f.ws.memoryTree({ root, dir: "ada" });
    expect(again).toEqual(first);
    // Bea's edit is still hers to commit.
    expect(sh(root, "status", "--porcelain")).toContain("bea/");

    put(ada, { "notes.md": "more\n" });
    const moved = await f.ws.memoryTree({ root, dir: "ada" });
    expect(moved.tree).not.toBe(first.tree);
    expect(moved.commit).not.toBe(first.commit);
    await commit("bea");
  });

  test("copyMemory: nested files, links, dot-files and sensitive files skipped and counted; an earlier copy replaced", async () => {
    put(bea, {
      "MEMORY.md": "# Bea\n- see notes\n",
      "notes/plan.md": "plan\n",
      "notes/deep/far.md": "far\n",
      ".hidden.md": "dot\n",
      "notes/server.pem": "not a real key\n",
    });
    symlinkSync(f.tmp, path.join(bea, "outside"));
    const to = copyTarget();
    const r = await f.ws.copyMemory({ root, dir: "bea", to, runAs: null });
    expect(r.files).toEqual(["MEMORY.md", "notes/deep/far.md", "notes/plan.md"]);
    expect(r.skipped).toBe(3);
    expect(contents(to)).toEqual({
      "MEMORY.md": "# Bea\n- see notes\n",
      "notes/deep/far.md": "far\n",
      "notes/plan.md": "plan\n",
    });

    // A second copy replaces the first: what went from the folder goes, a stray file too.
    rmSync(path.join(bea, "notes", "plan.md"));
    put(bea, { "later.md": "later\n" });
    put(to, { "stray.md": "left by the run\n", ".stray": "dot\n" });
    const again = await f.ws.copyMemory({ root, dir: "bea", to, runAs: null });
    expect(again.files).toEqual(["MEMORY.md", "later.md", "notes/deep/far.md"]);
    expect(contents(to)).toEqual({
      "MEMORY.md": "# Bea\n- see notes\n",
      "later.md": "later\n",
      "notes/deep/far.md": "far\n",
    });
    rmSync(path.join(bea, "outside"));
    await commit("bea notes");
  });

  test("replaceMemory: the folder equals the draft, as one commit of that folder alone; again is a no-op", async () => {
    put(ada, { "MEMORY.md": "# Ada\n- tea\n- one\n", "keep.md": "keep v1\n", "gone.md": "gone\n" });
    await commit("ada before");
    // Bea's uncommitted edit stays out of Ada's commit.
    put(bea, { "MEMORY.md": "# Bea\n- uncommitted\n" });
    const before = head();
    const from = draft({
      "MEMORY.md": "# Merged\n- tea\n- coffee\n",
      "keep.md": "keep v2\n",
      "added/x.md": "new\n",
      ".dot.md": "dot\n",
      "credentials.json": "{}\n",
    });
    symlinkSync(f.tmp, path.join(from, "linked"));
    const r = await f.ws.replaceMemory({
      root,
      dir: "ada",
      from,
      runAs: null,
      message: "Agent merge",
    });
    expect(r.sha).toBe(head());
    // notes.md: left by the memoryTree case, not in the draft.
    expect([...r.files].sort()).toEqual([
      "MEMORY.md",
      "added/x.md",
      "gone.md",
      "keep.md",
      "notes.md",
    ]);
    expect(contents(ada)).toEqual({
      "MEMORY.md": "# Merged\n- tea\n- coffee\n",
      "added/x.md": "new\n",
      "keep.md": "keep v2\n",
    });
    expect(sh(root, "rev-parse", "HEAD^")).toBe(before);
    expect(sh(root, "log", "-1", "--format=%s")).toBe("Agent merge");
    const changed = sh(root, "show", "--name-only", "--format=", "HEAD").split("\n");
    expect(changed.every((p) => p.startsWith("ada/"))).toBe(true);
    expect(sh(root, "status", "--porcelain")).toContain("bea/MEMORY.md");

    const again = await f.ws.replaceMemory({
      root,
      dir: "ada",
      from,
      runAs: null,
      message: "Agent merge",
    });
    expect(again).toMatchObject({ sha: null, files: [] });
    expect(head()).toBe(r.sha);
    await commit("bea");
  });

  test("replaceMemory removes what is not in the draft: dot-files, links and empty folders too", async () => {
    put(ada, { ".scratch.md": "agent's own dot-file\n", "empty/deeper/x.md": "x\n" });
    symlinkSync(f.tmp, path.join(ada, "link"));
    rmSync(path.join(ada, "empty", "deeper", "x.md"));
    const from = draft({ "MEMORY.md": "# Only\n" });
    await f.ws.replaceMemory({ root, dir: "ada", from, runAs: null, message: "only" });
    expect(contents(ada)).toEqual({ "MEMORY.md": "# Only\n" });
    expect(existsSync(path.join(ada, "empty"))).toBe(false);
  });

  test("restoreMemory: after a replace and a later edit of the same lines, the folder is back exactly, as a new commit", async () => {
    put(ada, {
      "MEMORY.md": "# Ada\n- line one\n- line two\n",
      "kept.md": "kept\n",
      "sub/a.md": "a\n",
    });
    const snapshot = await f.ws.memoryTree({ root, dir: "ada" });
    const from = draft({ "MEMORY.md": "# Merged\n- LINE ONE\n", "merged.md": "merged\n" });
    await f.ws.replaceMemory({ root, dir: "ada", from, runAs: null, message: "merge" });
    put(ada, { "MEMORY.md": "# Merged\n- LINE ONE edited later\n", "later.md": "later\n" });
    await commit("a later run");
    const before = head();
    const r = await f.ws.restoreMemory({
      root,
      dir: "ada",
      commit: snapshot.commit!,
      runAs: null,
      message: "Undo agent merge",
    });
    expect(r.sha).toBe(head());
    expect(sh(root, "rev-parse", "HEAD^")).toBe(before);
    expect(sh(root, "rev-parse", "HEAD:ada")).toBe(snapshot.tree);
    expect(contents(ada)).toEqual({
      "MEMORY.md": "# Ada\n- line one\n- line two\n",
      "kept.md": "kept\n",
      "sub/a.md": "a\n",
    });
    expect([...r.files].sort()).toEqual([
      "MEMORY.md",
      "kept.md",
      "later.md",
      "merged.md",
      "sub/a.md",
    ]);
    // The history is never rewritten: the merge's commit is still there.
    expect(sh(root, "log", "--format=%s", "-4")).toContain("merge");

    const again = await f.ws.restoreMemory({
      root,
      dir: "ada",
      commit: snapshot.commit!,
      runAs: null,
    });
    expect(again).toMatchObject({ sha: null, files: [] });
  });

  test("restoreMemory to a commit where the folder held nothing empties it", async () => {
    const cyd = (await f.ws.ensureMemory({ root, agentSlug: "cyd", gid: null })).dir;
    const none = head();
    put(cyd, { "MEMORY.md": "# Cyd\n", "x.md": "x\n" });
    await commit("cyd");
    const r = await f.ws.restoreMemory({ root, dir: "cyd", commit: none, runAs: null });
    expect(r.sha).toBe(head());
    expect(contents(cyd)).toEqual({});
    expect(() => sh(root, "rev-parse", "--verify", "-q", "HEAD:cyd")).toThrow();
  });

  test("restoreMemory puts a dot-folder back exactly: a file added in it since goes", async () => {
    const eve = (await f.ws.ensureMemory({ root, agentSlug: "eve", gid: null })).dir;
    put(eve, {
      "MEMORY.md": "# Eve\n",
      ".notes/a.md": "a\n",
      "sub/.deep/c.md": "c\n",
    });
    const snapshot = await f.ws.memoryTree({ root, dir: "eve" });
    expect(sh(root, "ls-tree", "-r", "--name-only", "HEAD", "--", "eve")).toContain(
      "eve/.notes/a.md",
    );
    put(eve, {
      ".notes/a.md": "a edited\n",
      ".notes/b.md": "b, added since\n",
      "sub/.deep/d.md": "d, added since\n",
    });
    await commit("eve later");
    const r = await f.ws.restoreMemory({
      root,
      dir: "eve",
      commit: snapshot.commit!,
      runAs: null,
    });
    expect(r.sha).toBe(head());
    expect(contents(eve)).toEqual({
      "MEMORY.md": "# Eve\n",
      ".notes/a.md": "a\n",
      "sub/.deep/c.md": "c\n",
    });
    expect(sh(root, "rev-parse", "HEAD:eve")).toBe(snapshot.tree);
    expect([...r.files].sort()).toEqual([".notes/a.md", ".notes/b.md", "sub/.deep/d.md"]);

    const again = await f.ws.restoreMemory({
      root,
      dir: "eve",
      commit: snapshot.commit!,
      runAs: null,
    });
    expect(again).toMatchObject({ sha: null, files: [] });
    expect(contents(eve)).toEqual({
      "MEMORY.md": "# Eve\n",
      ".notes/a.md": "a\n",
      "sub/.deep/c.md": "c\n",
    });
  });

  describe("refusals write nothing", () => {
    /** Ada's folder, the repository's head and every draft folder, to compare after a refusal. */
    const state = () => ({ ada: contents(ada), head: head(), scratch: contents(scratch) });

    test("a draft without MEMORY.md", async () => {
      const from = draft({ "notes.md": "no index\n" });
      const was = state();
      await expect(
        f.ws.replaceMemory({ root, dir: "ada", from, runAs: null, message: "m" }),
      ).rejects.toMatchObject({
        code: "refused",
      });
      expect(state()).toEqual(was);
    });

    test("a draft folder that is not there, named as the draft's (the engine tells it from the agent's)", async () => {
      const from = path.join(scratch, `c${++n}`, ".polvo", "merge", "out", "memory");
      const was = state();
      await expect(
        f.ws.replaceMemory({ root, dir: "ada", from, runAs: null, message: "m" }),
      ).rejects.toMatchObject({
        code: "notfound",
        message: "draft memory folder does not exist",
      });
      const withIndex = draft({ "MEMORY.md": "# M\n" });
      await expect(
        f.ws.replaceMemory({ root, dir: "nobody", from: withIndex, runAs: null, message: "m" }),
      ).rejects.toMatchObject({
        code: "notfound",
        message: "agent memory folder does not exist",
      });
      expect({ ...state(), scratch: undefined }).toEqual({ ...was, scratch: undefined });
    });

    test("a root outside the data folder", async () => {
      const outside = path.join(f.tmp, "elsewhere");
      mkdirSync(path.join(outside, "ada"), { recursive: true });
      sh(outside, "init", "-q");
      const from = draft({ "MEMORY.md": "# M\n" });
      const was = state();
      const calls = [
        () => f.ws.memoryTree({ root: outside, dir: "ada" }),
        () => f.ws.copyMemory({ root: outside, dir: "ada", to: copyTarget(), runAs: null }),
        () => f.ws.replaceMemory({ root: outside, dir: "ada", from, runAs: null, message: "m" }),
        () => f.ws.restoreMemory({ root: outside, dir: "ada", commit: was.head, runAs: null }),
      ];
      for (const call of calls) await expect(call()).rejects.toMatchObject({ code: "confinement" });
      expect(state()).toEqual(was);
      expect(contents(path.join(outside, "ada"))).toEqual({});
    });

    test("a link in place of the agent folder or of the copy's target", async () => {
      const real = path.join(f.data, "elsewhere-memory");
      put(real, { "MEMORY.md": "# not an agent folder\n" });
      symlinkSync(real, path.join(root, "lnk"));
      const from = draft({ "MEMORY.md": "# M\n" });
      const was = state();
      const calls = [
        () => f.ws.memoryTree({ root, dir: "lnk" }),
        () => f.ws.copyMemory({ root, dir: "lnk", to: copyTarget(), runAs: null }),
        () => f.ws.replaceMemory({ root, dir: "lnk", from, runAs: null, message: "m" }),
        () => f.ws.restoreMemory({ root, dir: "lnk", commit: was.head, runAs: null }),
      ];
      for (const call of calls) await expect(call()).rejects.toMatchObject({ code: "confinement" });
      expect(contents(real)).toEqual({ "MEMORY.md": "# not an agent folder\n" });
      rmSync(path.join(root, "lnk"));

      // The copy's target a link, or outside the data folder.
      const target = copyTarget();
      mkdirSync(path.dirname(target), { recursive: true });
      symlinkSync(real, target);
      await expect(
        f.ws.copyMemory({ root, dir: "ada", to: target, runAs: null }),
      ).rejects.toMatchObject({
        code: "confinement",
      });
      const away = path.join(f.tmp, "away");
      await expect(
        f.ws.copyMemory({ root, dir: "ada", to: away, runAs: null }),
      ).rejects.toMatchObject({
        code: "confinement",
      });
      // Nor into the memory repository itself.
      await expect(
        f.ws.copyMemory({ root, dir: "ada", to: path.join(bea, "copy"), runAs: null }),
      ).rejects.toMatchObject({
        code: "confinement",
      });
      expect(existsSync(away)).toBe(false);
      expect(existsSync(path.join(bea, "copy"))).toBe(false);
      expect(contents(real)).toEqual({ "MEMORY.md": "# not an agent folder\n" });
      expect({ ...state(), scratch: undefined }).toEqual({ ...was, scratch: undefined });
    });

    test("past the file limit or the size limit", async () => {
      const many: Record<string, string> = { "MEMORY.md": "# Many\n" };
      for (let i = 0; i < MEMORY_MERGE_MAX_FILES; i++) many[`n/${i}.md`] = `${i}\n`;
      const tooMany = draft(many);
      const big = draft({ "MEMORY.md": "# Big\n" });
      // Sparse: the size counts, not the disk.
      writeFileSync(path.join(big, "huge.md"), "");
      truncateSync(path.join(big, "huge.md"), MEMORY_MERGE_MAX_BYTES + 1);
      const was = state();
      for (const from of [tooMany, big])
        await expect(
          f.ws.replaceMemory({ root, dir: "ada", from, runAs: null, message: "m" }),
        ).rejects.toMatchObject({
          code: "toolarge",
        });
      expect(state()).toEqual(was);

      // A copy of a folder past the limit.
      const dee = (await f.ws.ensureMemory({ root, agentSlug: "dee", gid: null })).dir;
      writeFileSync(path.join(dee, "huge.md"), "");
      truncateSync(path.join(dee, "huge.md"), MEMORY_MERGE_MAX_BYTES + 1);
      const to = copyTarget();
      await expect(f.ws.copyMemory({ root, dir: "dee", to, runAs: null })).rejects.toMatchObject({
        code: "toolarge",
      });
      expect(existsSync(to)).toBe(false);
      rmSync(path.join(dee, "huge.md"));
    });

    test("an unknown commit, and a folder name that is not a slug", async () => {
      const was = state();
      await expect(
        f.ws.restoreMemory({ root, dir: "ada", commit: "a".repeat(40), runAs: null }),
      ).rejects.toMatchObject({ code: "notfound" });
      await expect(
        f.ws.restoreMemory({ root, dir: "ada", commit: "HEAD", runAs: null }),
      ).rejects.toMatchObject({
        code: "config",
      });
      await expect(f.ws.memoryTree({ root, dir: "../ada" })).rejects.toMatchObject({
        code: "config",
      });
      expect(state()).toEqual(was);
    });
  });
});

describe("memory operations of an agent merge, as the run user", () => {
  let f: Fixture;
  let root: string;
  let ada: string;
  let log: string;
  // The stand-in setpriv drops nothing, so the run user is the test's own: what is checked is that
  // every write goes through it with these ids, and that what it writes is that user's.
  const runAs = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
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
    ada = (await f.ws.ensureMemory({ root, agentSlug: "ada", gid: null, runAs })).dir;
  });
  afterAll(() => f.cleanup());

  /** The setpriv calls since the last time, one per call (a call's arguments may hold line breaks). */
  const calls = () => {
    const text = readFileSync(log, "utf8");
    writeFileSync(log, "");
    return text.split(/\n(?=--reuid=)/).filter(Boolean);
  };
  const wrote = (lines: string[], bin: string) =>
    lines.some((l) => l.startsWith(`--reuid=${runAs.uid} `) && l.includes(` ${bin} `));

  // GNU find's -printf: the workspace image (Linux) has it, macOS's find does not.
  test.skipIf(process.platform !== "linux")(
    "replace, restore and copy write as the run user, who owns the files",
    async () => {
      put(ada, { "MEMORY.md": "# Ada\n", "old.md": "old\n" });
      const snapshot = await f.ws.memoryTree({ root, dir: "ada" });
      const from = path.join(f.data, "scratch", "c1", ".polvo", "merge", "out", "memory");
      put(from, { "MEMORY.md": "# Merged\n", "new/x.md": "x\n" });
      calls();
      const r = await f.ws.replaceMemory({ root, dir: "ada", from, runAs, message: "merge" });
      expect(r.sha).not.toBeNull();
      const replaced = calls();
      expect(wrote(replaced, "/usr/bin/tee")).toBe(true);
      expect(wrote(replaced, "/bin/rm")).toBe(true);
      for (const p of ["MEMORY.md", "new/x.md"])
        expect(statSync(path.join(ada, p)).uid).toBe(runAs.uid);

      const back = await f.ws.restoreMemory({
        root,
        dir: "ada",
        commit: snapshot.commit!,
        runAs,
        message: "undo",
      });
      expect(back.sha).not.toBeNull();
      expect(wrote(calls(), "/usr/bin/tee")).toBe(true);
      expect(contents(ada)).toEqual({ "MEMORY.md": "# Ada\n", "old.md": "old\n" });
      for (const p of ["MEMORY.md", "old.md"])
        expect(statSync(path.join(ada, p)).uid).toBe(runAs.uid);

      const to = path.join(f.data, "scratch", "c2", ".polvo", "merge", "from", "memory");
      await f.ws.copyMemory({ root, dir: "ada", to, runAs });
      const copied = calls();
      expect(wrote(copied, "/usr/bin/find -P")).toBe(true);
      expect(wrote(copied, "/usr/bin/tee")).toBe(true);
      expect(statSync(path.join(to, "old.md")).uid).toBe(runAs.uid);

      // A run user who owns none of the files: each is another owner's, committed already. The
      // host must not read it for that user, so none is copied, at its committed version or any.
      expect(sh(root, "ls-tree", "-r", "--name-only", "HEAD", "--", "ada")).toContain("ada/old.md");
      const stranger = { uid: runAs.uid + 1, gid: runAs.gid };
      const away = path.join(f.data, "scratch", "c3", ".polvo", "merge", "from", "memory");
      const foreign = await f.ws.copyMemory({ root, dir: "ada", to: away, runAs: stranger });
      expect(foreign).toEqual({ files: [], skipped: 2 });
      expect(contents(away)).toEqual({});
    },
  );
});
