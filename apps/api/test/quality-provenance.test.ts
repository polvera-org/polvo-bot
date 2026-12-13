import type { SpaceRef } from "@polvo/kernel";
import { describe, expect, it, vi } from "vitest";

import { GithubError, type GitHubWorkService } from "../src/plugins/registry.js";
import { escapedDefects } from "../src/quality/escaped-defects.js";
import { baselineOf, mergedPull } from "../src/quality/provenance.js";

type Pull = Awaited<ReturnType<GitHubWorkService["pullDetail"]>>;
const repo = "acme/app";
const space: SpaceRef = { id: "one", schemaName: "one", slug: "one", timezone: "UTC" };
function pull(number: number, mergedAt = "2026-11-04T12:00:00Z"): Pull {
  return {
    number, title: "fix: return the expected result", body: "", html_url: "",
    state: "closed", merged: true, draft: false, merged_at: mergedAt, merge_commit_sha: "a".repeat(40),
    updated_at: mergedAt, labels: [], user: null,
    base: { ref: "main", sha: "b".repeat(40), repo: { full_name: repo } },
    head: { ref: "work", sha: "c".repeat(40) },
  };
}
const fix = pull(42);
const merge = mergedPull(repo, fix.number, fix)!;
function github() {
  return {
    pullDetail: vi.fn((_space: SpaceRef, _repo: string, n: number) => Promise.resolve(pull(n, "2026-11-01T12:00:00Z"))),
    commitPulls: vi.fn((_space: SpaceRef, _repo: string, sha: string) => Promise.resolve({
      items: [pull(Number.parseInt(sha[0]!, 16))], truncated: false,
    })),
    mergeFiles: vi.fn(), sourceFile: vi.fn(), mergeParents: vi.fn(), linkedIssues: vi.fn(() => Promise.resolve([])), pullDiff: vi.fn(), botId: vi.fn(), branchHead: vi.fn(), pullsByHead: vi.fn(), checks: vi.fn(),
  } satisfies GitHubWorkService;
}

describe("quality provenance", () => {
  it("requires a merged PR, canonical repository and full SHAs", () => {
    expect(mergedPull("ACME/APP", 42, fix)).toMatchObject({ fullName: repo, mergeSha: "a".repeat(40) });
    expect(mergedPull(repo, 42, { ...fix, merged: false, merged_at: null })).toBeNull();
    expect(mergedPull(repo, 42, { ...fix, merge_commit_sha: "aaa" })).toBeNull();
    expect(mergedPull(repo, 42, { ...fix, merged_at: "1" })).toBeNull();
    expect(mergedPull("other/app", 42, fix)).toBeNull();
  });

  it("uses the first parent for merge commits or proven single-commit PRs", () => {
    const sha = merge.mergeSha;
    const parent = "d".repeat(40);
    expect(baselineOf(sha, [parent, "e".repeat(40)], undefined)).toBe(parent);
    expect(baselineOf(sha, [parent], 1)).toBe(parent);
    expect(baselineOf(sha, [parent], 2)).toBe("");
    expect(baselineOf(sha, [parent], undefined)).toBe("");
    expect(baselineOf(sha, [parent], null)).toBe("");
    expect(baselineOf(sha, [sha], 1)).toBe("");
    expect(baselineOf(sha, null, 1)).toBe("");
  });

  it("continues after a causal reference returns a typed 404 and propagates other upstream failures", async () => {
    const api = github();
    const body = "Regression from #6. Regression from #7.";
    api.pullDetail.mockRejectedValueOnce(new GithubError("not_found", "fixture", { status: 404 }));
    expect(await escapedDefects(api, space, merge, { ...fix, body })).toMatchObject([{ introducedPrNumber: 7 }]);
    const denied = new GithubError("forbidden", "fixture", { status: 403 });
    api.pullDetail.mockRejectedValueOnce(denied);
    await expect(escapedDefects(api, space, merge, { ...fix, body })).rejects.toBe(denied);
  });

  it("links explicit regressions and reverts, ignoring ordinary references", async () => {
    const api = github();
    expect(await escapedDefects(api, space, merge, { ...fix, body: "Closes #7 and mentions #8." })).toEqual([]);
    for (const body of ["This is not caused by #7", "Not a regression from #7", "regression from #7 is unrelated"]) {
      expect(await escapedDefects(api, space, merge, { ...fix, body })).toEqual([]);
    }
    expect(api.pullDetail).not.toHaveBeenCalled();
    expect(await escapedDefects(api, space, merge, { ...fix, body: "Regression from #7." }))
      .toMatchObject([{ introducedPrNumber: 7, tier: 1, confidence: "high" }]);
    expect(await escapedDefects(api, space, merge, { ...fix, title: 'Revert "change"', body: "This reverts commit aaaaaaa." }))
      .toMatchObject([{ introducedPrNumber: 10, defectKind: "revert" }]);
  });

  it("applies the time window, concentration threshold and scatter cutoff", async () => {
    const api = github();
    const hashes = (...digits: (string | null)[]) => () => Promise.resolve(digits.map((digit) => digit?.repeat(40) ?? null));
    expect(await escapedDefects(api, space, merge, fix, hashes("a", "a", "a", "b")))
      .toMatchObject([{ introducedPrNumber: 10, tier: 2, confidence: "medium" }]);
    expect(await escapedDefects(api, space, merge, fix, hashes("a", "a", "a", "a", "a", "b", "b", null, null, null)))
      .toMatchObject([{ introducedPrNumber: 10, tier: 2 }]);
    expect(await escapedDefects(api, space, merge, fix, hashes("a", "b", "c", "d"))).toEqual([]);
    expect(await escapedDefects(api, space, merge, fix, hashes("a", "a", null, null))).toEqual([]);
    api.pullDetail.mockResolvedValue(pull(10, "2026-08-01T12:00:00Z"));
    expect(await escapedDefects(api, space, merge, fix, hashes("a"))).toEqual([]);
  });
});
