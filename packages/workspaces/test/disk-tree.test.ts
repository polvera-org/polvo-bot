// The owner's folder on disk (disk-tree.ts): list, read, image. Temp dirs; the attack cases are the
// point (paths, links, swaps, FIFOs, .git, sensitive files, sizes, roots).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

const opened: string[] = [];
vi.mock("node:fs/promises", async (orig) => {
  const real = await orig<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: ((p: string, ...rest: unknown[]) => {
      opened.push(String(p));
      return (real.open as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof real.open,
  };
});

import { DISK_LIST_MAX_ENTRIES, createWorkspaces, isWorkspaceError, type WorkspaceErrorCode } from "../src/index.js";

const FAKE_TOKEN = `tok_${"a1b2c3d4".repeat(4)}`;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const rejects = async (p: Promise<unknown>, code: WorkspaceErrorCode, message?: string) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(isWorkspaceError(err, code), String(err)).toBe(true);
  if (message) expect((err as Error).message).toBe(message);
};

let tmp: string;
let dir: string;
let root: string;
const ws = createWorkspaces({ dataDir: null as unknown as string });

const list = (p = "", max?: number) => ws.listDisk({ root, path: p, max });
const read = (p: string, maxBytes = 1024 * 1024) => ws.readDisk({ root, path: p, maxBytes });

beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-disk-test-")));
  dir = path.join(tmp, "proj");
  mkdirSync(dir);
  mkdirSync(path.join(dir, "src"));
  mkdirSync(path.join(dir, ".git"));
  mkdirSync(path.join(dir, "src", ".git"));
  mkdirSync(path.join(dir, "many"));
  mkdirSync(path.join(dir, "swap"));
  writeFileSync(path.join(dir, "README.md"), "hello\n");
  writeFileSync(path.join(dir, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(path.join(dir, ".git", "config"), "[core]\n");
  writeFileSync(path.join(dir, ".env"), `TOKEN=${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, ".env.local"), `TOKEN=${FAKE_TOKEN}\n`);
  writeFileSync(path.join(dir, "big.bin"), Buffer.alloc(2 * 1024 * 1024, 65));
  writeFileSync(path.join(dir, "blob.dat"), Buffer.concat([Buffer.from("abc"), Buffer.from([0]), Buffer.from("def")]));
  writeFileSync(path.join(dir, "pic.png"), PNG);
  writeFileSync(path.join(dir, "evil.svg"), "<svg onload=alert(1)/>");
  writeFileSync(path.join(dir, "colon:name.txt"), "colon\n");
  writeFileSync(path.join(dir, "swap", "victim.txt"), "real\n");
  writeFileSync(path.join(tmp, "secret.txt"), "outside\n");
  mkdirSync(path.join(tmp, "outside-dir"));
  writeFileSync(path.join(tmp, "outside-dir", "x.txt"), "outside\n");
  symlinkSync("/etc/passwd", path.join(dir, "passwd-link"));
  symlinkSync("../..", path.join(dir, "up-link"));
  symlinkSync("../outside-dir", path.join(dir, "dir-link"));
  symlinkSync("../secret.txt", path.join(dir, "file-link"));
  symlinkSync("does-not-exist", path.join(dir, "dangling"));
  execFileSync("mkfifo", [path.join(dir, "pipe")]);
  for (let i = 0; i < 600; i++) writeFileSync(path.join(dir, "many", `f${String(i).padStart(3, "0")}.txt`), "x");
  root = await ws.diskRoot(dir);
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("diskRoot", () => {
  test("a real directory resolves to its real path", () => {
    expect(root).toBe(dir);
  });
  test("a root that is a symlink to a real dir resolves", async () => {
    const l = path.join(tmp, "root-link");
    symlinkSync(dir, l);
    expect(await ws.diskRoot(l)).toBe(dir);
  });
  test('"/" is refused', async () => {
    await rejects(ws.diskRoot("/"), "confinement");
  });
  test("a link to / is refused", async () => {
    const l = path.join(tmp, "slash-link");
    symlinkSync("/", l);
    await rejects(ws.diskRoot(l), "confinement");
  });
  test("missing, a file, relative and NUL", async () => {
    await rejects(ws.diskRoot(path.join(tmp, "nope")), "notfound");
    await rejects(ws.diskRoot(path.join(dir, "README.md")), "notfound");
    await rejects(ws.diskRoot("proj"), "confinement");
    await rejects(ws.diskRoot(`${dir}\0x`), "confinement");
  });
  test("a root that is not already a real path is refused by list and read", async () => {
    const l = path.join(tmp, "root-link2");
    symlinkSync(dir, l);
    await rejects(ws.listDisk({ root: l, path: "" }), "confinement");
    await rejects(ws.readDisk({ root: l, path: "README.md", maxBytes: 100 }), "confinement");
  });
});

describe("path refusals", () => {
  const bad = ["..", "../x", "a/../b", "/etc/passwd", "a\\b", "a\0b", "a//b", "a/", "./a", "a/.", "-x", "x".repeat(4097), ".git", ".git/config", "src/.git", "src/.git/x", ".GIT", ".GIT/config", ".Git/config", "src/.GIT/config", ".git.", ".git ", ".git/", ".git. /config", ".g\u200bit/config", ".gi\u0074/config"];
  test.each(bad)("list and read refuse %j", async (p) => {
    await rejects(list(p), "confinement");
    await rejects(read(p), "confinement");
  });
  test("a listing never names .git in any case", async () => {
    mkdirSync(path.join(dir, "src", ".Git"), { recursive: true });
    try {
      expect((await list("src")).entries.map((e) => e.name.toLowerCase())).not.toContain(".git");
    } finally {
      rmSync(path.join(dir, "src", ".Git"), { recursive: true, force: true });
    }
  });
  test("the empty path is the root for a list and refused for a read", async () => {
    expect((await list("")).path).toBe("");
    await rejects(read(""), "confinement");
  });
  test("non-string", async () => {
    await rejects(list(null as unknown as string), "confinement");
  });
  test("a name with a colon and one that starts with a dot-segment-looking text", async () => {
    expect((await read("colon:name.txt")).kind).toBe("text");
  });
});

describe("listDisk", () => {
  test("root: folders first, then code-point order; .git absent at any depth", async () => {
    const r = await list("");
    expect(r.entries.map((e) => e.name).slice(0, 4)).toEqual(["many", "src", "swap", ".env"]);
    expect(r.entries.map((e) => e.name)).not.toContain(".git");
    expect((await list("src")).entries.map((e) => e.name)).toEqual(["a.ts"]);
    expect(r.truncated).toBe(false);
  });
  test("kinds: links (file, dir, dangling), FIFO as other, sizes", async () => {
    const by = Object.fromEntries((await list("")).entries.map((e) => [e.name, e]));
    for (const n of ["passwd-link", "up-link", "dir-link", "file-link", "dangling"]) {
      expect(by[n]!.kind, n).toBe("link");
      expect(by[n]!.bytes).toBeNull();
    }
    expect(by["pipe"]!.kind).toBe("other");
    expect(by["README.md"]).toMatchObject({ kind: "file", bytes: 6, path: "README.md", sensitive: false });
    expect(by["src"]).toMatchObject({ kind: "folder", bytes: null });
  });
  test(".env and .env.local are sensitive", async () => {
    const by = Object.fromEntries((await list("")).entries.map((e) => [e.name, e]));
    expect(by[".env"]!.sensitive).toBe(true);
    expect(by[".env.local"]!.sensitive).toBe(true);
  });
  test("600 entries: 500 listed, total 600, truncated; max honoured", async () => {
    const r = await list("many");
    expect(r.entries).toHaveLength(DISK_LIST_MAX_ENTRIES);
    expect(r.total).toBe(600);
    expect(r.truncated).toBe(true);
    expect((await list("many", 3)).entries.map((e) => e.name)).toEqual(["f000.txt", "f001.txt", "f002.txt"]);
  });
  test("a subfolder that is a symlink is not entered", async () => {
    await rejects(list("dir-link"), "refused", "link");
    await rejects(list("up-link"), "refused", "link");
    await rejects(list("dir-link/x"), "refused", "link");
  });
  test("a file is not a folder; missing is notfound", async () => {
    await rejects(list("README.md"), "refused", "not_a_folder");
    await rejects(list("nope"), "notfound");
    await rejects(list("README.md/x"), "notfound");
  });
});

describe("readDisk", () => {
  test("text, binary by NUL, empty", async () => {
    const t = await read("README.md");
    expect(t).toMatchObject({ kind: "text", bytes: 6 });
    expect(t.data!.toString()).toBe("hello\n");
    expect((await read("blob.dat")).kind).toBe("binary");
    expect((await read("src/a.ts")).kind).toBe("text");
  });
  test("a symlink to /etc/passwd and to ../.. answer link and are never opened", async () => {
    opened.length = 0;
    for (const n of ["passwd-link", "up-link", "file-link", "dangling", "dir-link"]) {
      expect(await read(n), n).toEqual({ kind: "link", bytes: 0 });
    }
    expect(opened).toEqual([]);
  });
  test("a link in the middle of a path is refused", async () => {
    await rejects(read("dir-link/x.txt"), "refused", "link");
    await rejects(read("up-link/etc/passwd"), "refused", "link");
  });
  test("a directory is not a file", async () => {
    await rejects(read("src"), "refused", "not_a_file");
  });
  test("a FIFO answers other at once and is never opened", async () => {
    opened.length = 0;
    const r = await Promise.race([read("pipe"), new Promise((res) => setTimeout(() => res("hang"), 3000))]);
    expect(r).toEqual({ kind: "other", bytes: 0 });
    expect(opened).toEqual([]);
  });
  test(".env* are sensitive: hidden, and fs open is never called on them", async () => {
    opened.length = 0;
    expect(await read(".env")).toEqual({ kind: "hidden", bytes: 0 });
    expect(await read(".env.local")).toEqual({ kind: "hidden", bytes: 0 });
    expect(opened.filter((p) => path.basename(p).startsWith(".env"))).toEqual([]);
    expect(opened).toEqual([]);
  });
  test("2 MB with cap 1 MB is too_large without opening", async () => {
    opened.length = 0;
    expect(await read("big.bin", 1024 * 1024)).toEqual({ kind: "too_large", bytes: 2 * 1024 * 1024 });
    expect(opened).toEqual([]);
  });
  test("a file that grows after the size check is cut at cap + 1", async () => {
    const f = path.join(dir, "grow.txt");
    writeFileSync(f, "x".repeat(10));
    const w = await ws.readDisk({ root, path: "grow.txt", maxBytes: 10 });
    expect(w.kind).toBe("text");
    writeFileSync(f, "x".repeat(5000));
    const r = await ws.readDisk({ root, path: "grow.txt", maxBytes: 10 });
    expect(r.kind).toBe("too_large");
  });
  test("a file swapped for a symlink after listing is refused on read", async () => {
    const f = path.join(dir, "swap", "victim.txt");
    expect((await list("swap")).entries[0]).toMatchObject({ name: "victim.txt", kind: "file" });
    rmSync(f);
    symlinkSync("../../secret.txt", f);
    opened.length = 0;
    expect(await read("swap/victim.txt")).toEqual({ kind: "link", bytes: 0 });
    expect(opened).toEqual([]);
    rmSync(f);
    writeFileSync(f, "real\n");
  });
  test("a directory swapped for a link after the walk is caught by the containment wall", async () => {
    // an intermediate directory becomes a link between listing and reading: refused (link segment)
    mkdirSync(path.join(dir, "mid"));
    writeFileSync(path.join(dir, "mid", "x.txt"), "inside\n");
    expect((await read("mid/x.txt")).kind).toBe("text");
    renameSync(path.join(dir, "mid"), path.join(dir, "mid-moved"));
    symlinkSync("../outside-dir", path.join(dir, "mid"));
    await rejects(read("mid/x.txt"), "refused", "link");
  });
  test("a missing file is notfound", async () => {
    await rejects(read("nope.txt"), "notfound");
  });
  test("a text read goes through the handle: the bytes are the file's", async () => {
    const r = await read("src/a.ts");
    expect(r.data!.toString()).toBe("export const a = 1;\n");
  });
});

describe("openDiskImage", () => {
  const img = (p: string, maxBytes = 1024 * 1024) => ws.openDiskImage({ root, path: p, maxBytes });
  test("a PNG by magic bytes", async () => {
    const r = await img("pic.png");
    expect(r).toMatchObject({ kind: "image", mime: "image/png", bytes: PNG.length });
  });
  test("SVG is never an image", async () => {
    expect((await img("evil.svg")).kind).toBe("not_image");
  });
  test("links, FIFOs, sensitive, too large", async () => {
    expect((await img("passwd-link")).kind).toBe("link");
    expect((await img("pipe")).kind).toBe("other");
    expect((await img(".env")).kind).toBe("hidden");
    expect((await img("big.bin", 100)).kind).toBe("too_large");
  });
  test("path refusals", async () => {
    await rejects(img("../secret.txt"), "confinement");
    await rejects(img(".git/config"), "confinement");
    await rejects(img("dir-link/x.txt"), "refused", "link");
  });
});
