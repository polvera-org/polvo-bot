// Folder trees (tree.ts): list a directory and read a blob of a mirror at a commit. Real git
// repositories in a temp data dir; the attack cases are the point (paths, links, submodules,
// sensitive files, sizes, revs, the mirror itself).
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createLocalLauncher, type ExecSpec } from "@polvo/kernel/harness";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { TREE_LIST_MAX_ENTRIES, createWorkspaces, isWorkspaceError, type WorkspaceErrorCode } from "../src/index.js";
import { makeFixture, sh, type Fixture } from "./helpers.js";

const FAKE_TOKEN = `tok_${"a1b2c3d4".repeat(4)}`;
const BIG = 2 * 1024 * 1024;

const rejects = async (p: Promise<unknown>, code: WorkspaceErrorCode, message?: string) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(isWorkspaceError(err, code), String(err)).toBe(true);
  if (message) expect((err as Error).message).toBe(message);
};

let f: Fixture;
let mirror: string;
let sha: string;
let calls: string[][];

beforeAll(() => {
  const inner = createLocalLauncher();
  calls = [];
  const launcher = { ...inner, exec: (spec: ExecSpec) => (calls.push([...spec.argv]), inner.exec(spec)) } as typeof inner;
  f = makeFixture();
  f.ws = createWorkspaces({ dataDir: f.data, allowLocalRemotes: true, launcher });
  const o = f.owner;
  mkdirSync(path.join(o, "config"));
  mkdirSync(path.join(o, ".aws"));
  mkdirSync(path.join(o, "dir with space"));
  mkdirSync(path.join(o, "many"));
  writeFileSync(path.join(o, ".env"), `TOKEN=${FAKE_TOKEN}\n`);
  writeFileSync(path.join(o, "id_rsa"), `${FAKE_TOKEN}\n`);
  writeFileSync(path.join(o, "config", "credentials.json"), `{"t":"${FAKE_TOKEN}"}\n`);
  writeFileSync(path.join(o, ".aws", "config"), `${FAKE_TOKEN}\n`);
  writeFileSync(path.join(o, "colon:name.txt"), "colon\n");
  writeFileSync(path.join(o, "dir with space", "a b.txt"), "space\n");
  writeFileSync(path.join(o, "big.bin"), Buffer.alloc(BIG, 65));
  writeFileSync(path.join(o, "blob.dat"), Buffer.concat([Buffer.from("abc"), Buffer.from([0]), Buffer.from("def")]));
  writeFileSync(path.join(o, "late-nul.txt"), Buffer.concat([Buffer.alloc(9000, 97), Buffer.from([0])]));
  writeFileSync(path.join(o, "empty.txt"), "");
  writeFileSync(path.join(o, "-dash.txt"), "dash\n");
  symlinkSync("/etc/passwd", path.join(o, "passwd-link"));
  symlinkSync("../../", path.join(o, "up-link"));
  symlinkSync("src", path.join(o, "src-link"));
  for (let i = 0; i < 600; i++) writeFileSync(path.join(o, "many", `f${String(i).padStart(3, "0")}.txt`), "x");
  sh(o, "add", "-A");
  sh(o, "commit", "-q", "-m", "more");
  // a submodule entry without a real second repository: a gitlink in the index
  sh(o, "update-index", "--add", "--cacheinfo", `160000,${sh(o, "rev-parse", "HEAD")},vendor/lib`);
  sh(o, "commit", "-q", "-m", "gitlink");
  sha = sh(o, "rev-parse", "HEAD");
});
afterAll(() => f.cleanup());

async function mirrorPath(): Promise<string> {
  if (mirror) return mirror;
  mirror = path.join(f.data, "repos", "space1", "tree.git");
  mkdirSync(path.dirname(mirror), { recursive: true });
  await f.ws.createMirror({ source: { kind: "path", path: f.owner }, mirrorPath: mirror, gid: null });
  return mirror;
}
const list = async (p: string, rev = "main", max?: number) =>
  f.ws.listTree({ mirrorPath: await mirrorPath(), rev, path: p, max });
const read = async (p: string, maxBytes = 1024 * 1024, rev = "main") =>
  f.ws.readBlob({ mirrorPath: await mirrorPath(), rev, path: p, maxBytes });

