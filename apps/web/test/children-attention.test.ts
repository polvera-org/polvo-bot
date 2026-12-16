// What the children strip counts as needing the owner (#499): only a real decision. A child whose
// pull request is open waits for a merge on GitHub, not on the owner; one whose pull request ended
// is finished; and any finished row the owner could be stuck with can be closed from the strip.
import { describe, expect, it } from "vitest";

import {
  childNext,
  childStatus,
  childrenGroups,
  childrenSummary,
  needsYou,
  type ChildFacts,
} from "../src/lib/children";

const facts = (o: Partial<ChildFacts> = {}): ChildFacts => ({
  kind: "independent",
  state: "reported",
  closed: false,
  files: 2,
  commits: 1,
  canOpenPr: true,
  branch: "agent/x",
  workspaceName: "book",
  reviewItemId: null,
  prUrl: null,
  ...o,
});

const row = (n: number, o: Partial<ChildFacts> = {}) => ({
  ...facts(o),
  id: `c${n}`,
  agentId: `a${n}`,
  agentName: `Agent ${n}`,
});

describe("an open pull request waits for a merge, not for the owner", () => {
  it("counts a pr_open child as waiting for a merge, never as waiting for you", () => {
    expect(childrenSummary([row(1, { state: "pr_open" })])).toBe("1 helper waiting for a merge");
    expect(needsYou(facts({ state: "pr_open", reviewItemId: "item" }))).toBe(false);
    expect(childStatus("pr_open")).toEqual({ label: "Waiting for a merge", tone: "quiet" });
    const next = childNext(facts({ state: "pr_open", reviewItemId: "item" }));
    expect(next.words).toBe(
      "Its pull request waits for a merge on GitHub. It closes by itself once merged.",
    );
    expect(next.words).not.toMatch(/tick/i);
  });

  it("a real decision still needs you: an OK or a review item", () => {
    expect(needsYou(facts({ state: "waiting" }))).toBe(true);
    expect(needsYou(facts({ state: "in_review", reviewItemId: "item" }))).toBe(true);
    expect(needsYou(facts({ state: "in_review" }))).toBe(true);
    expect(childrenGroups([row(1, { state: "in_review" })]).map((g) => g.words)).toEqual([
      "waiting for you",
    ]);
  });
});

describe("any finished row can be cleared from the strip", () => {
  it("offers Close on an open pull request and a clash", () => {
    expect(childNext(facts({ state: "pr_open" })).close).toBe(true);
    expect(childNext(facts({ state: "conflicts" })).close).toBe(true);
  });

  it("not while it works or while a decision of yours is open on it", () => {
    for (const state of ["queued", "running", "waiting", "in_review"] as const)
      expect(childNext(facts({ state })).close, state).toBe(false);
  });

  it("never offers Close on a row that needs you or is at work", () => {
    const states = [
      "queued",
      "running",
      "waiting",
      "reported",
      "conflicts",
      "in_review",
      "pr_open",
      "stopped",
      "failed",
      "done",
    ] as const;
    for (const state of states) {
      const c = facts({ state, reviewItemId: state === "in_review" ? "item" : null });
      if (needsYou(c) || ["queued", "running", "waiting"].includes(state))
        expect(childNext(c).close, state).toBe(false);
    }
  });

  it("a finished child whose pull request was closed does not say its work is not pushed", () => {
    const next = childNext(facts({ state: "reported", prUrl: "https://github.com/o/r/pull/4" }));
    expect(next.words).toBe("Finished · 2 files changed, see its pull request");
    expect(next.close).toBe(true);
  });
});
