// Folder guards (guard.ts): the state of a checkout's files before a run that must change nothing,
// the check after it, and the way back. Bytes are kept as they are (no line-end or filter
// conversion), only the paths the run changed are touched, the checkout's own `.git` is left
// alone, and what cannot be proven is refused, never guessed.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { isWorkspaceError } from "../src/index.js";
import { makeFixture, newCheckout, sh, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(() => {
  f = makeFixture();
});
afterAll(() => f.cleanup());

/** Every file of a folder but `.git` folders: its bytes (a link's target) and its x bit. */
function filesOf(dir: string, rel = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(path.join(dir, rel))) {
    if (name === ".git") continue;
    const r = rel ? `${rel}/${name}` : name;
    const full = path.join(dir, r);
    const st = lstatSync(full);
    if (st.isDirectory()) Object.assign(out, filesOf(dir, r));
    else if (st.isSymbolicLink()) out[r] = `link:${readlinkSync(full)}`;
    else out[r] = `${(st.mode & 0o100) !== 0 ? "x" : "-"}:${readFileSync(full).toString("base64")}`;
  }
  return out;
}

/** A checkout with uncommitted work: a tracked change, new files, CRLF bytes, a link, an x bit. */
async function dirty() {
  const c = await newCheckout(f);
  const at = (p: string) => path.join(c.checkoutPath, p);
  writeFileSync(at("README.md"), "hello, edited\n");
  writeFileSync(at(".gitattributes"), "* text=auto eol=lf\n");
  mkdirSync(at("notes"));
  writeFileSync(at("notes/crlf.txt"), "one\r\ntwo\r\n");
  writeFileSync(at("notes/keep.txt"), "keep\n");
  writeFileSync(at("run.sh"), "#!/bin/sh\necho hi\n");
  chmodSync(at("run.sh"), 0o755);
  symlinkSync("notes/keep.txt", at("link"));
  return { c, at };
}

describe("folder guards", () => {
  test("an unchanged folder: nothing changed, and close removes the guard's copy", async () => {
    const { c } = await dirty();
    const g = await f.ws.guardFolder(c);
    expect(existsSync(g.dir)).toBe(true);
    expect(await g.changed()).toEqual([]);
    await g.restore();
    await g.close();
    expect(existsSync(g.dir)).toBe(false);
  });

  test("every kind of change is put back byte for byte; the agent's .git is untouched", async () => {
    const { c, at } = await dirty();
    const before = filesOf(c.checkoutPath);
    const index = readFileSync(at(".git/index"));
    const head = readFileSync(at(".git/HEAD"), "utf8");
    const g = await f.ws.guardFolder(c);

    writeFileSync(at("README.md"), "changed by the ask\n");
    writeFileSync(at("notes/crlf.txt"), "one\ntwo\n");
    writeFileSync(at("src/app.ts"), "export const a = 2;\n");
    chmodSync(at("run.sh"), 0o644);
    unlinkSync(at("notes/keep.txt"));
    unlinkSync(at("link"));
    symlinkSync("README.md", at("link"));
    writeFileSync(at("added.txt"), "new\n");
    mkdirSync(at("made/deep"), { recursive: true });
    writeFileSync(at("made/deep/x.md"), "x\n");
    // A file where a file was, made a folder.
    unlinkSync(at(".gitattributes"));
    mkdirSync(at(".gitattributes"));
    writeFileSync(at(".gitattributes/inner"), "x\n");

    expect((await g.changed()).sort()).toEqual(
      [".gitattributes", ".gitattributes/inner", "README.md", "added.txt", "link", "made/deep/x.md", "notes/crlf.txt", "notes/keep.txt", "run.sh", "src/app.ts"].sort(),
    );
    await g.restore();
    expect(filesOf(c.checkoutPath)).toEqual(before);
    expect(await g.changed()).toEqual([]);
    expect(readFileSync(at(".git/index")).equals(index)).toBe(true);
    expect(readFileSync(at(".git/HEAD"), "utf8")).toBe(head);
    await g.close();
  });

  test("ignored files and polvo's own folder are not compared", async () => {
    const { c, at } = await dirty();
    const g = await f.ws.guardFolder(c);
    mkdirSync(at("node_modules"), { recursive: true });
    writeFileSync(at("node_modules/x.js"), "x\n");
    mkdirSync(at(".polvo/scratch"), { recursive: true });
    writeFileSync(at(".polvo/scratch/n.txt"), "n\n");
    expect(await g.changed()).toEqual([]);
    await g.close();
  });

  test("a folder with a file it cannot take is not guarded: refused, and no copy is left", async () => {
    const { c, at } = await dirty();
    mkdirSync(at("sub"));
    sh(at("sub"), "init", "-q");
    const err = await f.ws.guardFolder(c).catch((e: unknown) => e);
    expect(isWorkspaceError(err, "refused")).toBe(true);
    const guards = path.join(c.mirrorPath, "polvo", "guard");
    expect(existsSync(guards) ? readdirSync(guards) : []).toEqual([]);
    rmSync(at("sub"), { recursive: true, force: true });
  });

  test("a change it cannot prove is refused and the folder left as it is", async () => {
    const { c, at } = await dirty();
    const g = await f.ws.guardFolder(c);
    writeFileSync(at("README.md"), "changed by the ask\n");
    mkdirSync(at("sub"));
    sh(at("sub"), "init", "-q");
    const after = filesOf(c.checkoutPath);
    expect(await g.changed()).toEqual(expect.arrayContaining(["README.md", "sub"]));
    const err = await g.restore().catch((e: unknown) => e);
    expect(isWorkspaceError(err, "refused")).toBe(true);
    // Nothing guessed: not even the file it could have put back.
    expect(filesOf(c.checkoutPath)).toEqual(after);
    await g.close();
  });

  test("a folder swapped for a link outside the checkout: refused, nothing written through it", async () => {
    const { c, at } = await dirty();
    const g = await f.ws.guardFolder(c);
    const outside = mkdtempSync(path.join(os.tmpdir(), "guard-outside-"));
    try {
      rmSync(at("src"), { recursive: true, force: true });
      symlinkSync(outside, at("src"));
      expect(await g.changed()).toEqual(expect.arrayContaining(["src", "src/app.ts"]));
      const err = await g.restore().catch((e: unknown) => e);
      expect(isWorkspaceError(err, "refused")).toBe(true);
      expect((err as Error).message).toContain("outside the checkout");
      // Nothing written outside, and the folder left as it is.
      expect(readdirSync(outside)).toEqual([]);
      expect(lstatSync(at("src")).isSymbolicLink()).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
      await g.close();
    }
  });
});
