import { describe, expect, it } from "vitest";

import {
  applyGithubRepoPatch,
  githubConnectInput,
  githubEscalateNodeConfig,
  githubFindingsSchema,
  githubFixBranch,
  githubFixNodeConfig,
  GITHUB_FIX_BRANCH_RE,
  githubFullName,
  githubPullRequestPayload,
  githubPullRequestTriggerConfig,
  githubRepoPatch,
  githubRepoSettingsDefaults,
  githubReviewNodeConfig,
  githubRunSchema,
  githubTokenProblem,
  GITHUB_TOKEN_FORMAT_MESSAGE,
  paramsOf,
  presetOf,
  type GithubRunDto,
} from "../src/index.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const ID = "00000000-0000-4000-8000-000000000001";

const run = (over: Partial<GithubRunDto> = {}): GithubRunDto => ({
  id: ID,
  repo: "polvera-org/polvo-bot",
  prNumber: 42,
  prTitle: "Add a thing",
  prUrl: "https://github.com/polvera-org/polvo-bot/pull/42",
  headSha: SHA,
  fromFork: false,
  kind: "review",
  state: "posted",
  reason: null,
  message: null,
  source: "automation",
  harness: "claude",
  findings: { minor: 1, needsHuman: 0 },
  links: {
    review: null,
    fixPr: null,
    sessionId: null,
    approvalId: null,
    automationId: null,
    automationRunId: null,
  },
  reviewRunId: null,
  fixBranch: null,
  costUsd: null,
  createdAt: "2026-11-10T10:00:00.000Z",
  startedAt: null,
  finishedAt: null,
  ...over,
});

describe("github names", () => {
  it("takes owner/repo and refuses dot names", () => {
    expect(githubFullName.safeParse("polvera-org/polvo-bot").success).toBe(true);
    expect(githubFullName.safeParse("a/..").success).toBe(false);
    expect(githubFullName.safeParse("-a/b").success).toBe(false);
    expect(githubFullName.safeParse("a/b/c").success).toBe(false);
  });

  it("the fix branch passes the push guard's shape", () => {
    const b = githubFixBranch(42, SHA.toUpperCase());
    expect(b).toBe("agent/fix-42-0123456789ab");
    expect(GITHUB_FIX_BRANCH_RE.test(b)).toBe(true);
    expect(/^agent\/[a-z0-9]+(-[a-z0-9]+)*$/.test(b)).toBe(true);
  });
});

describe("github repo switches", () => {
  it("auto fix needs auto review", () => {
    expect(githubRepoPatch.safeParse({ autoFix: true, autoReview: false }).success).toBe(false);
    expect(githubRepoPatch.safeParse({}).success).toBe(false);
    const on = applyGithubRepoPatch(githubRepoSettingsDefaults, { autoReview: true, autoFix: true });
    expect(on).toMatchObject({ autoReview: true, autoFix: true, harness: "claude" });
    expect(presetOf(on)).toBe("review_fix");
    const off = applyGithubRepoPatch(on, { autoReview: false });
    expect(off.autoFix).toBe(false);
    expect(presetOf(off)).toBe("none");
  });

  it("defaults: 20 reviews and 5 fixes a day, claude; params carry them", () => {
    expect(githubRepoSettingsDefaults).toMatchObject({ reviewsPerDay: 20, fixesPerDay: 5, harness: "claude" });
    expect(githubRepoPatch.safeParse({ harness: "codex" }).success).toBe(false);
    expect(paramsOf("a/b", githubRepoSettingsDefaults)).toEqual({
      repo: "a/b",
      harness: "claude",
      reviewsPerDay: 20,
      fixesPerDay: 5,
      checks: [],
    });
  });

  it("connect refuses junk", () => {
    expect(githubConnectInput.safeParse({ token: "github_pat_11AAAAAAAAAAAAAAAAAAAA" }).success).toBe(true);
    expect(githubConnectInput.safeParse({ token: "not a token at all, sorry" }).success).toBe(false);
  });
});

