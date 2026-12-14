// Git status of the owner's folder (disk-git.ts): real temp repositories. The attack cases are the
// point: names that look like options, a repository's own config trying to run things, no writes.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createLocalLauncher, type ExecSpec } from "@polvo/kernel/harness";
import { afterAll, beforeEach, describe, expect, test } from "vitest";

import { createWorkspaces } from "../src/index.js";
import { parseStatus } from "../src/disk-git.js";
import { sh, shStatus } from "./helpers.js";

let n = 0;
let calls: string[][] = [];
const inner = createLocalLauncher();
const launcher = { ...inner, exec: (spec: ExecSpec) => (calls.push([...spec.argv]), inner.exec(spec)) };
const ws = createWorkspaces({ dataDir: null as unknown as string, launcher });

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-diskgit-test-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  calls = [];
});

/** A repository with `README.md`, `src/app.ts` and `old.txt` committed on main. */
async function repo(commit = true): Promise<string> {
  const d = path.join(tmp, `r${++n}`);
  mkdirSync(d);
  sh(d, "init", "-q", "-b", "main");
  if (commit) {
    mkdirSync(path.join(d, "src"));
    writeFileSync(path.join(d, "README.md"), "hello\n");
    writeFileSync(path.join(d, "src", "app.ts"), "export const a = 1;\n");
    writeFileSync(path.join(d, "old.txt"), "old content\n");
    writeFileSync(path.join(d, ".gitignore"), "ignored.log\nbuild/\n");
    sh(d, "add", "-A");
    sh(d, "commit", "-q", "-m", "init");
  }
  return ws.diskRoot(d);
}
const status = (root: string) => ws.gitStatus({ root });
const commit = (d: string, msg: string) => {
  writeFileSync(path.join(d, `c-${msg}.txt`), msg);
  sh(d, "add", "-A");
  sh(d, "commit", "-q", "-m", msg);
};

