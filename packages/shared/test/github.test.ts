import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  applyGithubRepoPatch,
  githubAutomationParams,
  githubConnectInput,
  GITHUB_DEFAULT_CAPS,
  GITHUB_MAX_CAPS,
  githubConnectionSchema,
  githubDismissResult,
  githubEscalateNodeConfig,
  GITHUB_FINDING_CATEGORIES,
  githubFindingsSchema,
  githubFixBranch,
  githubFixCheckoutBranch,
  githubFixNodeConfig,
  githubSyncBranch,
  GITHUB_FIX_BRANCH_RE,
  githubFullName,
  githubPullRequestPayload,
  githubPullRequestTriggerConfig,
  githubRepoPatch,
  githubRepoSettingsDefaults,
  githubReviewNodeConfig,
  GITHUB_SUGGESTED_DIFF_LINES,
  githubRunSchema,
  githubTokenProblem,
  queueEntrySchema,
  waitsOnOwner,
  GITHUB_TOKEN_FORMAT_MESSAGE,
  githubRepoSettingsSchema,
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

  it("the fix branch is polvo/ on GitHub and agent/ in the checkout; both, and the old name, are polvo's", () => {
    const b = githubFixBranch(42, SHA.toUpperCase());
    expect(b).toBe("polvo/fix-42-0123456789ab");
    expect(/^polvo\/[a-z0-9]+(-[a-z0-9]+)*$/.test(b)).toBe(true);
    const local = githubFixCheckoutBranch(42, SHA.toUpperCase());
    expect(local).toBe("agent/fix-42-0123456789ab");
    // The local branch passes the workspace guard's shape.
    expect(/^agent\/[a-z0-9]+(-[a-z0-9]+)*$/.test(local)).toBe(true);
    // Fix PRs opened before the rename (`agent/fix-…`) are still recognised as polvo's own.
    for (const name of [b, local]) expect(GITHUB_FIX_BRANCH_RE.test(name)).toBe(true);
    // A base sync's merge branch into a held head (#414) is polvo's own too.
    expect(githubSyncBranch(414)).toBe("polvo/sync_414");
    expect(GITHUB_FIX_BRANCH_RE.test(githubSyncBranch(414))).toBe(true);
    // A chat or proposal titled "Sync" (or "Sync 2") publishes `polvo/sync`, then `polvo/sync-2`…:
    // those are a person's pull requests, reviewed and fixed like any other.
    for (const name of [
      "polvo/fix-all-chats-new-chat-button-name",
      "polvo/fix-42-0123",
      "feature/fix-42-0123456789ab",
      "polvo/sync",
      "polvo/sync-2",
      "polvo/sync-4",
      "polvo/sync-414",
      "polvo/sync_0",
      "polvo/sync_4x",
      "agent/sync_4",
      "agent/sync-4",
    ])
      expect(GITHUB_FIX_BRANCH_RE.test(name)).toBe(false);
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
    // Any harness id the kernel would register; which one may run on GitHub is the server's call.
    expect(githubRepoPatch.safeParse({ harness: "codex" }).success).toBe(true);
    for (const bad of ["", "x", "Codex", "codex acp", "-codex", "a".repeat(32), "../claude"])
      expect(githubRepoPatch.safeParse({ harness: bad }).success).toBe(false);
    expect(paramsOf("a/b", githubRepoSettingsDefaults)).toEqual({
      repo: "a/b",
      harness: "claude",
      reviewsPerDay: 20,
      fixesPerDay: 5,
      checks: [],
      answerers: [],
      landFixes: "never",
      checksMode: "ci",
      onlyLabel: "",
    });
  });

  it("picks the preset from the fix mode; autoFix follows it", () => {
    const on = applyGithubRepoPatch(githubRepoSettingsDefaults, { autoReview: true, autoFix: true });
    expect(on).toMatchObject({ fixMode: "small", autoFix: true });
    const all = applyGithubRepoPatch(on, { fixMode: "all" });
    expect(all).toMatchObject({ fixMode: "all", autoFix: true });
    expect(presetOf(all)).toBe("review_resolve");
    // An older client's autoFix: true keeps the mode that is on.
    expect(applyGithubRepoPatch(all, { autoFix: true }).fixMode).toBe("all");
    expect(applyGithubRepoPatch(all, { autoFix: false })).toMatchObject({ fixMode: "off", autoFix: false });
    expect(presetOf(applyGithubRepoPatch(all, { fixMode: "off" }))).toBe("review");
    expect(applyGithubRepoPatch(all, { autoReview: false })).toMatchObject({ fixMode: "off", autoFix: false });
    expect(githubRepoPatch.safeParse({ fixMode: "all", autoReview: false }).success).toBe(false);
    expect(githubRepoPatch.safeParse({ fixMode: "all", autoFix: false }).success).toBe(false);
    expect(githubRepoPatch.safeParse({ fixMode: "small", autoFix: true }).success).toBe(true);
    expect(githubRepoPatch.safeParse({ fixMode: "everything" }).success).toBe(false);
  });

  it("answerers: logins in the patch, ids in the settings, and empty by default", () => {
    expect(githubRepoPatch.safeParse({ answerers: [] }).success).toBe(true);
    expect(githubRepoPatch.safeParse({ answerers: ["nicolas", "polvera-bot"] }).success).toBe(true);
    expect(githubRepoPatch.safeParse({ answerers: ["not a login"] }).success).toBe(false);
    expect(githubRepoPatch.safeParse({ answerers: [{ id: 1, login: "x" }] }).success).toBe(false);
    // Logins are resolved by the server; applying the patch leaves the saved ids alone.
    const saved = { ...githubRepoSettingsDefaults, answerers: [{ id: 7, login: "nicolas" }] };
    expect(applyGithubRepoPatch(saved, { answerers: ["someone"] }).answerers).toEqual(saved.answerers);
    expect(githubRepoSettingsSchema.safeParse(githubRepoSettingsDefaults).success).toBe(true);
    expect(githubRepoSettingsSchema.safeParse(saved).success).toBe(true);
    expect(
      githubRepoSettingsSchema.safeParse({ ...saved, answerers: [{ id: 0, login: "nicolas" }] }).success,
    ).toBe(false);
  });

  it("parameters stored before answerers and landing still parse; landing is the new option's", () => {
    const old = { repo: "a/b", harness: "claude", reviewsPerDay: 20, fixesPerDay: 5, checks: [] };
    expect(githubAutomationParams.parse(old)).toMatchObject({ answerers: [], landFixes: "never" });
    const all = applyGithubRepoPatch(githubRepoSettingsDefaults, { autoReview: true, fixMode: "all" });
    expect(paramsOf("a/b", all).landFixes).toBe("own_prs");
    expect(paramsOf("a/b", { ...all, fixMode: "small" }).landFixes).toBe("never");
    expect(githubAutomationParams.safeParse({ ...old, landFixes: "always" }).success).toBe(false);
  });

  it("same_repo: the owner's choice under Review and fix issues only", () => {
    const all = applyGithubRepoPatch(githubRepoSettingsDefaults, { autoReview: true, fixMode: "all", landFixes: "same_repo" });
    expect(all.landFixes).toBe("same_repo");
    expect(paramsOf("a/b", all).landFixes).toBe("same_repo");
    expect(paramsOf("a/b", { ...all, landFixes: "never" }).landFixes).toBe("own_prs");
    expect(paramsOf("a/b", { ...all, fixMode: "small" }).landFixes).toBe("never");
    expect(githubAutomationParams.safeParse({ ...paramsOf("a/b", all) }).success).toBe(true);
    expect(githubRepoPatch.safeParse({ landFixes: "same_repo" }).success).toBe(true);
    expect(githubRepoPatch.safeParse({ landFixes: "always" }).success).toBe(false);
    expect(githubFixNodeConfig.parse({ reviewId: ID, agentId: "x", landFixes: "same_repo" }).landFixes).toBe("same_repo");
  });

  it("checksMode: GitHub CI by default, the sandbox when chosen, and stored params without it still parse", () => {
    const old = { repo: "a/b", harness: "claude", reviewsPerDay: 20, fixesPerDay: 5, checks: [] };
    expect(githubAutomationParams.parse(old).checksMode).toBe("ci");
    expect(githubRepoSettingsDefaults.checksMode).toBe("ci");
    const all = applyGithubRepoPatch(githubRepoSettingsDefaults, { autoReview: true, fixMode: "all", checksMode: "sandbox" });
    expect(paramsOf("a/b", all).checksMode).toBe("sandbox");
    expect(githubRepoPatch.safeParse({ checksMode: "local" }).success).toBe(false);
    expect(githubFixNodeConfig.parse({ reviewId: ID, agentId: "x" }).checksMode).toBe("ci");
  });

  it("onlyLabel: empty by default everywhere, saved and passed to the managed automation (#235)", () => {
    const old = { repo: "a/b", harness: "claude", reviewsPerDay: 20, fixesPerDay: 5, checks: [] };
    expect(githubAutomationParams.parse(old).onlyLabel).toBe("");
    expect(githubPullRequestTriggerConfig.parse({ repo: "a/b" }).onlyLabel).toBe("");
    expect(githubRepoSettingsDefaults.onlyLabel).toBe("");
    const next = applyGithubRepoPatch(githubRepoSettingsDefaults, { autoReview: true, onlyLabel: "auto-review" });
    expect(next.onlyLabel).toBe("auto-review");
    expect(paramsOf("a/b", next).onlyLabel).toBe("auto-review");
    expect(githubRepoPatch.parse({ onlyLabel: "  needs review " }).onlyLabel).toBe("needs review");
    expect(githubPullRequestTriggerConfig.parse({ repo: "a/b", onlyLabel: "Auto-Review" }).onlyLabel).toBe("Auto-Review");
    const long = "x".repeat(51);
    expect(githubRepoPatch.safeParse({ onlyLabel: "x".repeat(50) }).success).toBe(true);
    expect(githubRepoPatch.safeParse({ onlyLabel: long }).success).toBe(false);
    expect(githubAutomationParams.safeParse({ ...old, onlyLabel: long }).success).toBe(false);
    expect(githubPullRequestTriggerConfig.safeParse({ repo: "a/b", onlyLabel: long }).success).toBe(false);
    expect(githubRepoPatch.safeParse({ onlyLabel: "two\nlines" }).success).toBe(false);
    expect(githubRepoSettingsSchema.safeParse({ ...githubRepoSettingsDefaults, onlyLabel: long }).success).toBe(false);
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
    expect(githubFixNodeConfig.parse({ reviewId: ID, agentId: "x" })).toMatchObject({
      attempts: 2,
      landFixes: "never",
      noChecks: "draft",
    });
    expect(
      githubReviewNodeConfig.parse({ repo: "a/b", prNumber: 1, headSha: SHA, agentId: "x" }).rubric,
    ).toBe("standard");
    expect(githubEscalateNodeConfig.parse({ reviewId: ID }).label).toBe("needs-human");
    expect(githubEscalateNodeConfig.safeParse({ reviewId: ID, extra: 1 }).success).toBe(false);
  });

  it("pull requests from forks: skipped unless the trigger says review, under a cap of their own (#116)", () => {
    // A trigger saved before the setting existed has no `forks`: it reads as skip.
    expect(githubPullRequestTriggerConfig.parse({ repo: "a/b" }).forks).toBe("skip");
    expect(githubPullRequestTriggerConfig.parse({ repo: "a/b", events: ["opened", "answered"], answerers: [] }).forks).toBe("skip");
    expect(githubPullRequestTriggerConfig.parse({ repo: "a/b", forks: "review" }).forks).toBe("review");
    expect(githubPullRequestTriggerConfig.safeParse({ repo: "a/b", forks: "fix" }).success).toBe(false);
    const base = { repo: "a/b", prNumber: 1, headSha: SHA, agentId: "x" };
    expect(GITHUB_DEFAULT_CAPS.forkReviewsPerDay).toBe(3);
    expect(githubReviewNodeConfig.parse(base)).toMatchObject({ reviewsPerDay: 20, forkReviewsPerDay: 3 });
    expect(githubReviewNodeConfig.parse({ ...base, forkReviewsPerDay: 0 }).forkReviewsPerDay).toBe(0);
    expect(githubReviewNodeConfig.safeParse({ ...base, forkReviewsPerDay: GITHUB_MAX_CAPS.forkReviewsPerDay + 1 }).success).toBe(false);
  });

  it("the review step takes \"Who may answer\" by id; a step saved without it reads none (#116)", () => {
    const base = { repo: "a/b", prNumber: 1, headSha: SHA, agentId: "x" };
    expect(githubReviewNodeConfig.parse(base).answerers).toEqual([]);
    expect(githubReviewNodeConfig.parse({ ...base, answerers: [{ id: 7, login: "owner" }] }).answerers).toEqual([{ id: 7, login: "owner" }]);
    // A login alone is not an account: the settings resolve it to an id before it is saved.
    expect(githubReviewNodeConfig.safeParse({ ...base, answerers: ["owner"] }).success).toBe(false);
  });

  it("the size limit is off unless a number is stored, and a stored number round-trips", () => {
    const base = { repo: "a/b", prNumber: 1, headSha: SHA, agentId: "x" };
    expect(githubReviewNodeConfig.parse(base).maxDiffLines).toBeUndefined();
    expect(githubReviewNodeConfig.parse({ ...base, maxDiffLines: 3000 }).maxDiffLines).toBe(3000);
    expect(githubReviewNodeConfig.parse({ ...base, maxDiffLines: 8000 }).maxDiffLines).toBe(8000);
    expect(githubReviewNodeConfig.safeParse({ ...base, maxDiffLines: 99 }).success).toBe(false);
    expect(githubReviewNodeConfig.safeParse({ ...base, maxDiffLines: 20_001 }).success).toBe(false);
    const field = (z.toJSONSchema(githubReviewNodeConfig, { io: "input" }) as { properties: Record<string, Record<string, unknown>>; required?: string[] })
      .properties.maxDiffLines!;
    expect(field).toMatchObject({ widget: "limit", limitLabel: "Max changed lines", examples: [GITHUB_SUGGESTED_DIFF_LINES], minimum: 100, maximum: 20_000 });
    expect(field.default).toBeUndefined();
  });

  it("caps have hard ceilings a custom automation cannot pass", () => {
    const base = { repo: "a/b", prNumber: 1, headSha: SHA, agentId: "x" };
    expect(githubReviewNodeConfig.safeParse({ ...base, reviewsPerDay: 501 }).success).toBe(false);
    expect(githubFixNodeConfig.safeParse({ reviewId: ID, agentId: "x", fixesPerDay: 101 }).success).toBe(false);
    expect(githubFixNodeConfig.safeParse({ reviewId: ID, agentId: "x", attempts: 7 }).success).toBe(false);
    expect(githubFixNodeConfig.safeParse({ reviewId: ID, agentId: "x", attempts: 0 }).success).toBe(false);
  });

  it("the new fix scopes, rubric and answered event", () => {
    const fix = githubFixNodeConfig.parse({
      reviewId: ID,
      agentId: "x",
      findings: "answered",
      headSha: SHA,
      questionIds: [ID],
      attempts: 4,
      landFixes: "own_prs",
      noChecks: "refuse",
    });
    expect(fix).toMatchObject({ findings: "answered", headSha: SHA, questionIds: [ID], attempts: 4 });
    expect(githubFixNodeConfig.safeParse({ reviewId: ID, agentId: "x", findings: "all" }).success).toBe(true);
    expect(githubFixNodeConfig.safeParse({ reviewId: ID, agentId: "x", questionIds: [] }).success).toBe(false);
    expect(githubFixNodeConfig.safeParse({ reviewId: ID, agentId: "x", headSha: "abc" }).success).toBe(false);
    const base = { repo: "a/b", prNumber: 1, headSha: SHA, agentId: "x" };
    expect(githubReviewNodeConfig.parse({ ...base, rubric: "autonomous" }).rubric).toBe("autonomous");
    expect(githubReviewNodeConfig.safeParse({ ...base, rubric: "lenient" }).success).toBe(false);
    expect(
      githubPullRequestTriggerConfig.parse({ repo: "a/b", events: ["new_commit", "answered"] }).events,
    ).toEqual(["new_commit", "answered"]);
    // Who may answer: ids and logins; none (anyone) by default.
    expect(githubPullRequestTriggerConfig.parse({ repo: "a/b" }).answerers).toEqual([]);
    expect(githubPullRequestTriggerConfig.parse({ repo: "a/b", answerers: [{ id: 7, login: "nicolas" }] }).answerers).toEqual([
      { id: 7, login: "nicolas" },
    ]);
    expect(githubPullRequestTriggerConfig.safeParse({ repo: "a/b", answerers: ["nicolas"] }).success).toBe(false);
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
    // CI on the head finished red (github-loop §3.2): same shape as a head event.
    expect(githubPullRequestPayload.safeParse({ ...p, event: "ci_failed" }).success).toBe(true);
    // CI ran on a head whose fix waited for it: the review to fix rides along.
    expect(githubPullRequestPayload.safeParse({ ...p, event: "ci_resumed", reviewId: ID }).success).toBe(true);
    const answered = { ...p, event: "answered", questionIds: [ID] };
    expect(githubPullRequestPayload.safeParse(answered).success).toBe(true);
    expect(githubPullRequestPayload.safeParse({ ...answered, questionIds: ["x"] }).success).toBe(false);
    expect(githubPullRequestPayload.safeParse({ ...answered, reviewId: ID }).success).toBe(true);
    expect(githubPullRequestPayload.safeParse({ ...answered, reviewId: "x" }).success).toBe(false);
  });
});

