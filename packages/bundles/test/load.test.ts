// The loader reads a skill's folder: SKILL.md is the body, every other file ships as `files`.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkBundle } from "@polvo/kernel";

import { SKILL_FILE_MAX_BYTES, SKILL_FILE_PATH_MAX, SKILL_FILES_MAX, SKILL_FILES_MAX_BYTES, loadContent } from "../src/load.js";
import { catalog, sourceHash } from "../src/index.js";

const SKILL_MD = [
  "---",
  "key: core/sample",
  "version: 1",
  "name: Sample",
  "summary: A sample skill.",
  "pitch: Shows the loader.",
  "description: Use this when testing the loader.",
  "tags: [test]",
  "needs: []",
  "---",
  "",
  "Read references/guide.md first.",
  "",
].join("\n");

let root: string;
let outside: string;

/** A content folder with one skill and nothing else; `extra` maps paths in the skill to contents. */
function content(extra: Record<string, string | Buffer> = {}): string {
  for (const dir of ["skills/sample", "agents", "automations"]) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, "team.json"), JSON.stringify({ edges: [] }));
  writeFileSync(join(root, "starters.json"), JSON.stringify({ picks: [] }));
  writeFileSync(join(root, "skills/sample/SKILL.md"), SKILL_MD);
  for (const [path, body] of Object.entries(extra)) {
    const file = join(root, "skills/sample", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  return root + "/";
}

const skillOf = (dir: string) => loadContent(dir).bundle.skills[0]!;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "polvo-bundles-"));
  outside = mkdtempSync(join(tmpdir(), "polvo-bundles-outside-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("skill folders", () => {
  it("refuses a skill folder that is a symlink", () => {
    const dir = content();
    mkdirSync(join(outside, "linked"));
    writeFileSync(join(outside, "linked/SKILL.md"), SKILL_MD.replace("core/sample", "core/linked"));
    symlinkSync(join(outside, "linked"), join(dir, "skills/linked"));
    expect(() => loadContent(dir)).toThrow(/skills\/linked: a skill must be a folder, not a symlink/);
  });

  it("refuses a file directly under skills/", () => {
    const dir = content();
    writeFileSync(join(dir, "skills/README.md"), "x");
    expect(() => loadContent(dir)).toThrow(/skills\/README\.md: a skill must be a folder/);
  });

  it("leaves out names under skills/ that start with a dot", () => {
    const dir = content();
    writeFileSync(join(dir, "skills/.DS_Store"), "x");
    expect(loadContent(dir).bundle.skills.map((s) => s.key)).toEqual(["core/sample"]);
  });
});

