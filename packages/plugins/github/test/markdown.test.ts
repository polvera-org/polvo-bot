// What the plugin writes on GitHub names no product (#234): the frozen `[auto-review]` and
// `[auto-fix]` forms, and the old trailer still read. The hidden `<!-- polvo:… -->` markers and
// branch names are the only places the name may appear.
import type { GithubFindingV2 } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { ciReadyLine, unreadWords } from "../src/ci.js";
import { buildCiPaused } from "../src/ci-pause.js";
import { CI_UNREAD } from "../src/loop.js";
import { hasValidMark, markedLedgerId, markKeyOf, runMark } from "../src/mark.js";
import {
  buildEscalation,
  buildFixPr,
  buildFixReply,
  buildFixStopped,
  buildQuestion,
  buildReady,
  buildReview,
  buildReviewsUsed,
  buildRoundsUsed,
  buildTooLarge,
  CI_CHECKS,
  diffIndex,
  fixCommitMessage,
  fixTitle,
} from "../src/markdown.js";
import { buildInAppReply } from "../src/questions.js";
import type { FakeGithub } from "../src/testing/index.js";
import { productNamed, visibleText, type World } from "./support.js";

const ID = "11111111-1111-4111-8111-111111111111";
const same = (s: string) => s;
const minor: GithubFindingV2 = {
  severity: "minor",
  category: "typo",
  path: "src/a.ts",
  line: 2,
  title: "Typo",
  body: "Spelled wrong.",
  fix: "Rename it.",
  question: null,
  options: null,
  recommended: null,
  decision: null,
};
const question: GithubFindingV2 = {
  severity: "needs_human",
  category: "design",
  path: null,
  line: null,
  title: "Which store?",
  body: "Pick one.",
  fix: null,
  question: "Which store?",
  options: ["Postgres", "Valkey"],
  recommended: "Postgres",
  decision: null,
};

describe("the frozen forms (#234)", () => {
  it("heads and signs a review `[auto-review]`, and marks the recommended option", () => {
    const built = buildReview({
      findings: { version: 2, summary: "s", findings: [question] },
      diff: diffIndex([]),
      ledgerId: ID,
      redact: same,
    });
    expect(built.body.startsWith("### [auto-review]\n")).toBe(true);
    expect(built.body).toContain(
      "\n_Posted by an automated reviewer. Its findings are an agent's reading, not a verdict._\n",
    );
    expect(built.body).toContain("- Postgres · recommended\n");
    expect(built.body).toContain(`<!-- polvo:review run=${ID} -->`);
    expect(buildQuestion({ finding: question, questionId: ID, redact: same })).toContain(
      "- Postgres · recommended\n- Valkey",
    );
  });

  it("heads and signs a fix `[auto-fix]`, stopped or not", () => {
    const base = {
      prNumber: 3,
      reviewUrl: null,
      findings: [minor],
      checks: { kind: "none" as const },
      ledgerId: ID,
      redact: same,
    };
    const pr = buildFixPr(base);
    expect(pr.startsWith("### [auto-fix]\n")).toBe(true);
    expect(pr).toContain("\n_Made by an automated fixer. Review it like any other change._\n");
    const stopped = buildFixPr({ ...base, stopped: "The fix was not added." });
    expect(stopped.startsWith("### [auto-fix]\n")).toBe(true);
    expect(stopped).toContain("\n_Made by an automated fixer._\n");
  });

  it("says a stop as `[auto-fix] stopped`", () => {
    const text = buildFixStopped({
      why: "the fix run did not finish.",
      ledgerId: ID,
      label: "needs-human",
    });
    expect(text.startsWith("### [auto-fix] stopped\n")).toBe(true);
    expect(text).toContain("\n[auto-fix] stopped: the fix run did not finish.\n");
    expect(text).toContain("It is labelled `needs-human`. Re-run it, or push a fix.");
  });

  it("says a CI wait as `[auto-fix] waiting for CI`", () => {
    expect(buildCiPaused("a".repeat(40)).startsWith("### [auto-fix] waiting for CI\n")).toBe(true);
  });

  it("titles the fix `[auto-fix] findings in #N` and ends its commit with `Auto-Run:`", () => {
    expect(fixTitle(45)).toBe("[auto-fix] findings in #45");
    expect(fixCommitMessage(45, ID, "f".repeat(64))).toBe(
      `[auto-fix] findings in #45\n\nAuto-Run: ${ID} ${"f".repeat(64)}`,
    );
    expect(fixCommitMessage(45, ID)).toBe(`[auto-fix] findings in #45\n\nAuto-Run: ${ID}`);
  });

  it("posts an in-app answer as the owner's", () => {
    expect(buildInAppReply("Valkey", ID)).toBe(
      `Answer from the owner: Valkey\n\n<!-- polvo:answer id=${ID} -->`,
    );
  });
});

