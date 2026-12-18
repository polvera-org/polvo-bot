import { describe, expect, it } from "vitest";

import {
  FOLDER_PATH_MAX,
  NAV_SECTION_IDS,
  folderFileContentSchema,
  folderFileSchema,
  folderTreeSchema,
  isFolderPathAllowed,
} from "../src/index.js";

const id = "00000004-0000-4000-8000-000000000201";
const ref = { branch: "main", sha: "abc1234", fetchedAt: "2026-12-14T10:00:00.000Z", stale: null };

describe("folder files contract", () => {
  it.each([
    { kind: "text", text: "hi" },
    { kind: "image", mime: "image/png" },
    { kind: "binary" },
    { kind: "too_large", limit: 1024 },
    { kind: "hidden" },
    { kind: "link" },
    { kind: "submodule" },
  ])("parses content kind $kind", (c) => {
    expect(folderFileContentSchema.parse(c)).toEqual(c);
  });

  it("rejects an unknown content kind and image mime", () => {
    expect(folderFileContentSchema.safeParse({ kind: "html" }).success).toBe(false);
    expect(folderFileContentSchema.safeParse({ kind: "video" }).success).toBe(false);
    expect(
      folderFileContentSchema.safeParse({ kind: "image", mime: "image/svg+xml" }).success,
    ).toBe(false);
  });

  it("accepts a PDF, which carries nothing but its kind", () => {
    expect(folderFileContentSchema.parse({ kind: "pdf", mime: "application/pdf" })).toEqual({
      kind: "pdf",
    });
  });

  it("parses a tree and strips an absolute-path field", () => {
    const body = {
      workspaceId: id,
      path: "",
      ref,
      entries: [{ name: "a.md", path: "a.md", kind: "file", bytes: 3, sensitive: false }],
      total: 1,
      truncated: false,
      absolutePath: "/home/x/repo",
    };
    const out = folderTreeSchema.parse(body);
    expect(out).not.toHaveProperty("absolutePath");
    expect(out.entries[0]?.name).toBe("a.md");
  });

  it("parses a file and strips an absolute-path field", () => {
    const out = folderFileSchema.parse({
      workspaceId: id,
      path: "a.md",
      ref,
      bytes: 2,
      content: { kind: "text", text: "hi" },
      hostPath: "/home/x/a.md",
    });
    expect(out).not.toHaveProperty("hostPath");
  });

  it("ends the nav sections with automations, then github, and has no folders (#823)", () => {
    expect(NAV_SECTION_IDS.slice(-2)).toEqual(["automations", "github"]);
    expect(NAV_SECTION_IDS).not.toContain("folders");
  });
});

describe("isFolderPathAllowed", () => {
  it.each([
    ["", true],
    ["a/b.c", true],
    [".gitignore", true],
    [".github/x", true],
    ["a\0b", false],
    ["a\\b", false],
    ["/a", false],
    ["-a", false],
    ["a//b", false],
    ["a/", false],
    [".", false],
    ["a/./b", false],
    ["..", false],
    ["a/../b", false],
    ["a".repeat(FOLDER_PATH_MAX + 1), false],
    ["a".repeat(FOLDER_PATH_MAX), true],
  ])("%j -> %s", (p, ok) => {
    expect(isFolderPathAllowed(p)).toBe(ok);
  });
});
