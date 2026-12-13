import { evalSourceKey, ScorecardEvidenceSource, type SpaceRef } from "@polvo/kernel";
import { createTestHost } from "@polvo/kernel/testing";
import { describe, expect, it, vi } from "vitest";

import type { GhPull } from "../src/api.js";
import { createGithubEvalSource } from "../src/eval-source.js";
import { createGithubPlugin } from "../src/plugin.js";
import type { GitHubWorkService } from "../src/work.js";
import { databaseAvailable, openTestDb } from "./support.js";

const repo = "acme/app";
const space: SpaceRef = { id: "one", schemaName: "one", slug: "one", timezone: "UTC" };
const base = "d".repeat(40);
const merge = "a".repeat(40);
const head = "c".repeat(40);

function pull(over: Partial<GhPull> = {}): GhPull {
  return {
    number: 42, title: "feat: add it", body: "Adds it.", html_url: "", state: "closed", merged: true, draft: false,
    merged_at: "2026-11-04T12:00:00Z", merge_commit_sha: merge, updated_at: "2026-11-04T12:00:00Z", labels: [],
    user: { login: "octo", id: 7 }, commits: 1, changed_files: 1,
    base: { ref: "main", sha: "b".repeat(40), repo: { full_name: repo } },
    head: { ref: "work", sha: head, repo: { full_name: repo } },
    ...over,
  };
}
const patch = "@@ -1 +1 @@\n-old\n+new";
const file = { filename: "src/a.ts", patch, status: "modified", additions: 1, deletions: 1 };

function fake(over: Record<string, unknown> = {}) {
  const spy = {
    pullDetail: vi.fn(() => Promise.resolve(pull())),
    mergeParents: vi.fn(() => Promise.resolve([base])),
    pullDiff: vi.fn(() => Promise.resolve({ items: [file], truncated: false })),
    mergeFiles: vi.fn(() => Promise.resolve([{ filename: "src/a.ts", status: "modified" as const }])),
    sourceFile: vi.fn(() => Promise.resolve("text")),
    commitPulls: vi.fn(() => Promise.resolve({ items: [], truncated: false })),
    linkedIssues: vi.fn(() => Promise.resolve([])),
    ...over,
  };
  return { spy, source: createGithubEvalSource(spy as unknown as GitHubWorkService) };
}
const subject = (over = {}) => ({
  source: "github", ref: "acme/app#42", version: merge, kind: "code_change", at: new Date("2026-11-04T12:00:00Z"),
  baseVersion: base, meta: { headSha: head }, ...over,
});