describe("listTree", () => {
  test("root: folders first, then by name in code-point order; no .git", async () => {
    const r = await list("");
    expect(r.sha).toBe(sha);
    const names = r.entries.map((e) => e.name);
    expect(names.slice(0, 6)).toEqual([".aws", "config", "dir with space", "many", "src", "vendor"]);
    expect(names.slice(6)).toEqual([...names.slice(6)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(names).not.toContain(".git");
    expect(r.entries.find((e) => e.name === "README.md")).toMatchObject({ kind: "file", bytes: 6, path: "README.md" });
    expect(r.entries.find((e) => e.name === "src")).toMatchObject({ kind: "folder", bytes: null });
  });

  test("a sha works as rev; a missing branch or sha is notfound", async () => {
    expect((await list("src", sha)).entries.map((e) => e.path)).toEqual(["src/app.ts"]);
    await rejects(list("", "nope"), "notfound");
    await rejects(list("", "0".repeat(40)), "notfound");
  });

  test("names with a colon and a space", async () => {
    expect((await list("")).entries.find((e) => e.name === "colon:name.txt")).toMatchObject({ kind: "file" });
    expect((await list("dir with space")).entries).toMatchObject([{ name: "a b.txt", path: "dir with space/a b.txt" }]);
    expect((await read("colon:name.txt")).data?.toString()).toBe("colon\n");
    expect((await read("dir with space/a b.txt")).data?.toString()).toBe("space\n");
  });

  test("symlinks are links, never followed; a gitlink is a submodule", async () => {
    const root = (await list("")).entries;
    expect(root.find((e) => e.name === "passwd-link")).toMatchObject({ kind: "link" });
    expect(root.find((e) => e.name === "up-link")).toMatchObject({ kind: "link" });
    expect(root.find((e) => e.name === "src-link")).toMatchObject({ kind: "link" });
    expect((await list("vendor")).entries).toMatchObject([{ name: "lib", kind: "submodule", bytes: null }]);
    // not a folder, whatever they point at; and nothing is found through them
    await rejects(list("src-link"), "refused", "not_a_folder");
    await rejects(list("up-link"), "refused", "not_a_folder");
    await rejects(list("vendor/lib"), "refused", "not_a_folder");
    await rejects(list("src-link/app.ts"), "notfound");
    await rejects(read("src-link/app.ts"), "notfound");
  });

  test("sensitive paths are listed with sensitive: true", async () => {
    const root = (await list("")).entries;
    expect(root.find((e) => e.name === ".env")?.sensitive).toBe(true);
    expect(root.find((e) => e.name === "id_rsa")?.sensitive).toBe(true);
    expect(root.find((e) => e.name === "README.md")?.sensitive).toBe(false);
    expect((await list("config")).entries[0]).toMatchObject({ name: "credentials.json", sensitive: true });
    expect((await list(".aws")).entries[0]).toMatchObject({ name: "config", sensitive: true });
  });

  test("600 entries: 500 listed, total 600, truncated", async () => {
    const r = await list("many");
    expect(TREE_LIST_MAX_ENTRIES).toBe(500);
    expect(r.entries).toHaveLength(500);
    expect(r).toMatchObject({ total: 600, truncated: true });
    expect(r.entries[0]!.name).toBe("f000.txt");
    expect(await list("many", "main", 10)).toMatchObject({ total: 600, truncated: true });
    expect(await list("src")).toMatchObject({ total: 1, truncated: false });
  });

  test("missing path is notfound; a file is not_a_folder", async () => {
    await rejects(list("nope"), "notfound");
    await rejects(list("src/nope/deeper"), "notfound");
    await rejects(list("README.md"), "refused", "not_a_folder");
  });
});

describe("readBlob", () => {
  test("text: bytes, sha, data; empty file", async () => {
    const r = await read("README.md");
    expect(r).toMatchObject({ kind: "text", bytes: 6 });
    expect(r.data?.toString()).toBe("hello\n");
    expect(r.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(await read("empty.txt")).toMatchObject({ kind: "text", bytes: 0 });
  });

  test("a NUL in the first 8 KiB is binary; a later one is not", async () => {
    expect((await read("blob.dat")).kind).toBe("binary");
    expect((await read("blob.dat")).data).toBeInstanceOf(Buffer);
    expect((await read("late-nul.txt")).kind).toBe("text");
  });

  test("a 2 MB file with maxBytes 1 MB is too_large and its blob is never read", async () => {
    await mirrorPath();
    calls.length = 0;
    const r = await read("big.bin", 1024 * 1024);
    expect(r).toMatchObject({ kind: "too_large", bytes: BIG });
    expect(r.data).toBeUndefined();
    expect(calls.some((a) => a.includes("cat-file"))).toBe(false);
    // over a bigger cap it is read, whole
    expect((await read("big.bin", 4 * 1024 * 1024)).data?.length).toBe(BIG);
  });

  test("links and submodules answer their kind and are never read", async () => {
    await mirrorPath();
    calls.length = 0;
    expect(await read("passwd-link")).toMatchObject({ kind: "link", bytes: "/etc/passwd".length });
    expect(await read("up-link")).toMatchObject({ kind: "link" });
    expect(await read("vendor/lib")).toMatchObject({ kind: "submodule" });
    expect((await read("passwd-link")).data).toBeUndefined();
    expect(calls.some((a) => a.includes("cat-file"))).toBe(false);
  });

  test(".env, id_rsa, credentials.json, .aws/config are hidden and never read", async () => {
    await mirrorPath();
    for (const p of [".env", "id_rsa", "config/credentials.json", ".aws/config"]) {
      calls.length = 0;
      const r = await read(p);
      expect(r.kind, p).toBe("hidden");
      expect(r.data, p).toBeUndefined();
      expect(calls.some((a) => a.includes("cat-file") && a.includes("blob")), p).toBe(false);
      expect(JSON.stringify(r)).not.toContain(FAKE_TOKEN);
    }
  });

  test("missing is notfound; a folder is not_a_file", async () => {
    await rejects(read("nope.txt"), "notfound");
    await rejects(read("src"), "refused", "not_a_file");
  });
});

describe("path refusals", () => {
  const bad: Array<[string, string]> = [
    ["parent segment", "../x"],
    ["parent in the middle", "src/../../x"],
    ["parent alone", ".."],
    ["dot segment", "./README.md"],
    ["absolute", "/etc/passwd"],
    ["backslash", "src\\app.ts"],
    ["NUL", "src/app.ts\0"],
    ["empty segment", "src//app.ts"],
    ["trailing slash", "src/"],
    ["leading dash", "-x"],
    ["option-like", "--output=x"],
    ["4097 characters", "a".repeat(4097)],
  ];
  test.each(bad)("%s is refused as confinement by both", async (_n, p) => {
    await rejects(list(p), "confinement");
    await rejects(read(p), "confinement");
  });
  test("4096 characters pass the parser (and are simply not found)", async () => {
    await rejects(list("a".repeat(4096)), "notfound");
  });
  test("the empty path is the root for a listing, never a file", async () => {
    expect((await list("")).path).toBe("");
    await rejects(read(""), "confinement");
  });
  test("a non-string path is refused", async () => {
    await rejects(f.ws.listTree({ mirrorPath: await mirrorPath(), rev: "main", path: undefined as never }), "confinement");
  });
});

describe("rev and mirror confinement", () => {
  test("an option-like or malformed rev is refused and git never runs with it", async () => {
    await mirrorPath();
    for (const rev of ["--output=x", "-x", "", "a..b", "main^", "main:src", "a b"]) {
      calls.length = 0;
      await rejects(list("", rev), "confinement");
      expect(calls.some((a) => a.some((x) => x.includes("--output"))), rev).toBe(false);
    }
    await rejects(read("README.md", 100, "--output=x"), "confinement");
    // a valid-looking name that is no branch is just missing, and never reads HEAD
    await rejects(list("", "HEAD"), "notfound");
  });

  test("a mirror path that is a symlink is confinement", async () => {
    const real = await mirrorPath();
    const link = path.join(f.data, "repos", "space1", "link.git");
    symlinkSync(real, link);
    await rejects(f.ws.listTree({ mirrorPath: link, rev: "main", path: "" }), "confinement");
    await rejects(f.ws.readBlob({ mirrorPath: link, rev: "main", path: "README.md", maxBytes: 10 }), "confinement");
  });

  test("a mirror outside the data dir is confinement", async () => {
    await rejects(f.ws.listTree({ mirrorPath: f.remote, rev: "main", path: "" }), "confinement");
    await rejects(f.ws.listTree({ mirrorPath: "relative.git", rev: "main", path: "" }), "confinement");
  });
});