describe("skill files", () => {
  it("a skill with only SKILL.md ships no files", () => {
    const s = skillOf(content());
    expect(s.body).toContain("Read references/guide.md first.");
    expect(s.files).toEqual([]);
  });

  it("ships every other file in the folder, nested folders included, sorted by path", () => {
    const s = skillOf(
      content({
        "scripts/check.sh": "#!/bin/sh\necho ok\n",
        "references/guide.md": "# Guide\n",
        "references/deep/notes.md": "notes\n",
        "template.md": "Fill me in.\n",
      }),
    );
    expect(s.files).toEqual([
      { path: "references/deep/notes.md", content: "notes\n" },
      { path: "references/guide.md", content: "# Guide\n" },
      { path: "scripts/check.sh", content: "#!/bin/sh\necho ok\n" },
      { path: "template.md", content: "Fill me in.\n" },
    ]);
  });

  it("keeps a SKILL.md below the top level as a file", () => {
    const s = skillOf(content({ "references/SKILL.md": "not the body\n" }));
    expect(s.files).toEqual([{ path: "references/SKILL.md", content: "not the body\n" }]);
  });

  it("leaves out names that start with a dot (.DS_Store, .gitkeep, hidden folders)", () => {
    const s = skillOf(content({ ".DS_Store": "x", "references/.gitkeep": "", ".hidden/a.md": "a", "references/a.md": "a" }));
    expect(s.files).toEqual([{ path: "references/a.md", content: "a" }]);
  });

  it("passes the kernel's checkBundle", () => {
    const { bundle } = loadContent(content({ "references/guide.md": "# Guide\n" }));
    expect(checkBundle(bundle)).toEqual([]);
  });

  it("refuses a symlinked file, even one that points inside the folder", () => {
    const dir = content({ "references/guide.md": "# Guide\n" });
    symlinkSync(join(dir, "skills/sample/references/guide.md"), join(dir, "skills/sample/copy.md"));
    expect(() => loadContent(dir)).toThrow(/skills\/sample\/copy\.md: symlinks are not allowed/);
  });

  it("refuses a symlinked folder that points outside the skill", () => {
    writeFileSync(join(outside, "secret.txt"), "secret");
    const dir = content();
    symlinkSync(outside, join(dir, "skills/sample/references"));
    expect(() => loadContent(dir)).toThrow(/skills\/sample\/references: symlinks are not allowed/);
  });

  it("refuses a name that is not plain letters, digits, dot, dash or underscore", () => {
    expect(() => loadContent(content({ "my notes.md": "x" }))).toThrow(/skills\/sample\/my notes\.md: file and folder names/);
    rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), "polvo-bundles-"));
    expect(() => loadContent(content({ "a\\b.md": "x" }))).toThrow(/file and folder names/);
  });

  it("refuses a file that is not UTF-8 text", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00]);
    expect(() => loadContent(content({ "assets/logo.png": png }))).toThrow(/skills\/sample\/assets\/logo\.png: not UTF-8 text/);
  });

  it("takes a file of exactly the per-file cap and refuses one byte more", () => {
    expect(skillOf(content({ "big.md": "a".repeat(SKILL_FILE_MAX_BYTES) })).files).toHaveLength(1);
    rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), "polvo-bundles-"));
    expect(() => loadContent(content({ "big.md": "a".repeat(SKILL_FILE_MAX_BYTES + 1) }))).toThrow(
      new RegExp(`skills/sample/big\\.md: larger than ${SKILL_FILE_MAX_BYTES} bytes`),
    );
  });

  it("counts bytes, not characters, against the cap", () => {
    // "é" is 2 bytes in UTF-8: half the cap in characters is the whole cap in bytes, plus one.
    const half = Math.floor(SKILL_FILE_MAX_BYTES / 2) + 1;
    expect(() => loadContent(content({ "accents.md": "é".repeat(half) }))).toThrow(/larger than/);
  });

  it("refuses a skill whose files add up to more than the per-skill cap", () => {
    const per = SKILL_FILE_MAX_BYTES;
    const count = Math.floor(SKILL_FILES_MAX_BYTES / per) + 1;
    const files = Object.fromEntries(Array.from({ length: count }, (_, i) => [`r/${i}.md`, "a".repeat(per)]));
    expect(count).toBeLessThanOrEqual(SKILL_FILES_MAX);
    expect(() => loadContent(content(files))).toThrow(new RegExp(`skills/sample: files add up to more than ${SKILL_FILES_MAX_BYTES} bytes`));
  });

  it("refuses a skill with more files than the cap", () => {
    const files = Object.fromEntries(Array.from({ length: SKILL_FILES_MAX + 1 }, (_, i) => [`r/${i}.md`, "x"]));
    expect(() => loadContent(content(files))).toThrow(new RegExp(`skills/sample: more than ${SKILL_FILES_MAX} files`));
  });

  it(`takes a path of ${SKILL_FILE_PATH_MAX} characters and refuses one longer`, () => {
    // Folders of 100 characters, so no single name nears the file system's own limit.
    const at = (n: number) => `${"a".repeat(100)}/${"b".repeat(100)}/${"c".repeat(n - 205)}.md`;
    expect(at(SKILL_FILE_PATH_MAX)).toHaveLength(SKILL_FILE_PATH_MAX);
    expect(skillOf(content({ [at(SKILL_FILE_PATH_MAX)]: "x" })).files).toHaveLength(1);
    rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), "polvo-bundles-"));
    expect(() => loadContent(content({ [at(SKILL_FILE_PATH_MAX + 1)]: "x" }))).toThrow(
      new RegExp(`path longer than ${SKILL_FILE_PATH_MAX} characters`),
    );
  });

  it("refuses two names in one folder that differ only in case", (ctx) => {
    const dir = content({ "refs/a.md": "x" });
    writeFileSync(join(root, "skills/sample/refs/A.md"), "y");
    // A file system that ignores case wrote both into one file: there is no pair to refuse (macOS).
    if (readdirSync(join(root, "skills/sample/refs")).length < 2) ctx.skip();
    expect(() => loadContent(dir)).toThrow(/skills\/sample\/refs\/a\.md: another name in this folder differs from it only in case/);
  });

  it("keeps a byte order mark, so the file ships exactly as it is in the repository", () => {
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("# Guide\n")]);
    expect(skillOf(content({ "guide.md": bom })).files).toEqual([{ path: "guide.md", content: "\uFEFF# Guide\n" }]);
  });

  it("refuses names the image build leaves out, so the image ships the same skill as the repository", () => {
    for (const path of [
      "deploy.key", "cert.pem", "run.log", "prod.env", "store.p12", "store.pfx", "auth.json", "id_rsa", "id_ed25519.pub",
      "data.sqlite", "data.sqlite3", "x.tsbuildinfo", "coverage/a.md", "dist/a.js", "node_modules/a.js",
      "test-results/a.md", "playwright-report/a.md", "references/nested/auth.json",
    ]) {
      rmSync(root, { recursive: true, force: true });
      root = mkdtempSync(join(tmpdir(), "polvo-bundles-"));
      expect(() => loadContent(content({ [path]: "x" })), path).toThrow(/left out of the image build/);
    }
  });

  it("puts the files in the skill's source hash", () => {
    const plain = skillOf(content());
    const withFile = skillOf(content({ "references/guide.md": "# Guide\n" }));
    expect(sourceHash("skill", withFile)).not.toBe(sourceHash("skill", plain));
    const edited = { ...withFile, files: [{ path: "references/guide.md", content: "# Guide!\n" }] };
    expect(sourceHash("skill", edited)).not.toBe(sourceHash("skill", withFile));
    const renamed = { ...withFile, files: [{ path: "references/other.md", content: "# Guide\n" }] };
    expect(sourceHash("skill", renamed)).not.toBe(sourceHash("skill", withFile));
  });

  it("hashes a skill with no files the same as before files were read", () => {
    // Existing installs stored source_hash without `files`: an empty list must not change it.
    for (const s of catalog.bundle.skills) {
      if ((s.files ?? []).length > 0) continue;
      const { files: _files, ...without } = s;
      expect(sourceHash("skill", without)).toBe(sourceHash("skill", s));
    }
  });
});
