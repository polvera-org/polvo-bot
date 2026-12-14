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
  showsBranchFacts,
  type ChildFacts,
  type ProposalFacts,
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

const proposal = (state: ProposalFacts["state"], unpushed = false): ProposalFacts => ({
  state,
  unpushed,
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

  it("a child the owner already approved is waiting for its merge, not for you", () => {
    const all = [
      row(1, { state: "in_review" }),
      row(2, { state: "in_review" }),
      row(3, { state: "in_review" }),
    ];
    const live: Record<string, ProposalFacts> = {
      c1: proposal("approved"),
      c2: proposal("publishing"),
      c3: proposal("open"),
    };
    expect(childrenSummary(all, (c) => live[c.id] ?? null)).toBe("3 helpers waiting for a merge");
    for (const c of all) expect(needsYou(c, live[c.id])).toBe(false);
  });

  it("a merged or closed pull request is finished, whatever the child's row still says", () => {
    const all = [row(1, { state: "pr_open" }), row(2, { state: "in_review" })];
    const ended: Record<string, ProposalFacts> = { c1: proposal("merged"), c2: proposal("closed") };
    expect(childrenSummary(all, (c) => ended[c.id] ?? null)).toBe("2 helpers finished");
    expect(childNext(facts({ state: "pr_open" }), proposal("merged"))).toMatchObject({
      words: "Its pull request is merged. It closes by itself.",
      close: true,
    });
    expect(childNext(facts({ state: "pr_open" }), proposal("closed"))).toMatchObject({
      words: "Its pull request was closed without being merged.",
      close: true,
    });
    // "Behind" and checks are about an open branch: not shown for an ended pull request.
    expect(showsBranchFacts(proposal("merged"))).toBe(false);
    expect(showsBranchFacts(proposal("closed"))).toBe(false);
    expect(showsBranchFacts(proposal("open"))).toBe(true);
    expect(showsBranchFacts(null)).toBe(true);
  });

  it("a real decision still needs you: an OK, a review item, a proposal to answer, new commits", () => {
    expect(needsYou(facts({ state: "waiting" }))).toBe(true);
    expect(needsYou(facts({ state: "in_review", reviewItemId: "item" }))).toBe(true);
    expect(needsYou(facts({ state: "in_review" }))).toBe(true);
    expect(needsYou(facts({ state: "in_review" }), proposal("proposed"))).toBe(true);
    expect(needsYou(facts({ state: "pr_open" }), proposal("open", true))).toBe(true);
    expect(needsYou(facts({ state: "pr_open" }), proposal("failed"))).toBe(true);
    expect(
      childrenGroups([row(1, { state: "in_review" })], () => proposal("proposed")).map(
        (g) => g.words,
      ),
    ).toEqual(["waiting for you"]);
  });
});

describe("any finished row can be cleared from the strip", () => {
  it("offers Close on an open pull request, a clash, an open or ended proposal", () => {
    expect(childNext(facts({ state: "pr_open" })).close).toBe(true);
    expect(childNext(facts({ state: "conflicts" })).close).toBe(true);
    for (const state of ["open", "merged", "closed"] as const)
      expect(childNext(facts({ state: "pr_open" }), proposal(state)).close, state).toBe(true);
  });

  it("not while it works or while a decision of yours is open on it", () => {
    for (const state of ["queued", "running", "waiting", "in_review"] as const)
      expect(childNext(facts({ state })).close, state).toBe(false);
    for (const state of ["proposed", "approved", "publishing"] as const)
      expect(childNext(facts({ state: "in_review" }), proposal(state)).close, state).toBe(false);
    // New commits to send, a pull request to retry, one whose lower one will not land: each is
    // answered in Changes, not closed.
    expect(childNext(facts({ state: "pr_open" }), proposal("open", true)).close).toBe(false);
    expect(childNext(facts({ state: "pr_open" }), proposal("failed")).close).toBe(false);
    expect(childNext(facts({ state: "in_review" }), proposal("blocked")).close).toBe(false);
  });

  it("never offers Close on a row that needs you or is at work, whatever its proposal", () => {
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
    const proposals: (ProposalFacts | null)[] = [
      null,
      ...(
        [
          "proposed",
          "approved",
          "publishing",
          "open",
          "merged",
          "closed",
          "failed",
          "rejected",
          "withdrawn",
          "blocked",
        ] as const
      ).flatMap((st) => [proposal(st), proposal(st, true)]),
    ];
    for (const state of states)
      for (const p of proposals) {
        const c = facts({ state, reviewItemId: state === "in_review" ? "item" : null });
        if (needsYou(c, p) || ["queued", "running", "waiting"].includes(state))
          expect(childNext(c, p).close, `${state} ${p?.state ?? "none"}`).toBe(false);
      }
  });

  it("a finished child whose pull request was closed does not say its work is not pushed", () => {
    const next = childNext(facts({ state: "reported", prUrl: "https://github.com/o/r/pull/4" }));
    expect(next.words).toBe("Finished · 2 files changed, see its pull request");
    expect(next.close).toBe(true);
  });
});