describe("no product name on GitHub (#234)", () => {
  const POLVO = /polvo/i;
  const failed = {
    command: "pnpm test",
    status: "failed" as const,
    exit: 1,
    timedOut: false,
    durationMs: 1000,
    tail: "",
  };
  const checks = {
    kind: "ran" as const,
    tries: 1,
    brokenAfterTries: false,
    rows: [
      {
        command: "pnpm test",
        install: false,
        baseline: failed,
        fix: failed,
        secondRun: null,
        verdict: "env" as const,
        diff: null,
      },
    ],
  };

  it("in every comment, body and title the builders make", () => {
    const fix = {
      prNumber: 3,
      reviewUrl: "https://github.com/acme/app/pull/3#review-1",
      findings: [minor],
      ledgerId: ID,
      redact: same,
    };
    const texts = [
      buildReview({
        findings: { version: 2, summary: "s", findings: [minor, question] },
        diff: diffIndex([]),
        ledgerId: ID,
        redact: same,
        questionsApart: true,
      }).body,
      buildQuestion({ finding: question, questionId: ID, redact: same, wholePr: true }),
      buildReviewsUsed({ reviews: 2, ledgerId: ID }),
      buildTooLarge({ lines: "4,000", limit: "3,000", ledgerId: ID }),
      buildFixStopped({ why: "it could not finish the fix.", ledgerId: ID, label: "needs-human" }),
      fixTitle(3),
      buildFixPr({ ...fix, checks }),
      buildFixPr({ ...fix, checks: { kind: "ci" } }),
      buildFixPr({
        ...fix,
        checks: { kind: "dev_mode" },
        landed: { sha: "c".repeat(40), branch: "feature-1", opened: false },
      }),
      buildFixPr({
        ...fix,
        checks: { kind: "none" },
        landed: { sha: "c".repeat(40), branch: "feature-1", opened: true },
      }),
      buildFixPr({ ...fix, checks: { kind: "none" }, stopped: "The fix was not added." }),
      buildFixReply({ fixPrNumber: 4, draft: true, ledgerId: ID }),
      buildFixReply({ fixPrNumber: null, draft: false, ledgerId: ID }),
      buildReady({
        fixed: 1,
        decisions: 0,
        checks: [{ command: "pnpm test", install: false, passed: false, env: true }],
        headSha: "a".repeat(40),
        ledgerId: ID,
      }),
      buildRoundsUsed({ rounds: 2, findings: [minor], ledgerId: ID, redact: same }),
      buildEscalation({ findings: [question], reviewId: ID, redact: same }),
      buildCiPaused("a".repeat(40)),
      buildCiPaused("a".repeat(40), { state: "unknown", text: CI_UNREAD }),
      buildInAppReply("Valkey", ID),
      CI_CHECKS,
      unreadWords([
        { source: "check runs", denied: true },
        { source: "commit statuses", denied: false },
      ]),
      ciReadyLine({
        state: "unknown",
        failed: [],
        reran: false,
        total: 0,
        unread: [{ source: "workflow runs", denied: false }],
      }),
      ciReadyLine({
        state: "green",
        failed: [],
        reran: false,
        total: 2,
        unread: [{ source: "check runs", denied: true }],
      }),
    ];
    for (const text of texts) expect(visibleText(text)).not.toMatch(POLVO);
  });
});

