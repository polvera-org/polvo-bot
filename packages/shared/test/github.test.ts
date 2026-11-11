import { describe, expect, it } from "vitest";

import {
  applyGithubRepoPatch,
  githubConnectInput,
  githubFindingsSchema,
  githubFixBranch,
  GITHUB_FIX_BRANCH_RE,
  githubFullName,
  githubRepoPatch,
  githubRepoSettingsDefaults,
  githubRerunInput,
  githubRunSchema,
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
  trigger: "poll",
  findings: { minor: 1, needsHuman: 0 },
  links: { review: null, fixPr: null, sessionId: null, approvalId: null },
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

describe("github repo settings", () => {
  it("auto fix needs auto review", () => {
    expect(githubRepoPatch.safeParse({ autoFix: true, autoReview: false }).success).toBe(false);
    expect(githubRepoPatch.safeParse({}).success).toBe(false);
    const on = applyGithubRepoPatch(githubRepoSettingsDefaults, { autoReview: true, autoFix: true });
    expect(on).toMatchObject({ autoReview: true, autoFix: true, harness: "claude" });
    expect(applyGithubRepoPatch(on, { autoReview: false }).autoFix).toBe(false);
  });

  it("defaults: 20 reviews and 5 fixes a day, claude", () => {
    expect(githubRepoSettingsDefaults).toMatchObject({ reviewsPerDay: 20, fixesPerDay: 5, harness: "claude" });
    expect(githubRepoPatch.safeParse({ harness: "codex" }).success).toBe(false);
  });

  it("rerun defaults to a review; connect refuses junk", () => {
    expect(githubRerunInput.parse({ repo: "a/b", prNumber: 1 }).kind).toBe("review");
    expect(githubConnectInput.safeParse({ token: "github_pat_11AAAAAAAAAAAAAAAAAAAA" }).success).toBe(true);
    expect(githubConnectInput.safeParse({ token: "not a token at all, sorry" }).success).toBe(false);
  });
});

describe("github runs", () => {
  it("a reason must belong to its state", () => {
    expect(githubRunSchema.safeParse(run({ state: "skipped", reason: "own_commit" })).success).toBe(true);
    expect(githubRunSchema.safeParse(run({ state: "skipped", reason: "needs_human" })).success).toBe(false);
    expect(githubRunSchema.safeParse(run({ state: "posted", reason: "duplicate" })).success).toBe(false);
  });

  it("a fork PR is never fixed", () => {
    expect(githubRunSchema.safeParse(run({ kind: "fix", fromFork: true })).success).toBe(false);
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
