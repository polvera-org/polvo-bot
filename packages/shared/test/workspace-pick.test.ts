import { describe, expect, it } from "vitest";

import {
  branchName,
  MAX_PICKED_FOLDERS,
  messageCreateInput,
  threadSettingsInput,
  threadWorkspaceSchema,
  workspaceBranchesSchema,
  workspaceFolderPick,
  workspacePick,
} from "../src/index.js";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const ids = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);

describe("workspace composer: branch names", () => {
  it("takes a repository branch and refuses an agent branch, an empty or an over-long one", () => {
    expect(branchName.parse("release/1.2")).toBe("release/1.2");
    expect(() => branchName.parse("agent/ori-7a7a50")).toThrow(/Pick a branch of the repository/);
    expect(() => branchName.parse("")).toThrow();
    expect(() => branchName.parse("b".repeat(201))).toThrow();
    expect(branchName.parse("b".repeat(200))).toHaveLength(200);
  });

  it("a folder pick: base branch absent or null means the folder's default", () => {
    expect(workspaceFolderPick.parse({ workspaceId: A })).toEqual({ workspaceId: A });
    expect(workspaceFolderPick.parse({ workspaceId: A, baseBranch: null }).baseBranch).toBeNull();
    expect(workspaceFolderPick.parse({ workspaceId: A, baseBranch: "dev" }).baseBranch).toBe("dev");
    expect(() => workspaceFolderPick.parse({ workspaceId: "nope" })).toThrow();
    expect(() => workspaceFolderPick.parse({ workspaceId: A, baseBranch: "agent/x" })).toThrow();
  });
});

describe("workspace composer: the pick", () => {
  it("every field is optional; an empty pick changes nothing", () => {
    expect(workspacePick.parse({})).toEqual({});
  });

  it("carries harness, model, ordered folders and the unsaved-work answer", () => {
    const pick = workspacePick.parse({
      harness: "claude",
      model: "opus",
      folders: [{ workspaceId: A, baseBranch: "dev" }, { workspaceId: B }],
      decision: "commit",
      commitMessage: "wip",
    });
    expect(pick.folders?.map((f) => f.workspaceId)).toEqual([A, B]);
    expect(pick).toMatchObject({ harness: "claude", model: "opus", decision: "commit" });
    expect(() => workspacePick.parse({ decision: "keep" })).toThrow();
  });

  it("[] means just chat, no folder", () => {
    expect(workspacePick.parse({ folders: [] }).folders).toEqual([]);
  });

  it("caps at one main folder plus four extras and refuses a folder twice", () => {
    expect(MAX_PICKED_FOLDERS).toBe(5);
    const five = ids(5).map((workspaceId) => ({ workspaceId }));
    expect(workspacePick.parse({ folders: five }).folders).toHaveLength(5);
    expect(() =>
      workspacePick.parse({ folders: ids(6).map((workspaceId) => ({ workspaceId })) }),
    ).toThrow();
    expect(() =>
      workspacePick.parse({ folders: [{ workspaceId: A }, { workspaceId: A, baseBranch: "dev" }] }),
    ).toThrow(/A folder appears twice/);
  });

  it("rides on a message, and a message without it is unchanged", () => {
    expect(messageCreateInput.parse({ text: "hi" })).toEqual({ text: "hi", attachmentIds: [] });
    const m = messageCreateInput.parse({
      text: "hi",
      workspace: { model: "sonnet", folders: [{ workspaceId: A }] },
    });
    expect(m.workspace).toEqual({ model: "sonnet", folders: [{ workspaceId: A }] });
    expect(() =>
      messageCreateInput.parse({ text: "hi", workspace: { folders: [{ workspaceId: A }, { workspaceId: A }] } }),
    ).toThrow();
  });

  it("the thread settings PATCH takes the same folders, beside workspaceId", () => {
    const s = threadSettingsInput.parse({ folders: [{ workspaceId: A, baseBranch: "main" }] });
    expect(s.folders).toEqual([{ workspaceId: A, baseBranch: "main" }]);
    expect(threadSettingsInput.parse({ workspaceId: A })).toEqual({ workspaceId: A });
    expect(() => threadSettingsInput.parse({ folders: ids(6).map((workspaceId) => ({ workspaceId })) })).toThrow();
  });
});

describe("workspace composer: read shapes", () => {
  it("the thread workspace strip", () => {
    const view = {
      harness: "claude",
      model: "opus",
      folders: [
        {
          workspaceId: A,
          name: "api",
          kind: "git",
          primary: true,
          baseBranch: "release/1.2",
          defaultBaseBranch: "main",
          branch: "agent/ori-7a7a50",
          remoteBranch: "polvo/ori-7a7a50",
          behind: 3,
          ahead: 1,
          changes: "committed",
          status: "ready",
        },
        {
          workspaceId: B,
          name: "notes",
          kind: "plain",
          primary: false,
          baseBranch: null,
          defaultBaseBranch: null,
          branch: null,
          remoteBranch: null,
          behind: null,
          ahead: null,
          changes: "none",
          status: "cloning",
        },
      ],
      agentDefaults: [A],
      maxFolders: 5,
    };
    expect(threadWorkspaceSchema.parse(view)).toEqual(view);
    expect(() =>
      threadWorkspaceSchema.parse({ ...view, folders: [{ ...view.folders[0], status: "gone" }] }),
    ).toThrow();
    expect(() =>
      threadWorkspaceSchema.parse({ ...view, folders: [{ ...view.folders[0], behind: -1 }] }),
    ).toThrow();
  });

  it("a folder's branches", () => {
    const list = {
      defaultBranch: "main",
      items: [{ name: "main", sha: "a".repeat(40), committedAt: "2026-12-01T10:00:00.000Z" }],
      fetchedAt: null,
    };
    expect(workspaceBranchesSchema.parse(list)).toEqual(list);
  });
});