describe("github nodes", () => {
  it("fill defaults and refuse unknown settings", () => {
    expect(githubPullRequestTriggerConfig.parse({ repo: "a/b" })).toMatchObject({
      events: ["opened", "new_commit", "ready_for_review"],
      includeDrafts: false,
      debounceMinutes: 3,
      pollSeconds: 60,
    });
    expect(githubPullRequestTriggerConfig.safeParse({ repo: "a/b", pollSeconds: 5 }).success).toBe(false);
    expect(
      githubReviewNodeConfig.parse({ repo: "a/b", prNumber: 1, headSha: SHA, agentId: "x" }),
    ).toMatchObject({ harness: "claude", reviewsPerDay: 20, reviewsPerPr: 10 });
    expect(githubFixNodeConfig.parse({ reviewId: ID, agentId: "x" })).toMatchObject({
      findings: "minor",
      fixesPerDay: 5,
      checks: [],
    });
    expect(githubEscalateNodeConfig.parse({ reviewId: ID }).label).toBe("needs-human");
    expect(githubEscalateNodeConfig.safeParse({ reviewId: ID, extra: 1 }).success).toBe(false);
  });

  it("caps have hard ceilings a custom automation cannot pass", () => {
    const base = { repo: "a/b", prNumber: 1, headSha: SHA, agentId: "x" };
    expect(githubReviewNodeConfig.safeParse({ ...base, reviewsPerDay: 501 }).success).toBe(false);
    expect(githubFixNodeConfig.safeParse({ reviewId: ID, agentId: "x", fixesPerDay: 101 }).success).toBe(false);
  });

  it("the trigger payload is strict", () => {
    const p = {
      repo: "a/b",
      prNumber: 3,
      prTitle: "t",
      prUrl: "https://github.com/a/b/pull/3",
      headSha: SHA,
      headRef: "feat/x",
      baseRef: "main",
      fromFork: false,
      draft: false,
      authorLogin: "nicolas",
      event: "opened",
      seenAt: "2026-11-10T10:00:00.000Z",
    };
    expect(githubPullRequestPayload.safeParse(p).success).toBe(true);
    expect(githubPullRequestPayload.safeParse({ ...p, event: "merged" }).success).toBe(false);
  });
});

describe("github runs", () => {
  it("a reason must belong to its state", () => {
    expect(githubRunSchema.safeParse(run({ state: "skipped", reason: "own_commit" })).success).toBe(true);
    expect(githubRunSchema.safeParse(run({ state: "skipped", reason: "needs_human" })).success).toBe(false);
    expect(githubRunSchema.safeParse(run({ state: "posted", reason: "duplicate" })).success).toBe(false);
  });

  it("a fork PR is never fixed: its only fix row is skipped/fork", () => {
    expect(githubRunSchema.safeParse(run({ kind: "fix", fromFork: true })).success).toBe(false);
    expect(
      githubRunSchema.safeParse(run({ kind: "fix", fromFork: true, state: "fixed" })).success,
    ).toBe(false);
    expect(
      githubRunSchema.safeParse(
        run({ kind: "fix", fromFork: true, state: "skipped", reason: "fork" }),
      ).success,
    ).toBe(true);
  });

  it("names a pasted text that is not a GitHub token", () => {
    expect(githubTokenProblem("xoxb-1234567890123456789012")).toBe(GITHUB_TOKEN_FORMAT_MESSAGE);
    expect(githubTokenProblem("short")).toBe(GITHUB_TOKEN_FORMAT_MESSAGE);
    expect(githubTokenProblem(42)).toBe(GITHUB_TOKEN_FORMAT_MESSAGE);
    expect(githubTokenProblem("github_pat_11ABCDEFG0123456789_x")).toBeNull();
    expect(githubTokenProblem("ghp_0123456789abcdefghij0123")).toBeNull();
  });
});

describe("github findings", () => {
  it("parses the reviewer's block strictly", () => {
    const ok = {
      version: 1,
      summary: "Looks fine.",
      findings: [
        { severity: "minor", category: "typo", path: "src/a.ts", line: 3, title: "Typo", body: "recieve", fix: "receive" },
      ],
    };
    expect(githubFindingsSchema.safeParse(ok).success).toBe(true);
    const extra = { ...ok, findings: [{ ...ok.findings[0], mention: "@x" }] };
    expect(githubFindingsSchema.safeParse(extra).success).toBe(false);
    const escape = { ...ok, findings: [{ ...ok.findings[0], path: "../etc/passwd" }] };
    expect(githubFindingsSchema.safeParse(escape).success).toBe(false);
  });
});
