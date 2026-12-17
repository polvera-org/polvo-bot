// What POST /api/review/decisions hands the repository (#754): a decision taken on the page with
// its note, kind and entry id from the entry; an import with none of them.
import { describe, expect, it } from "vitest";

import { toReviewDecisionInput } from "../src/modules/review/decisions.routes.js";

const entry = {
  id: "merge:22222222-2222-4222-8222-222222222222",
  kind: "merge" as const,
  sourceId: "22222222-2222-4222-8222-222222222222",
  title: "Task 3",
  from: { kind: "chat" as const, threadId: null, agentId: null, label: "Ada's chat" },
  asks: "Merges the branch.",
  details: [],
  actions: ["approve" as const, "send_back" as const],
  link: "/chats",
  blocking: false,
  problem: null,
  since: "2026-12-10T09:00:00.000Z",
  expiresAt: null,
  state: "waiting" as const,
};

describe("toReviewDecisionInput", () => {
  it("keeps the owner's note, and the entry as the snapshot", () => {
    const at = Date.parse("2026-12-10T10:00:00.000Z");
    const id = "33333333-3333-4333-8333-333333333333";
    expect(
      toReviewDecisionInput(
        { source: "review", id, decidedAt: at, action: "send_back", waitedMs: 5, entry, note: "Split it." },
        "user_1",
      ),
    ).toEqual({
      source: "review",
      id,
      decidedAt: new Date(at),
      entryKind: "merge",
      entryId: entry.id,
      action: "send_back",
      waitedMs: 5,
      entrySnapshot: entry,
      note: "Split it.",
      choice: null,
      decidedBy: "user_1",
    });
  });

  it("keeps the option picked in an answer", () => {
    const d = {
      source: "review" as const,
      id: "33333333-3333-4333-8333-333333333333",
      decidedAt: 1,
      action: "answer" as const,
      waitedMs: 0,
      entry: { ...entry, kind: "github" as const, id: "github:q1" },
      choice: "Per account",
    };
    expect(toReviewDecisionInput(d, "u")).toMatchObject({ action: "answer", choice: "Per account", note: null });
  });

  it("a decision without a note keeps null", () => {
    const d = { source: "review" as const, id: "33333333-3333-4333-8333-333333333333", decidedAt: 1, action: "approve" as const, waitedMs: 0, entry };
    expect(toReviewDecisionInput(d, "u")).toMatchObject({ note: null, choice: null });
  });

  it("an import carries no note", () => {
    expect(
      toReviewDecisionInput({ source: "import", decidedAt: 1, kind: "merge", waitedMs: 2, note: null }, "u"),
    ).not.toHaveProperty("note");
    expect(
      toReviewDecisionInput({ source: "import", decidedAt: 1, kind: "github", waitedMs: 2, choice: null }, "u"),
    ).not.toHaveProperty("choice");
  });
});
