import { describe, expect, it } from "vitest";

import {
  isSpaceFilesPathAllowed,
  spaceFilesFileSchema,
  spaceFilesPathQuery,
  spaceFilesRootSchema,
  spaceFilesRootsSchema,
  spaceFilesTreeSchema,
  spaceFilesWriteBody,
} from "../src/index.js";

const root = { handle: "shared", kind: "shared", label: "Shared knowledge", avatarSeed: null };
const uuid = "00000004-0000-4000-8000-000000000201";

describe("space files contract", () => {
  it("parses examples", () => {
    expect(spaceFilesRootsSchema.parse({ roots: [root] }).roots).toHaveLength(1);
    const tree = {
      path: "shared",
      root,
      entries: [{ name: "a.md", path: "shared/a.md", kind: "file", bytes: 3, sensitive: false }],
      total: 1,
      truncated: false,
    };
    expect(spaceFilesTreeSchema.parse(tree)).toEqual(tree);
    const file = { path: "shared/a.md", root, bytes: 3, content: { kind: "text", text: "hey" }, editable: true, version: "a".repeat(64) };
    expect(spaceFilesFileSchema.parse(file)).toEqual(file);
    expect(spaceFilesPathQuery.parse({ path: "shared" }).path).toBe("shared");
    expect(spaceFilesPathQuery.safeParse({ path: "" }).success).toBe(false);
    expect(spaceFilesPathQuery.safeParse({ path: "a".repeat(4097) }).success).toBe(false);
  });

  it("strips an extra uuid field", () => {
    const parsed = spaceFilesRootSchema.parse({ ...root, id: uuid, workspaceId: uuid });
    expect(JSON.stringify(parsed)).not.toContain(uuid);
    const f = spaceFilesFileSchema.parse({
      path: "shared/a.md",
      root: { ...root, id: uuid },
      bytes: 1,
      content: { kind: "binary" },
      editable: false,
      version: null,
      agentId: uuid,
    });
    expect(JSON.stringify(f)).not.toContain(uuid);
  });

  it("a file says why it is read only, from a fixed set of reasons", () => {
    const file = { path: "shared/a.md", root, bytes: 3, content: { kind: "text", text: "a\r\n" }, editable: false, version: null };
    for (const reason of ["redacted", "encoding", "line_endings", "binary", "too_large"])
      expect(spaceFilesFileSchema.parse({ ...file, readOnlyReason: reason }).readOnlyReason).toBe(reason);
    expect(spaceFilesFileSchema.parse(file)).not.toHaveProperty("readOnlyReason");
    expect(spaceFilesFileSchema.safeParse({ ...file, readOnlyReason: "other" }).success).toBe(false);
  });

  it("an agent's MEMORY.md says where it is cut when it loads; older answers have no cut", () => {
    const agent = { handle: "ada", kind: "agent", label: "Ada", avatarSeed: "ada" };
    const file = { path: "ada/MEMORY.md", root: agent, bytes: 6200, content: { kind: "text", text: "x" }, editable: true, version: "a".repeat(64) };
    const memoryCut = { maxLines: 500, maxBytes: 71680, by: "lines", loadedLines: 500, totalLines: 620, totalBytes: 6200 };
    expect(spaceFilesFileSchema.parse({ ...file, memoryCut }).memoryCut).toEqual(memoryCut);
    expect(spaceFilesFileSchema.parse({ ...file, memoryCut: { ...memoryCut, totalLines: null } }).memoryCut?.totalLines).toBeNull();
    expect(spaceFilesFileSchema.parse(file)).not.toHaveProperty("memoryCut");
    expect(spaceFilesFileSchema.safeParse({ ...file, memoryCut: { ...memoryCut, by: "words" } }).success).toBe(false);
  });

  it("a save's text never holds a NUL", () => {
    const body = { path: "shared/a.md", text: "plain", version: "a".repeat(64) };
    expect(spaceFilesWriteBody.safeParse(body).success).toBe(true);
    expect(spaceFilesWriteBody.safeParse({ ...body, text: "a\u0000b" }).success).toBe(false);
  });

  it("refuses a bad handle kind", () => {
    expect(spaceFilesRootSchema.safeParse({ ...root, kind: "other" }).success).toBe(false);
    expect(spaceFilesRootSchema.safeParse({ ...root, handle: "Bad Handle" }).success).toBe(false);
  });

  it.each([
    ["shared", true],
    ["shared/notes/a.md", true],
    ["ori", true],
    ["ori/MEMORY.md", true],
    ["former-0123456789ab/x", true],
    ["former-0123456789a", true], // also a valid slug
    ["9lives", false],
    ["former-0123456789AB", false],
    ["", false],
    ["/shared", false],
    ["shared/", false],
    ["shared//a", false],
    ["shared/../x", false],
    ["../shared", false],
    ["shared/./a", false],
    ["shared/.git/config", false],
    ["shared/.env", false],
    [".git", false],
    ["-x", false],
    ["Shared", false],
    ["shared\\a", false],
    ["shared/a\0b", false],
    ["a".repeat(4097), false],
  ])("path %j allowed=%s", (p, ok) => {
    expect(isSpaceFilesPathAllowed(p)).toBe(ok);
  });
});