describe("gitStatus", () => {
  test("clean", async () => {
    const root = await repo();
    const r = (await status(root))!;
    expect(r.summary).toMatchObject({ branch: "main", upstream: null, ahead: null, behind: null, changed: 0, untracked: 0, conflicted: 0, partial: false });
    expect(r.summary.head).toBe(sh(root, "rev-parse", "HEAD"));
    expect(r.byPath.size).toBe(0);
  });

  test("modified, added (staged), deleted, untracked", async () => {
    const root = await repo();
    writeFileSync(path.join(root, "README.md"), "changed\n");
    writeFileSync(path.join(root, "new-staged.txt"), "n\n");
    sh(root, "add", "new-staged.txt");
    sh(root, "rm", "-q", "old.txt");
    writeFileSync(path.join(root, "src", "untracked.ts"), "u\n");
    writeFileSync(path.join(root, "ignored.log"), "log\n");
    const r = (await status(root))!;
    expect(Object.fromEntries(r.byPath)).toEqual({
      "README.md": "modified",
      "new-staged.txt": "added",
      "old.txt": "deleted",
      "src/untracked.ts": "untracked",
    });
    expect(r.summary).toMatchObject({ changed: 3, untracked: 1, conflicted: 0 });
  });

  test("deleted in the work tree only", async () => {
    const root = await repo();
    rmSync(path.join(root, "old.txt"));
    expect((await status(root))!.byPath.get("old.txt")).toBe("deleted");
  });

  test("a rename counts as modified at its new path", async () => {
    const root = await repo();
    sh(root, "mv", "old.txt", "renamed.txt");
    const r = (await status(root))!;
    expect(r.byPath.get("renamed.txt")).toBe("modified");
    expect(r.byPath.has("old.txt")).toBe(false);
    expect(r.summary.changed).toBe(1);
  });

  test("conflicted (a real merge conflict)", async () => {
    const root = await repo();
    sh(root, "checkout", "-q", "-b", "other");
    writeFileSync(path.join(root, "README.md"), "other side\n");
    sh(root, "commit", "-q", "-am", "other");
    sh(root, "checkout", "-q", "main");
    writeFileSync(path.join(root, "README.md"), "main side\n");
    sh(root, "commit", "-q", "-am", "main");
    expect(shStatus(root, "merge", "other")).not.toBe(0);
    const r = (await status(root))!;
    expect(r.byPath.get("README.md")).toBe("conflicted");
    expect(r.summary.conflicted).toBe(1);
  });

  test("ahead 2 / behind 1 against a local bare origin; upstream named", async () => {
    const root = await repo();
    const origin = path.join(tmp, `origin${n}.git`);
    sh(tmp, "clone", "-q", "--bare", root, origin);
    sh(root, "remote", "add", "origin", origin);
    sh(root, "fetch", "-q", "origin");
    sh(root, "branch", "-q", "--set-upstream-to=origin/main", "main");
    const other = path.join(tmp, `other${n}`);
    sh(tmp, "clone", "-q", origin, other);
    commit(other, "remote-1");
    sh(other, "push", "-q", "origin", "main");
    sh(root, "fetch", "-q", "origin");
    commit(root, "local-1");
    commit(root, "local-2");
    const r = (await status(root))!;
    expect(r.summary).toMatchObject({ branch: "main", upstream: "origin/main", ahead: 2, behind: 1 });
  });

  test("no upstream: ahead and behind null", async () => {
    const root = await repo();
    const s = (await status(root))!.summary;
    expect(s.upstream).toBeNull();
    expect(s.ahead).toBeNull();
    expect(s.behind).toBeNull();
  });

  test("detached head: branch null, head set", async () => {
    const root = await repo();
    commit(root, "second");
    sh(root, "checkout", "-q", "--detach", "HEAD~1");
    const s = (await status(root))!.summary;
    expect(s.branch).toBeNull();
    expect(s.head).toBe(sh(root, "rev-parse", "HEAD"));
  });

  test("no commits: head null, branch named, untracked listed", async () => {
    const root = await repo(false);
    writeFileSync(path.join(root, "a.txt"), "a\n");
    const r = (await status(root))!;
    expect(r.summary).toMatchObject({ branch: "main", head: null, untracked: 1 });
    expect(r.byPath.get("a.txt")).toBe("untracked");
  });

  test("not a repository: null, also inside someone else's repository", async () => {
    const plain = path.join(tmp, `plain${++n}`);
    mkdirSync(plain);
    expect(await status(await ws.diskRoot(plain))).toBeNull();
    const parent = await repo();
    const inner = path.join(parent, "nested-not-a-repo");
    mkdirSync(inner);
    writeFileSync(path.join(inner, "x.txt"), "x");
    expect(await status(await ws.diskRoot(inner))).toBeNull();
    expect(await ws.headBlob({ root: await ws.diskRoot(inner), path: "x.txt", maxBytes: 100 })).toBeNull();
    expect([...(await ws.checkIgnored({ root: await ws.diskRoot(inner), paths: ["x.txt"] }))]).toEqual([]);
  });

  test(".git as a file or a link is not a repository", async () => {
    const real = await repo();
    const a = path.join(tmp, `gitfile${++n}`);
    mkdirSync(a);
    writeFileSync(path.join(a, ".git"), `gitdir: ${path.join(real, ".git")}\n`);
    expect(await status(await ws.diskRoot(a))).toBeNull();
    const b = path.join(tmp, `gitlink${++n}`);
    mkdirSync(b);
    symlinkSync(path.join(real, ".git"), path.join(b, ".git"));
    expect(await status(await ws.diskRoot(b))).toBeNull();
  });

  test("names that look like options, with a space, unicode and a newline", async () => {
    const root = await repo();
    const names = ["--output=x", "-c", "a b", "ü.md", "line\nbreak.txt", "--help", "-n"];
    for (const f of names) writeFileSync(path.join(root, f), "x\n");
    const r = (await status(root))!;
    for (const f of names) expect(r.byPath.get(f), JSON.stringify(f)).toBe("untracked");
    expect(existsSync(path.join(root, "x"))).toBe(false);
    // tracked, then modified
    sh(root, "add", "--", ...names);
    sh(root, "commit", "-q", "-m", "odd");
    for (const f of names) appendFileSync(path.join(root, f), "more\n");
    const m = (await status(root))!;
    for (const f of names) expect(m.byPath.get(f), JSON.stringify(f)).toBe("modified");
  });

  test("a repository whose config sets hooksPath, fsmonitor and a pager: none of them runs", async () => {
    const root = await repo();
    const marker = path.join(tmp, `marker${n}`);
    const script = path.join(tmp, `evil${n}.sh`);
    writeFileSync(script, `#!/bin/sh\necho ran >> '${marker}'\ncat\n`);
    chmodSync(script, 0o755);
    const hooks = path.join(tmp, `hooks${n}`);
    mkdirSync(hooks);
    for (const h of ["pre-commit", "post-checkout", "post-index-change", "reference-transaction"]) {
      writeFileSync(path.join(hooks, h), `#!/bin/sh\necho ran >> '${marker}'\n`);
      chmodSync(path.join(hooks, h), 0o755);
    }
    appendFileSync(
      path.join(root, ".git", "config"),
      `[core]\n\thooksPath = ${hooks}\n\tfsmonitor = ${script}\n\tpager = ${script}\n[pager]\n\tstatus = true\n`,
    );
    writeFileSync(path.join(root, "README.md"), "changed\n");
    const r = (await status(root))!;
    expect(r.byPath.get("README.md")).toBe("modified");
    await ws.checkIgnored({ root, paths: ["README.md"] });
    await ws.headBlob({ root, path: "README.md", maxBytes: 100 });
    expect(existsSync(marker)).toBe(false);
  });

  test("a clean filter named by the folder's attributes does not run during status", async () => {
    const root = await repo();
    const marker = path.join(tmp, `filter-marker${n}`);
    const script = path.join(tmp, `filter${n}.sh`);
    writeFileSync(script, `#!/bin/sh\necho ran >> '${marker}'\ncat\n`);
    chmodSync(script, 0o755);
    appendFileSync(path.join(root, ".git", "config"), `[filter "x"]\n\tclean = ${script}\n`);
    writeFileSync(path.join(root, ".gitattributes"), "* filter=x\n");
    sh(root, "add", ".gitattributes");
    sh(root, "commit", "-q", "-m", "attrs");
    rmSync(marker, { force: true });
    writeFileSync(path.join(root, "README.md"), "changed\n");
    const r = (await status(root))!;
    expect(r.byPath.get("README.md")).toBe("modified");
    expect(existsSync(marker)).toBe(false);
  });

  test("status leaves .git/index unchanged", async () => {
    const root = await repo();
    const idx = path.join(root, ".git", "index");
    // make the index stale: touch a tracked file so a plain `git status` would refresh the index
    const old = new Date(Date.now() - 60_000);
    utimesSync(path.join(root, "README.md"), old, old);
    sh(root, "update-index", "--refresh");
    utimesSync(path.join(root, "README.md"), new Date(), new Date());
    const before = statSync(idx);
    await new Promise((r) => setTimeout(r, 20));
    await status(root);
    await status(root);
    const after = statSync(idx);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.ino).toBe(before.ino);
    expect(after.size).toBe(before.size);
  });

  test("fixed argv: git runs with the hardened options and no path is an argv element", async () => {
    const root = await repo();
    writeFileSync(path.join(root, "--output=x"), "x\n");
    await status(root);
    await ws.checkIgnored({ root, paths: ["--output=x", "src/app.ts"] });
    await ws.headBlob({ root, path: "src/app.ts", maxBytes: 1000 });
    const gits = calls.filter((a) => path.basename(a[0]!) === "git");
    expect(gits.length).toBeGreaterThanOrEqual(4);
    for (const a of gits) {
      expect(a.some((x) => x.includes("--output=x") || x.includes("app.ts") || x.includes("README"))).toBe(false);
      expect(a).toContain("--no-pager");
      expect(a).toContain("--no-optional-locks");
      expect(a).toContain(`--git-dir=${path.join(root, ".git")}`);
      expect(a).toContain(`--work-tree=${root}`);
    }
    expect(gits[0]).toEqual(expect.arrayContaining(["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all", "--ignore-submodules=dirty", "core.untrackedCache=false"]));
  });
});