describe("github runs", () => {
  it("a reason must belong to its state", () => {
    expect(githubRunSchema.safeParse(run({ state: "skipped", reason: "own_commit" })).success).toBe(true);
    expect(githubRunSchema.safeParse(run({ state: "skipped", reason: "needs_human" })).success).toBe(false);
    expect(githubRunSchema.safeParse(run({ state: "posted", reason: "duplicate" })).success).toBe(false);
    expect(githubRunSchema.safeParse(run({ state: "skipped", reason: "rounds_used" })).success).toBe(true);
    expect(githubRunSchema.safeParse(run({ state: "skipped", reason: "ci_not_run" })).success).toBe(true);
    expect(githubRunSchema.safeParse(run({ state: "failed", reason: "ci_not_run" })).success).toBe(false);
    for (const reason of ["checks_baseline_red", "attempts_used"] as const) {
      expect(githubRunSchema.safeParse(run({ kind: "fix", state: "escalated", reason })).success).toBe(true);
      expect(githubRunSchema.safeParse(run({ kind: "fix", state: "failed", reason })).success).toBe(false);
    }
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

  const v1 = {
    severity: "needs_human",
    category: "design",
    path: null,
    line: null,
    title: "Which store?",
    body: "Two ways.",
    fix: null,
  };
  const question = {
    ...v1,
    question: "Keep the cache in Postgres or in memory?",
    options: ["Postgres", "Memory"],
    recommended: "Postgres",
  };

  it("version 1 still parses, and keeps its own rules", () => {
    const parsed = githubFindingsSchema.parse({ version: 1, summary: "s", findings: [v1] });
    expect(parsed.version).toBe(1);
    expect(parsed.findings[0]).toEqual(v1);
    expect(
      githubFindingsSchema.safeParse({ version: 1, summary: "s", findings: [{ ...v1, severity: "major" }] }).success,
    ).toBe(false);
    expect(githubFindingsSchema.safeParse({ version: 1, summary: "s", findings: [question] }).success).toBe(false);
    expect(githubFindingsSchema.safeParse({ version: 3, summary: "s", findings: [] }).success).toBe(false);
  });

  it("version 2: a question carries its options and pick, a major its decision", () => {
    const minor = { ...v1, severity: "minor", category: "typo", fix: "Rename it." };
    const major = { ...v1, severity: "major", category: "bug", decision: "Chose a guard over a retry because the caller retries." };
    const ok = githubFindingsSchema.parse({ version: 2, summary: "s", findings: [question, major, minor] });
    expect(ok.version).toBe(2);
    expect(ok.findings[2]).toMatchObject({ question: null, options: null, recommended: null, decision: null });
    const v2 = (f: object) => githubFindingsSchema.safeParse({ version: 2, summary: "s", findings: [f] }).success;
    expect(v2(v1)).toBe(false);
    expect(v2({ ...question, recommended: "Disk" })).toBe(false);
    expect(v2({ ...question, options: ["Postgres"] })).toBe(false);
    expect(v2({ ...question, options: ["a", "b", "c", "d", "e"] })).toBe(false);
    expect(v2({ ...question, question: "Keep the cache in Postgres." })).toBe(false);
    expect(v2({ ...question, extra: 1 })).toBe(false);
    expect(v2({ ...major, decision: null })).toBe(false);
    expect(v2({ ...minor, severity: "major" })).toBe(false);
  });

  // #258: who is allowed to do something is a category of its own. Additive: stored rows still parse.
  it("takes category permissions in both versions, and every older category still parses", () => {
    expect(GITHUB_FINDING_CATEGORIES).toContain("permissions");
    const permissions = { ...v1, category: "permissions" };
    expect(githubFindingsSchema.safeParse({ version: 1, summary: "s", findings: [permissions] }).success).toBe(true);
    expect(githubFindingsSchema.safeParse({ version: 2, summary: "s", findings: [{ ...question, category: "permissions" }] }).success).toBe(
      true,
    );
    // The categories stored before #258, written out so a removal or a rename fails here.
    for (const category of ["style", "lint", "typo", "bug", "design", "security", "behaviour", "tests", "other"]) {
      expect(githubFindingsSchema.safeParse({ version: 1, summary: "s", findings: [{ ...v1, category }] }).success).toBe(true);
      expect(githubFindingsSchema.safeParse({ version: 2, summary: "s", findings: [{ ...question, category }] }).success).toBe(true);
    }
  });
});

describe("a github queue entry to review again", () => {
  const entry = {
    id: "github:11111111-1111-4111-8111-111111111111",
    kind: "github",
    sourceId: "11111111-1111-4111-8111-111111111111",
    title: "Stopped: Add chat tabs",
    from: { kind: "automation", threadId: null, agentId: null, label: "Review new PRs · acme/app" },
    asks: "Polvo did not review it.",
    details: [],
    actions: ["retry", "open"],
    link: "/settings/github",
    url: "https://github.com/acme/app/pull/4",
    retry: { owner: "acme", repo: "app", number: 4 },
    blocking: false,
    problem: null,
    since: "2026-11-20T09:00:00.000Z",
    expiresAt: null,
    state: "waiting",
  };

  it("names the pull request its re-run route takes, and waits on the owner", () => {
    const parsed = queueEntrySchema.parse(entry);
    expect(parsed.retry).toEqual({ owner: "acme", repo: "app", number: 4 });
    expect(waitsOnOwner(parsed)).toBe(true);
  });

  it("is absent on every other entry, and refuses a pull request without a number", () => {
    const { retry: _retry, ...plain } = entry;
    expect(queueEntrySchema.parse({ ...plain, actions: ["open"] }).retry).toBeUndefined();
    expect(queueEntrySchema.safeParse({ ...entry, retry: { owner: "acme", repo: "app", number: 0 } }).success).toBe(false);
    expect(queueEntrySchema.safeParse({ ...entry, retry: { owner: "", repo: "app", number: 4 } }).success).toBe(false);
  });
});

describe("a github queue entry to dismiss (#153)", () => {
  const entry = {
    id: "github:22222222-2222-4222-8222-222222222222",
    kind: "github",
    sourceId: "22222222-2222-4222-8222-222222222222",
    title: "Stopped: Add chat tabs",
    from: { kind: "automation", threadId: null, agentId: null, label: "Review new PRs · acme/app" },
    asks: "The loop stopped and waits on you.",
    details: [],
    actions: ["retry", "dismiss", "open"],
    link: "/settings/github",
    url: "https://github.com/acme/app/pull/4",
    retry: { owner: "acme", repo: "app", number: 4 },
    blocking: false,
    problem: null,
    since: "2026-11-20T09:00:00.000Z",
    expiresAt: null,
    state: "waiting",
  };

  it("carries dismiss beside retry, and a dismiss-only entry still waits on the owner", () => {
    expect(queueEntrySchema.parse(entry).actions).toEqual(["retry", "dismiss", "open"]);
    const { retry: _retry, ...plain } = entry;
    const parsed = queueEntrySchema.parse({ ...plain, actions: ["dismiss", "open"] });
    expect(waitsOnOwner(parsed)).toBe(true);
  });

  it("answers POST /api/plugins/github/runs/:id/dismiss with whether it is dismissed", () => {
    expect(githubDismissResult.parse({ dismissed: true })).toEqual({ dismissed: true });
    expect(githubDismissResult.safeParse({}).success).toBe(false);
  });
});

describe("github connection: what the review loop lacks", () => {
  const dto = {
    status: "ok",
    message: "Connected as polvo-bot. The token never expires.",
    login: "polvo-bot",
    userId: 42,
    avatarUrl: null,
    tokenKind: "fine_grained",
    scopes: [{ permission: "actions", access: "none" }],
    missing: [],
    loopMissing: [{ permission: "actions", access: "read" }],
    expiresAt: null,
    tokenPageUrl: "https://github.com/settings/personal-access-tokens/new",
    checkedAt: null,
  };

  it("is carried beside a working status, apart from what automations miss", () => {
    const parsed = githubConnectionSchema.parse(dto);
    expect(parsed.status).toBe("ok");
    expect(parsed.missing).toEqual([]);
    expect(parsed.loopMissing).toEqual([{ permission: "actions", access: "read" }]);
    expect(githubConnectionSchema.parse({ ...dto, loopMissing: [] }).loopMissing).toEqual([]);
  });

  it("is always sent, and names only permissions the plugin knows", () => {
    const { loopMissing: _gone, ...without } = dto;
    expect(githubConnectionSchema.safeParse(without).success).toBe(false);
    expect(githubConnectionSchema.safeParse({ ...dto, loopMissing: [{ permission: "checks", access: "read" }] }).success).toBe(false);
  });
});