describe("the sweep over a test world (#234)", () => {
  const sweep = (o: {
    writes?: { method: string; path: string; body: unknown }[];
    commits?: string[];
    published?: { title: string; body: string }[];
    quoted?: string[];
  }) =>
    productNamed({
      gh: { state: { writes: o.writes ?? [] } } as unknown as FakeGithub,
      workspaces: {
        commits: (o.commits ?? []).map((message) => ({ message })),
        published: o.published ?? [],
      } as unknown as World["workspaces"],
      quoted: o.quoted ?? [],
    });

  it("reads past the hidden markers, branch names and quoted words, and nowhere else", () => {
    const ok = `### [auto-fix]\n\nAdded to \`polvo/fix-1-abcdef123456\`.\n<!-- polvo:fix run=${ID} -->`;
    expect(
      sweep({
        writes: [{ method: "POST", path: "/repos/acme/app/issues/1/comments", body: { body: ok } }],
      }),
    ).toEqual([]);
    expect(
      sweep({
        writes: [
          {
            method: "POST",
            path: "/repos/acme/app/pulls",
            body: { title: "t", body: "b", head: "polvo/fix-1-a", base: "release/polvo-x" },
          },
        ],
      }),
    ).toEqual([]);
    expect(
      sweep({
        writes: [
          {
            method: "POST",
            path: "/graphql",
            body: { query: "mutation polvo", variables: { body: "Hi" } },
          },
        ],
      }),
    ).toEqual([]);
    expect(
      sweep({
        writes: [
          {
            method: "POST",
            path: "/repos/acme/app/issues/1/comments",
            body: { body: "Answer from the owner: Ask @​polvo" },
          },
        ],
        quoted: ["Ask @polvo"],
      }),
    ).toEqual([]);
    // What it catches: a comment, a reply in a GraphQL mutation, a commit message, a fix PR's title.
    expect(
      sweep({
        writes: [
          {
            method: "POST",
            path: "/repos/acme/app/issues/1/comments",
            body: { body: "### polvo review" },
          },
        ],
      }),
    ).toEqual(["### polvo review"]);
    expect(
      sweep({
        writes: [
          {
            method: "POST",
            path: "/graphql",
            body: { query: "q", variables: { body: "Answered in Polvo: x" } },
          },
        ],
      }),
    ).toHaveLength(1);
    expect(sweep({ commits: [`x\n\nPolvo-Run: ${ID}`] })).toHaveLength(1);
    expect(sweep({ published: [{ title: "polvo: fix findings in #1", body: "b" }] })).toEqual([
      "polvo: fix findings in #1",
    ]);
  });
});

describe("the trailer, old and new (#234)", () => {
  const key = markKeyOf("cd".repeat(32))("99999999-9999-4999-8999-999999999999")!;
  const parent = "e".repeat(40);
  const mark = runMark(key, { repo: "acme/app", ledgerId: ID, parentSha: parent });
  const commit = (message: string) => ({
    sha: "1".repeat(40),
    commit: { message },
    author: null,
    committer: null,
    parents: [{ sha: parent }],
  });

  it("reads `Auto-Run:` and the old `Polvo-Run:` alike: the mark does not cover the name", () => {
    for (const message of [
      fixCommitMessage(1, ID, mark),
      `polvo: fix findings in #1\n\nPolvo-Run: ${ID} ${mark}`,
    ]) {
      expect(hasValidMark(key, "acme/app", commit(message))).toBe(true);
      expect(markedLedgerId(commit(message))).toBe(ID);
    }
    expect(hasValidMark(key, "acme/app", commit(`x\n\nOther-Run: ${ID} ${mark}`))).toBe(false);
    expect(markedLedgerId(commit(`x\n\nOther-Run: ${ID} ${mark}`))).toBeNull();
  });
});
