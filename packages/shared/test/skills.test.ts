// A skill's support files on the wire (#685): what create and patch accept, and the rules a write
// is refused by (the bundle loader's, `packages/bundles/src/load.ts`).
import { describe, expect, it } from "vitest";

import {
  SKILL_FILES_MAX,
  SKILL_FILES_MAX_BYTES,
  SKILL_FILE_PATH_MAX,
  skillInputSchema,
  skillPatchSchema,
  skillSchema,
  utf8Bytes,
} from "../src/index.js";

const base = { name: "weekly-report", description: "Use this for the weekly report." };
const files = (paths: string[], content = "x") => paths.map((path) => ({ path, content }));

/** The messages of a refused create, to check they name the path. */
function refused(f: unknown): string[] {
  const r = skillInputSchema.safeParse({ ...base, files: f });
  expect(r.success).toBe(false);
  return r.success ? [] : r.error.issues.map((i) => i.message);
}

describe("skillInputSchema files", () => {
  it("defaults to no files", () => {
    expect(skillInputSchema.parse(base).files).toEqual([]);
  });

  it("accepts nested paths and keeps the content as given, sorted by path", () => {
    const v = skillInputSchema.parse({
      ...base,
      files: [
        { path: "scripts/run_it.py", content: "print('é')\n" },
        { path: "references/a-b.c.md", content: "# A\n" },
        { path: "references/SKILL.md", content: "nested is fine" },
        { path: "Notes_1.txt", content: "" },
      ],
    });
    expect(v.files.map((f) => f.path)).toEqual(["Notes_1.txt", "references/SKILL.md", "references/a-b.c.md", "scripts/run_it.py"]);
    expect(v.files.find((f) => f.path === "scripts/run_it.py")?.content).toBe("print('é')\n");
  });

  it.each([
    ["/abs.md", "absolute"],
    ["references/../x.md", "parent segment"],
    ["..", "parent"],
    ["references//x.md", "empty segment"],
    ["references/", "trailing slash"],
    ["", "empty path"],
    ["references\\x.md", "backslash"],
    ["refer\0ences/x.md", "NUL"],
    [".hidden", "leading dot"],
    ["references/.env", "leading dot in a segment"],
    ["-flag.md", "leading hyphen"],
    ["refs/my file.md", "space"],
    ["refs/ü.md", "non-ASCII letter"],
    ["SKILL.md", "top-level SKILL.md"],
    ["skill.MD", "top-level SKILL.md in another case"],
    ["Skill.md/notes.md", "inside a folder named like SKILL.md"],
  ])("refuses the path %j (%s), naming it", (path) => {
    expect(refused(files([path])).some((m) => m.includes(JSON.stringify(path)))).toBe(true);
  });

  it("refuses a duplicate path, naming it", () => {
    expect(refused(files(["references/a.md", "references/a.md"]))).toEqual([expect.stringContaining('"references/a.md"')]);
  });

  it("refuses paths that differ only in case, naming the second", () => {
    expect(refused(files(["references/A.md", "references/a.md"]))).toEqual([expect.stringContaining('"references/a.md"')]);
    expect(refused(files(["Refs/a.md", "refs/A.md"]))).toEqual([expect.stringContaining('"refs/A.md"')]);
  });

  it("refuses a path that is also the folder of another, in either order and any case", () => {
    expect(refused(files(["references", "references/a.md"]))).toEqual([expect.stringContaining('"references/a.md"')]);
    expect(refused(files(["references/a.md", "references"]))).toEqual([expect.stringContaining('"references"')]);
    expect(refused(files(["refs/deep/x.md", "REFS/Deep"]))).toEqual([expect.stringContaining('"REFS/Deep"')]);
    expect(refused(files(["a/b", "a/b/c/d.md"]))).toEqual([expect.stringContaining('"a/b/c/d.md"')]);
  });

  it("takes sibling files and folders that only share a prefix", () => {
    const ok = files(["ref", "refs/a.md", "refs.md", "refs-old/a.md"]);
    expect(skillInputSchema.safeParse({ ...base, files: ok }).success).toBe(true);
  });

  it(`takes a path of ${SKILL_FILE_PATH_MAX} characters and refuses one longer, quoting it cut short`, () => {
    const at = (n: number) => `refs/${"a".repeat(n - 8)}.md`;
    expect(at(SKILL_FILE_PATH_MAX)).toHaveLength(SKILL_FILE_PATH_MAX);
    expect(skillInputSchema.safeParse({ ...base, files: files([at(SKILL_FILE_PATH_MAX)]) }).success).toBe(true);
    const long = `refs/${"b".repeat(10_000)}.md`;
    const [message] = refused(files([long]));
    expect(message).toContain(`longer than ${SKILL_FILE_PATH_MAX} characters`);
    expect(message).toContain(JSON.stringify(long.slice(0, 80)));
    expect(message!.length).toBeLessThan(200);
  });

  it("refuses content with NUL, naming the path", () => {
    expect(refused([{ path: "assets/a.bin", content: "a\0b" }])).toEqual([expect.stringContaining('"assets/a.bin"')]);
  });

  it("refuses content that is not well-formed text (a lone surrogate), naming the path", () => {
    expect(refused([{ path: "assets/a.txt", content: "a\uD800b" }])).toEqual([expect.stringContaining('"assets/a.txt"')]);
  });

  it(`takes ${SKILL_FILES_MAX} files and refuses one more, naming it`, () => {
    const paths = Array.from({ length: SKILL_FILES_MAX + 1 }, (_, i) => `f${String(i).padStart(3, "0")}.md`);
    expect(skillInputSchema.safeParse({ ...base, files: files(paths.slice(0, SKILL_FILES_MAX)) }).success).toBe(true);
    expect(refused(files(paths))).toEqual([expect.stringContaining(`"${paths[SKILL_FILES_MAX]}"`)]);
  });

  it("takes exactly 1 MiB of content in UTF-8 bytes and refuses one byte more, naming the file that crosses", () => {
    const half = SKILL_FILES_MAX_BYTES / 2;
    // "é" is two bytes in UTF-8: a string of half/2 of them is half the cap.
    const exact = [
      { path: "a.md", content: "é".repeat(half / 2) },
      { path: "b.md", content: "x".repeat(half) },
    ];
    expect(skillInputSchema.safeParse({ ...base, files: exact }).success).toBe(true);
    const over = [exact[0]!, { path: "b.md", content: "x".repeat(half + 1) }];
    expect(refused(over)).toEqual([expect.stringContaining('"b.md"')]);
  });

  it("refuses a file without path or content", () => {
    expect(skillInputSchema.safeParse({ ...base, files: [{ path: "a.md" }] }).success).toBe(false);
    expect(skillInputSchema.safeParse({ ...base, files: [{ content: "a" }] }).success).toBe(false);
  });
});