describe("github eval source", () => {
  it("has the id and canonical refs", () => {
    const { source } = fake();
    expect(source.id).toBe("github");
    expect(source.canonicalRef("Acme/App#42")).toBe("acme/app#42");
    expect(source.canonicalRef("nope")).toBeNull();
  });

  it("confirms a merged pull with its verified baseline", async () => {
    const { source, spy } = fake();
    expect(await source.confirm(space, "acme/app#42")).toEqual(subject());
    expect(spy.mergeParents).toHaveBeenCalledWith(space, repo, merge);
  });

  it("gives a null baseline when parents are unreadable or unproven, and null for unmerged pulls", async () => {
    const down = fake({ mergeParents: vi.fn(() => Promise.reject(new Error("boom"))) });
    expect(await down.source.confirm(space, "acme/app#42")).toMatchObject({ baseVersion: null });
    const squash = fake({ pullDetail: vi.fn(() => Promise.resolve(pull({ commits: 3 }))) });
    expect(await squash.source.confirm(space, "acme/app#42")).toMatchObject({ baseVersion: null });
    const open = fake({ pullDetail: vi.fn(() => Promise.resolve(pull({ merged: false, merged_at: null, state: "open" }))) });
    expect(await open.source.confirm(space, "acme/app#42")).toBeNull();
  });

  it("lets an upstream failure through", async () => {
    const err = new Error("down");
    const { source } = fake({ pullDetail: vi.fn(() => Promise.reject(err)) });
    await expect(source.confirm(space, "acme/app#42")).rejects.toBe(err);
  });

  it("builds judge sections from a real diff", async () => {
    const { source } = fake();
    const content = await source.content(space, subject());
    if (content.status !== "complete") throw new Error(content.status);
    expect(content.redact).toEqual(["octo", "7", "work"]);
    expect(content.sections.map((s) => s.label)).toEqual(["pr_summary", "linked_issues", "pr_description", "merged_diff"]);
    const diff = content.sections[3]!;
    expect(diff.text).toBe(`diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n${patch}`);
    expect(diff.diffStats).toEqual([{ path: "src/a.ts", additions: 1, deletions: 1 }]);
    expect(JSON.parse(content.sections[0]!.text)).toMatchObject({ repo, pr_number: 42, changed_files: 1 });
    expect(content.sections[1]!.text).toBe("[]");
  });

  it.each([
    ["truncated", { items: [file], truncated: true }],
    ["fewer files than the pull has", { items: [], truncated: false }],
    ["a missing patch", { items: [{ ...file, patch: undefined }], truncated: false }],
    ["a patch that disagrees with its counts", { items: [{ ...file, additions: 2 }], truncated: false }],
  ])("is incomplete for %s", async (_name, snapshot) => {
    const { source } = fake({ pullDiff: vi.fn(() => Promise.resolve(snapshot)) });
    expect(await source.content(space, subject())).toEqual({ status: "incomplete", message: "GitHub did not provide a complete diff." });
  });

  it("is incomplete over 256 KiB and empty with no files", async () => {
    const big = `@@ -1 +1 @@\n-a\n+${"x".repeat(256 * 1024)}`;
    const huge = fake({ pullDiff: vi.fn(() => Promise.resolve({ items: [{ ...file, patch: big }], truncated: false })) });
    expect(await huge.source.content(space, subject())).toEqual({ status: "incomplete", message: "The diff exceeded the fixture size limit." });
    const none = fake({
      pullDetail: vi.fn(() => Promise.resolve(pull({ changed_files: 0 }))),
      pullDiff: vi.fn(() => Promise.resolve({ items: [], truncated: false })),
    });
    expect(await none.source.content(space, subject())).toEqual({ status: "empty" });
  });

  it("will not read content of a merge that moved", async () => {
    const { source } = fake();
    expect(await source.content(space, subject({ version: "e".repeat(40) }))).toMatchObject({ status: "incomplete" });
  });

  it("links defects with core's kinds and hands blame the changed-file count", async () => {
    const earlier = pull({ number: 7, merged_at: "2026-11-01T12:00:00Z" });
    const { source, spy } = fake({
      pullDetail: vi.fn((_s: SpaceRef, _r: string, n: number) => Promise.resolve(n === 7 ? earlier : pull({ title: "fix: it", body: "Regression from #7." }))),
    });
    expect(await source.defectLinks(space, subject())).toMatchObject([{ source: "github", subjectRef: "acme/app#7", defectKind: "fix", defectRef: "acme/app#42", tier: 1 }]);
    const blamed = fake({ pullDetail: vi.fn(() => Promise.resolve(pull({ title: "fix: it", changed_files: 5 }))) });
    const blame = vi.fn(() => Promise.resolve(null));
    await blamed.source.defectLinks(space, subject(), blame);
    expect(blame).toHaveBeenCalledWith(5);
    expect(spy.pullDetail).toHaveBeenCalled();
  });

  it("names the repository and maps changed files", async () => {
    const files = [
      { filename: "a.ts", status: "added" as const },
      { filename: "b.ts", status: "removed" as const },
      { filename: "c.ts", status: "modified" as const },
      { filename: "d.ts", previous_filename: "old.ts", status: "renamed" as const },
    ];
    const { source, spy } = fake({ mergeFiles: vi.fn(() => Promise.resolve(files)) });
    expect(source.repository?.(subject())).toBe(repo);
    expect(await source.changedFiles?.(space, subject())).toEqual([
      { path: "a.ts", before: null, after: "a.ts" },
      { path: "b.ts", before: "b.ts", after: null },
      { path: "c.ts", before: "c.ts", after: "c.ts" },
      { path: "d.ts", before: "old.ts", after: "d.ts" },
    ]);
    expect(spy.mergeFiles).toHaveBeenCalledWith(space, repo, base, merge);
    expect(await source.changedFiles?.(space, subject({ baseVersion: null }))).toBeNull();
    const noPrev = fake({ mergeFiles: vi.fn(() => Promise.resolve([files[0]!, { filename: "e.ts", status: "renamed" as const }])) });
    expect(await noPrev.source.changedFiles?.(space, subject())).toBeNull();
    const incomplete = fake({ mergeFiles: vi.fn(() => Promise.resolve(null)) });
    expect(await incomplete.source.changedFiles?.(space, subject())).toBeNull();
  });

  it("reads file text at the version asked", async () => {
    const { source, spy } = fake();
    expect(await source.fileText?.(space, subject(), base, "src/a.ts")).toBe("text");
    expect(spy.sourceFile).toHaveBeenCalledWith(space, repo, base, "src/a.ts");
  });
});

describe.skipIf(!databaseAvailable())("github plugin load", () => {
  it("provides the eval source and the scorecard evidence service, and declares the event", async () => {
    const db = await openTestDb();
    const plugin = createGithubPlugin();
    const h = await createTestHost({ plugins: [plugin], space: await db.space() });
    try {
      expect(plugin.manifest.uses?.emits).toContain("evals.subject.ready");
      expect(h.kernel.services.get(evalSourceKey("github")).id).toBe("github");
      expect(typeof h.kernel.services.get(ScorecardEvidenceSource).read).toBe("function");
    } finally {
      await h.dispose();
      await db.cleanup();
    }
  });
});
