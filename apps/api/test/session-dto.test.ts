// The session the chat screen reads: "Open a pull request" is offered only for a chat that has a
// remote to push to and a copy to push from.
import type { Session, Workspace } from "@polvo/db";
import { describe, expect, it } from "vitest";

import { sessionDto } from "../src/dto/map.js";

const at = new Date("2026-01-01T00:00:00Z");
const session = (over: Partial<Session> = {}): Session =>
  ({
    id: "00000000-0000-0000-0000-000000000001",
    title: "",
    agentId: "00000000-0000-0000-0000-000000000002",
    workspaceId: "00000000-0000-0000-0000-000000000003",
    harness: "claude",
    model: "sonnet",
    pickedBy: "owner",
    branch: "agent/kid",
    changes: "committed",
    prUrl: null,
    parentSessionId: null,
    threadId: "00000000-0000-0000-0000-000000000004",
    segmentIndex: 0,
    checkoutPath: "/data/checkouts/kid",
    archivedAt: null,
    createdAt: at,
    updatedAt: at,
    ...over,
  }) as Session;
const remote = { remoteUrl: "https://github.com/o/r.git", cloneUrl: null } as Workspace;
const dto = (s: Session, workspace: Workspace | null = remote) =>
  sessionDto(s, { workspace, activeRun: null, waiting: false });

describe("sessionDto canOpenPr", () => {
  it("is true with a remote and a copy", () => {
    expect(dto(session()).canOpenPr).toBe(true);
  });

  it("is false without a remote", () => {
    expect(dto(session(), null).canOpenPr).toBe(false);
  });

  it("is false once the copy is gone, as for a child merged into its lead", () => {
    expect(dto(session({ checkoutPath: null })).canOpenPr).toBe(false);
  });
});
