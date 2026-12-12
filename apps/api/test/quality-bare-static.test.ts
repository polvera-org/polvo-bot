import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { bareStatic, blamedLines, mirrorGit } from "../src/quality/bare-static.js";

it("reads exact bare objects and blames only modified source lines, excluding bulk commits", async () => {
  const directory = mkdtempSync(join(tmpdir(), "quality-git-"));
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
    const merge = { fullName: "acme/app", mergedAt: new Date(), prNumber: 1, baseSha, headSha: mergeSha, mergeSha };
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
