import type { SpaceRef } from "@polvo/kernel";
import { describe, expect, it, vi } from "vitest";

import type { GitHubWorkService } from "../src/plugins/registry.js";
import { escapedDefects } from "../src/quality/escaped-defects.js";
import { mergedPull } from "../src/quality/provenance.js";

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
    mergeFiles: vi.fn(), sourceFile: vi.fn(), mergeParent: vi.fn(), linkedIssues: vi.fn(() => Promise.resolve([])), pullDiff: vi.fn(), botId: vi.fn(), branchHead: vi.fn(), pullsByHead: vi.fn(), checks: vi.fn(),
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

  it("links explicit regressions and reverts, ignoring ordinary references", async () => {
    const api = github();
    expect(await escapedDefects(api, space, merge, { ...fix, body: "Closes #7 and mentions #8." })).toEqual([]);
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
