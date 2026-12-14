import { describe, expect, it } from "vitest";

import {
  fileTabId,
  fileUrl,
  isFileTabId,
  parseFileTabId,
  parseFileUrl,
} from "../src/routes/folders/urls";

const ID = "00000004-0000-4000-8000-000000000201";

const PATHS = [
  "README.md",
  "src/index.ts",
  "a b/c d.txt",
  "notes #1/what?.md",
  "100%/done%20.md",
  "été/日本語/ファイル.md",
  ".github/workflows/ci.yml",
  "deep/er/and/deeper/x.y.z",
];

describe("file URLs", () => {
  it.each(PATHS)("round-trips %s", (path) => {
    const url = fileUrl(ID, path);
    expect(url.startsWith(`/folders/${ID}/`)).toBe(true);
    expect(url).not.toMatch(/[ #?]/);
    expect(parseFileUrl(url)).toEqual({ workspaceId: ID, path });
  });

  it("encodes each segment but keeps the slashes", () => {
    expect(fileUrl(ID, "a b/c#d")).toBe(`/folders/${ID}/a%20b/c%23d`);
  });

  it("is null for other paths and for a folder with no file", () => {
    expect(parseFileUrl("/folders")).toBeNull();
    expect(parseFileUrl(`/folders/${ID}`)).toBeNull();
    expect(parseFileUrl(`/folders/${ID}/`)).toBeNull();
    expect(parseFileUrl(`/chat/${ID}`)).toBeNull();
    expect(parseFileUrl(`/folders/${ID}/%E0%A4%A`)).toBeNull();
  });
});

describe("file tab ids", () => {
  it.each(PATHS)("round-trips %s", (path) => {
    const id = fileTabId(ID, path);
    expect(id).toBe(`file:${ID}:${path}`);
    expect(isFileTabId(id)).toBe(true);
    expect(parseFileTabId(id)).toEqual({ workspaceId: ID, path });
  });

  it("keeps a colon in the path", () => {
    expect(parseFileTabId(fileTabId(ID, "a:b/c.txt"))).toEqual({
      workspaceId: ID,
      path: "a:b/c.txt",
    });
  });

  it("is not a file tab for a bare uuid or a malformed id", () => {
    expect(isFileTabId(ID)).toBe(false);
    expect(parseFileTabId(ID)).toBeNull();
    expect(parseFileTabId("file:nope:x.md")).toBeNull();
    expect(parseFileTabId(`file:${ID}:`)).toBeNull();
    expect(parseFileTabId(`file:${ID}`)).toBeNull();
  });
});