describe("parseStatus", () => {
  test("a cut output drops its last, possibly half-written, record", () => {
    const out = "# branch.head main\0? a.txt\0? b.tx";
    const r = parseStatus(out, true);
    expect([...r.byPath.keys()]).toEqual(["a.txt"]);
    expect(r.partial).toBe(true);
    expect(r.summary.partial).toBe(true);
    expect(parseStatus(out, false).byPath.has("b.tx")).toBe(true);
  });
  test("garbage lines are ignored", () => {
    const r = parseStatus("1 x\0u y\0# branch.ab nonsense\0zzz\0", false);
    expect(r.byPath.size).toBe(0);
    expect(r.summary.ahead).toBeNull();
  });
});

describe("checkIgnored", () => {
  test("ignored files and folders, not tracked or plain ones", async () => {
    const root = await repo();
    writeFileSync(path.join(root, "ignored.log"), "x");
    mkdirSync(path.join(root, "build"));
    writeFileSync(path.join(root, "build", "o.js"), "x");
    const ig = await ws.checkIgnored({ root, paths: ["ignored.log", "build", "README.md", "src", "build/o.js", "missing.txt"] });
    expect([...ig].sort()).toEqual(["build", "build/o.js", "ignored.log"]);
  });
  test("a tracked file that matches an ignore rule is not ignored", async () => {
    const root = await repo();
    writeFileSync(path.join(root, "ignored.log"), "x");
    sh(root, "add", "-f", "ignored.log");
    expect((await ws.checkIgnored({ root, paths: ["ignored.log"] })).size).toBe(0);
  });
  test("option-looking and odd names go by stdin", async () => {
    const root = await repo();
    appendFileSync(path.join(root, ".gitignore"), "--output=x\na b\nline*\n");
    for (const f of ["--output=x", "a b", "line\nbreak"]) writeFileSync(path.join(root, f), "x");
    const ig = await ws.checkIgnored({ root, paths: ["--output=x", "a b", "line\nbreak"] });
    expect([...ig].sort()).toEqual(["--output=x", "a b", "line\nbreak"].sort());
    expect(existsSync(path.join(root, "x"))).toBe(false);
  });
  test("a bad path is refused, an empty list is empty", async () => {
    const root = await repo();
    for (const p of ["../x", "/etc/passwd", "a/../b", ".git/config", "a\0b", ""])
      await expect(ws.checkIgnored({ root, paths: [p] })).rejects.toMatchObject({ code: "confinement" });
    expect((await ws.checkIgnored({ root, paths: [] })).size).toBe(0);
  });
});

