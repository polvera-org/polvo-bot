import { describe, expect, it } from "vitest";

import {
  FOLDER_STATUS_MAX_BYTES,
  FOLDER_STATUS_TIMEOUT_MS,
  folderDiskEntrySchema,
  folderDiskFileSchema,
  folderDiskTreeSchema,
  folderGitStatus,
  folderGitSummarySchema,
  folderRefreshQuery,
  folderSourceSchema,
} from "../src/index.js";

const id = "00000004-0000-4000-8000-000000000201";
const git = {
  branch: "main",
  head: "abc1234",
  upstream: "origin/main",
  ahead: 2,
  behind: 1,
  changed: 3,
  untracked: 1,
  conflicted: 1,
  partial: false,
};
const entry = {
  name: "README.md",
  path: "README.md",
  kind: "file",
  bytes: 12,
  sensitive: false,
  status: "modified",
  changesInside: 0,
  onDisk: true,
};

describe("folder disk contract", () => {
  it("has the caps", () => {
    expect(FOLDER_STATUS_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(FOLDER_STATUS_TIMEOUT_MS).toBe(10_000);
  });

  it("parses a git summary, with nulls", () => {
    expect(folderGitSummarySchema.parse(git)).toEqual(git);
    const bare = { ...git, branch: null, head: null, upstream: null, ahead: null, behind: null };
    expect(folderGitSummarySchema.parse(bare)).toEqual(bare);
  });

  it("parses a source and refuses an unknown source", () => {
    const s = {
      workspaceId: id,
      source: "disk",
      reason: null,
      git,
      checkedAt: "2026-12-14T10:00:00.000Z",
    };
    expect(folderSourceSchema.parse(s)).toEqual(s);
    expect(
      folderSourceSchema.parse({ ...s, source: "copy", reason: "r", git: null }).git,
    ).toBeNull();
    expect(folderSourceSchema.safeParse({ ...s, source: "mirror" }).success).toBe(false);
  });

  it("parses an entry and refuses an unknown status or kind", () => {
    expect(folderDiskEntrySchema.parse(entry)).toEqual(entry);
    expect(folderDiskEntrySchema.parse({ ...entry, kind: "other", status: null }).kind).toBe(
      "other",
    );
    expect(folderDiskEntrySchema.safeParse({ ...entry, status: "renamed" }).success).toBe(false);
    expect(folderDiskEntrySchema.safeParse({ ...entry, kind: "socket" }).success).toBe(false);
  });

  it("knows the six statuses", () => {
    expect(folderGitStatus.options).toEqual([
      "modified",
      "added",
      "deleted",
      "untracked",
      "conflicted",
      "ignored",
    ]);
  });

  it("parses a tree and a file", () => {
    const tree = { workspaceId: id, path: "", entries: [entry], total: 1, truncated: false, git };
    expect(folderDiskTreeSchema.parse(tree)).toEqual(tree);
    expect(folderDiskTreeSchema.parse({ ...tree, git: null }).git).toBeNull();
    const file = {
      workspaceId: id,
      path: "a.md",
      bytes: 3,
      content: { kind: "text", text: "hi" },
      status: "deleted",
      fromHead: true,
    };
    expect(folderDiskFileSchema.parse(file)).toEqual(file);
    expect(folderDiskFileSchema.safeParse({ ...file, status: "x" }).success).toBe(false);
  });

  it("parses the refresh query", () => {
    expect(folderRefreshQuery.parse({})).toEqual({});
    expect(folderRefreshQuery.parse({ refresh: "1" })).toEqual({ refresh: "1" });
    expect(folderRefreshQuery.safeParse({ refresh: "yes" }).success).toBe(false);
  });
});