describe("skillPatchSchema files", () => {
  it("files alone is a patch; [] clears; absent is absent", () => {
    expect(skillPatchSchema.parse({ files: [] })).toEqual({ files: [] });
    expect(skillPatchSchema.parse({ files: files(["a.md"]) }).files).toEqual(files(["a.md"]));
    expect("files" in skillPatchSchema.parse({ body: "x" })).toBe(false);
    expect(skillPatchSchema.safeParse({}).success).toBe(false);
  });

  it("refuses with the same rules", () => {
    expect(skillPatchSchema.safeParse({ files: files(["SKILL.md"]) }).success).toBe(false);
  });
});

describe("skillSchema files", () => {
  it("carries paths and sizes, never content", () => {
    const dto = {
      id: "6f1c0d2e-4b5a-4c3d-8e9f-0a1b2c3d4e5f",
      name: "a",
      description: "b",
      body: "",
      files: [{ path: "a.md", bytes: 3 }],
      isBundled: false,
      bundledVersion: null,
      createdByKind: "user",
      createdById: "owner",
      createdAt: "2026-12-15T00:00:00.000Z",
      updatedAt: "2026-12-15T00:00:00.000Z",
    };
    expect(skillSchema.parse(dto).files).toEqual([{ path: "a.md", bytes: 3 }]);
    expect(skillSchema.parse({ ...dto, files: [{ path: "a.md", bytes: 3, content: "abc" }] }).files[0]).not.toHaveProperty("content");
    expect(skillSchema.safeParse({ ...dto, files: undefined }).success).toBe(false);
  });

  it("utf8Bytes counts UTF-8 bytes", () => {
    expect(utf8Bytes("")).toBe(0);
    expect(utf8Bytes("abc")).toBe(3);
    expect(utf8Bytes("é")).toBe(2);
    expect(utf8Bytes("😀")).toBe(4);
  });
});
