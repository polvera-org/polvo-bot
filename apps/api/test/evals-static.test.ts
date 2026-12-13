import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

import { bareStatic, blamedLines, mirrorGit } from "../src/evals/static.js";

it("reads exact bare objects and blames only modified source lines, excluding bulk commits", async () => {
  const directory = mkdtempSync(join(tmpdir(), "evals-git-"));
  const tree = join(directory, "tree");
  const mirror = join(directory, "mirror.git");
  const git = (...args: string[]) => execFileSync("git", [
    "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-C", tree, ...args,
  ], { encoding: "utf8" }).trim();
  function commit(message: string) {
    git("add", "--all");
    git("commit", "--quiet", "-m", message);
    return git("rev-parse", "HEAD");
  }
  try {
    execFileSync("git", ["init", "--quiet", tree]);
    writeFileSync(join(tree, "sample.ts"), "export const before = 1;\n");
    writeFileSync(join(tree, "sample.test.ts"), "export const beforeTest = 1;\n");
    const original = commit("change");
    for (let n = 0; n < 31; n++) writeFileSync(join(tree, `bulk-${n}.ts`), "const bulk = true;\n");
    const baseSha = commit("bulk");
    const after = Array.from({ length: 502 }, (_, i) => `export const value${i} = ${i};`).join("\n");
    writeFileSync(join(tree, "sample.ts"), after + "\n");
    writeFileSync(join(tree, "sample.test.ts"), "export const afterTest = 2;\n");
    writeFileSync(join(tree, "bulk-0.ts"), "const bulk = false;\n");
    const mergeSha = commit("fix");
    execFileSync("git", ["-c", "protocol.file.allow=always", "clone", "--quiet", "--bare", tree, mirror]);
    const read = (await mirrorGit(mirror))!;
    const merge = { version: mergeSha, baseVersion: baseSha };
    expect(await bareStatic(read, merge)).toMatchObject({
      eslint: null, importGraph: null, largeFilesGrown: 1,
      largeFiles: [{ path: "sample.ts", linesBefore: 1, linesAfter: 502, linesDelta: 501 }],
    });
    expect(await blamedLines(read, merge, 3)).toEqual([null, original]);
    expect(await blamedLines(read, merge, 2)).toBeNull();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("measures through the source's files and stops at its cap", async () => {
  const { remoteStatic } = await import("../src/evals/static.js");
  const big = Array.from({ length: 501 }, (_, i) => `export const v${i} = ${i};`).join("\n");
  const subject = { source: "s", ref: "r", version: "b".repeat(40), baseVersion: "a".repeat(40), kind: "code_change", at: new Date(), meta: {} };
  const space = { id: "space", schemaName: "x" } as never;
  const files = [
    { path: "a.ts", before: null, after: "a.ts" },
    { path: "b.rs", before: "old.rs", after: "b.rs" },
    { path: "README.md", before: "README.md", after: "README.md" },
  ];
  const fileText = vi.fn((_space, _subject, _version: string, path: string) => Promise.resolve(path === "a.ts" ? big : "fn x() {}"));
  const source = { id: "s", canonicalRef: () => null, confirm: () => Promise.resolve(null), content: () => Promise.resolve({ status: "empty" as const }),
    defectLinks: () => Promise.resolve([]), changedFiles: () => Promise.resolve(files), fileText };
  expect(await remoteStatic(source, space, subject)).toMatchObject({
    lang: "ts", largeFilesGrown: 1, largeFiles: [{ path: "a.ts", linesBefore: 0, linesAfter: 501, linesDelta: 501 }],
  });
  expect(fileText).toHaveBeenCalledWith(space, subject, subject.baseVersion, "old.rs");
  expect(fileText).not.toHaveBeenCalledWith(space, subject, expect.anything(), "README.md");
  const many = Array.from({ length: 41 }, (_, i) => ({ path: `f${i}.ts`, before: null, after: `f${i}.ts` }));
  expect(await remoteStatic({ ...source, changedFiles: () => Promise.resolve(many) }, space, subject)).toBeNull();
  expect(await remoteStatic({ ...source, changedFiles: () => Promise.resolve(null) }, space, subject)).toBeNull();
  const { changedFiles: _drop, ...bare } = source;
  expect(await remoteStatic(bare, space, subject)).toBeNull();
});