describe("headBlob", () => {
  test("the committed version of a deleted file", async () => {
    const root = await repo();
    rmSync(path.join(root, "old.txt"));
    const b = (await ws.headBlob({ root, path: "old.txt", maxBytes: 1000 }))!;
    expect(b).toMatchObject({ kind: "text", bytes: 12 });
    expect(b.data!.toString()).toBe("old content\n");
  });
  test("a modified file reads as committed, in a subfolder and with odd names", async () => {
    const root = await repo();
    writeFileSync(path.join(root, "src", "app.ts"), "changed\n");
    expect((await ws.headBlob({ root, path: "src/app.ts", maxBytes: 1000 }))!.data!.toString()).toBe("export const a = 1;\n");
    for (const f of ["a b", "ü.md", "colon:x.txt"]) {
      writeFileSync(path.join(root, f), `v-${f}\n`);
    }
    sh(root, "add", "--", "a b", "ü.md", "colon:x.txt");
    sh(root, "commit", "-q", "-m", "odd");
    for (const f of ["a b", "ü.md", "colon:x.txt"]) {
      rmSync(path.join(root, f));
      expect((await ws.headBlob({ root, path: f, maxBytes: 1000 }))!.data!.toString()).toBe(`v-${f}\n`);
    }
  });
  test("binary, too large (size checked before reading), missing, untracked, a folder", async () => {
    const root = await repo();
    writeFileSync(path.join(root, "b.dat"), Buffer.from([1, 0, 2]));
    writeFileSync(path.join(root, "big.txt"), "x".repeat(5000));
    sh(root, "add", "-A");
    sh(root, "commit", "-q", "-m", "more");
    expect((await ws.headBlob({ root, path: "b.dat", maxBytes: 1000 }))!.kind).toBe("binary");
    calls = [];
    expect(await ws.headBlob({ root, path: "big.txt", maxBytes: 1000 })).toEqual({ kind: "too_large", bytes: 5000 });
    expect(calls.filter((a) => a.includes("--batch")).length).toBe(0);
    expect(await ws.headBlob({ root, path: "nope.txt", maxBytes: 1000 })).toBeNull();
    writeFileSync(path.join(root, "untracked.txt"), "u");
    expect(await ws.headBlob({ root, path: "untracked.txt", maxBytes: 1000 })).toBeNull();
    expect(await ws.headBlob({ root, path: "src", maxBytes: 1000 })).toBeNull();
  });
  test("sensitive paths are refused without asking git", async () => {
    const root = await repo();
    writeFileSync(path.join(root, ".env"), "TOKEN=tok_abcdefgh\n");
    sh(root, "add", "-f", ".env");
    sh(root, "commit", "-q", "-m", "env");
    calls = [];
    expect(await ws.headBlob({ root, path: ".env", maxBytes: 1000 })).toEqual({ kind: "hidden", bytes: 0 });
    expect(await ws.headBlob({ root, path: ".env.local", maxBytes: 1000 })).toEqual({ kind: "hidden", bytes: 0 });
    expect(calls.length).toBe(0);
  });
  test("no commits, a newline name and bad paths", async () => {
    const root = await repo(false);
    expect(await ws.headBlob({ root, path: "a.txt", maxBytes: 1000 })).toBeNull();
    expect(await ws.headBlob({ root, path: "a\nb", maxBytes: 1000 })).toBeNull();
    for (const p of ["", "../x", "/etc/passwd", ".git/config", "-x"])
      await expect(ws.headBlob({ root, path: p, maxBytes: 1000 })).rejects.toMatchObject({ code: "confinement" });
  });
  test("a gitlink answers submodule", async () => {
    const root = await repo();
    sh(root, "update-index", "--add", "--cacheinfo", `160000,${sh(root, "rev-parse", "HEAD")},vendor/lib`);
    sh(root, "commit", "-q", "-m", "gitlink");
    expect(await ws.headBlob({ root, path: "vendor/lib", maxBytes: 1000 })).toEqual({ kind: "submodule", bytes: 0 });
  });
});
