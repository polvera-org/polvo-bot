import { addMember, getSpace, listMembers } from "@polvo/db";
import { evalSourceKey, type SpaceRef } from "@polvo/kernel";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { GitHubWork, type GitHubWorkService } from "../../src/plugins/registry.js";
import { createEvals } from "../../src/evals/service.js";
import { spaceRefOf } from "../../src/spaces.js";
import { dbReachable } from "../e2e/support/stack.js";
import { startManage, type Manage } from "./support/manage.js";

const repo = "acme/app";
const url = "/api/quality/prs/Acme/App";
const baseSha = "a".repeat(40);
const mergeSha = "b".repeat(40);
const head = "c".repeat(40);
const target = (number: number | string) => ({ rubricId: "pr-quality", source: "github", ref: `${repo}#${number}` });
const ready = (spaceId: string, number: number) => ({ spaceId, source: "github", ref: `${repo}#${number}`, kind: "code_change" });
const delta = { lang: "ts" as const, eslint: null, importGraph: null, largeFiles: [], largeFilesGrown: 0 };
type Pull = Awaited<ReturnType<GitHubWorkService["pullDetail"]>>;
function pull(number: number, merged = true): Pull {
  return {
    number, merged, state: "closed", merge_commit_sha: mergeSha,
    merged_at: merged ? "2026-12-01T12:00:00Z" : null, updated_at: "2026-12-01T12:00:00Z",
    title: "feat: make work visible", body: "", draft: false, labels: [], user: null, html_url: "",
    base: { ref: "main", sha: head, repo: { full_name: repo } }, head: { ref: "topic", sha: head },
    changed_files: 1, commits: 1,
  };
}

describe.skipIf(!(await dbReachable()))("PR quality API", () => {
  let m: Manage;
  let space: SpaceRef;
  let github: GitHubWorkService;
  const readPull = vi.fn<GitHubWorkService["pullDetail"]>(
    (_space, _repo, number) => Promise.resolve(pull(number, number !== 2)),
  );
  beforeAll(async () => {
    m = await startManage({ mode: "fake", logDestination: { write() {} } });
    space = spaceRefOf((await getSpace(m.spaceId))!);
    github = m.composed.deps.kernel.services.maybe(GitHubWork)!;
    vi.spyOn(github, "pullDetail").mockImplementation(readPull);
    vi.spyOn(github, "mergeParents").mockResolvedValue([baseSha]);
    vi.spyOn(github, "mergeFiles").mockResolvedValue([]);
    vi.spyOn(github, "linkedIssues").mockResolvedValue([]);
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("records observed merges and ignores closed-unmerged PRs", async () => {
    const events = m.composed.deps.kernel.events;
    events.emit("evals.subject.ready", ready(space.id, 1));
    events.emit("evals.subject.ready", ready(space.id, 2));
    await vi.waitFor(async () => {
      const result = await m.c.get(`${url}/1`);
      expect(result.json).toMatchObject({ result: { subjectRef: `${repo}#1`, subjectVersion: mergeSha, baseVersion: baseSha, state: "skipped",
        costMicrousd: 0, staticDelta: { eslint: null, importGraph: null }, errorMessage: "Rubric scoring is unavailable pending calibration approval." } });
    });
    expect((await m.c.get(`${url}/2`)).json).toMatchObject({ result: null });
    expect((await m.c.call("POST", `${url}/2/score`)).json).toEqual({ state: "skipped", skipReason: "not_merged" });
  });

  it("authorizes writes using current membership and bounds route input", async () => {
    const user = (await listMembers(space.id)).find((member) => member.role === "owner")!;
    await addMember({ spaceId: space.id, userId: user.userId, role: "member" });
    try {
      expect((await m.c.get(`${url}/1`)).status).toBe(200);
      expect((await m.c.call("POST", `${url}/1/score`, {})).status).toBe(403);
      expect((await m.c.call("POST", `${url}/1/static`, { baseSha, mergeSha, staticDelta: delta })).status).toBe(403);
    } finally {
      await addMember({ spaceId: space.id, userId: user.userId, role: "owner" });
    }
    for (const n of ["0", "1e3", "2147483648", "0001"]) expect((await m.c.get(`${url}/${n}`)).status).toBe(400);
  });

  it("checks the exact merge SHA and preserves a same-merge upload on rescore", async () => {
    const staticUrl = `${url}/3/static`;
    expect((await m.c.call("POST", staticUrl, delta)).status).toBe(400);
    expect((await m.c.call("POST", staticUrl, { baseSha, mergeSha: head, staticDelta: delta })).status).toBe(409);
    expect((await m.c.call("POST", staticUrl, { mergeSha, staticDelta: delta })).status).toBe(400);
    expect((await m.c.call("POST", staticUrl, { baseSha: head, mergeSha, staticDelta: delta })).status).toBe(409);
    expect((await m.c.call("POST", staticUrl, { baseSha, mergeSha, staticDelta: delta })).status).toBe(200);
    const result = await m.c.call("POST", `${url}/3/score`, { force: true });
    expect(result.status, result.text).toBe(200);
    expect(result.json).toMatchObject({ state: "skipped", staticDelta: delta, rubricScores: null });
  });

  it("keeps Tier 1 alive and refuses baseline-dependent work for ambiguous merges", async () => {
    const mirror = vi.fn(() => Promise.resolve(null));
    const service = createEvals({
      source: (id) => m.composed.deps.kernel.services.maybe(evalSourceKey(id)) ?? null,
      redactor: m.composed.deps.redactor, mirror,
    });
    for (const [number, commits] of [[8, 2], [9, null]] as const) {
      const ambiguous = { ...pull(number), commits, title: "fix: regression", body: "Regression from #20." };
      const origin = { ...pull(20), merged_at: "2026-11-01T12:00:00Z" };
      // The source reads the pull to confirm it, again for its defects, then the cause, then to confirm again.
      readPull.mockResolvedValueOnce(ambiguous).mockResolvedValueOnce(ambiguous).mockResolvedValueOnce(origin).mockResolvedValueOnce(ambiguous);
      const row = await service.score(space, target(number));
      expect(row).toMatchObject({
        subjectVersion: mergeSha, baseVersion: null, staticDelta: null, errorMessage: expect.stringMatching(/could not verify the baseline/),
      });
      readPull.mockResolvedValueOnce(ambiguous);
      await expect(service.upload(space, target(number), { subjectVersion: mergeSha, baseVersion: baseSha, staticDelta: delta }))
        .rejects.toThrow(/could not verify the baseline/);
    }
    expect(mirror).not.toHaveBeenCalled();
    expect((await service.read(space, target(20))).defectLinks).toMatchObject([{ tier: 1 }, { tier: 1 }]);

    // This fix has no explicit cause, so a verified baseline would allow the Tier 2 fallback.
    const noCause = { ...pull(10), commits: 2, title: "fix: regression" };
    readPull.mockResolvedValueOnce(noCause).mockResolvedValueOnce(noCause).mockResolvedValueOnce(noCause);
    expect(await service.score(space, target(10))).toMatchObject({ baseVersion: null, staticDelta: null });
    expect(mirror).not.toHaveBeenCalled();
  });

  it("accepts the first parent of a normal merge even with an unknown PR commit count", async () => {
    const api = vi.spyOn(github, "mergeParents");
    api.mockResolvedValueOnce([baseSha, head]);
    readPull.mockResolvedValueOnce({ ...pull(11), commits: null });
    const uploaded = await m.c.call("POST", `${url}/11/static`, { baseSha, mergeSha, staticDelta: delta });
    expect(uploaded.status, uploaded.text).toBe(200);
    expect(uploaded.json).toMatchObject({ baseVersion: baseSha, subjectVersion: mergeSha, staticDelta: delta });
  });

  it("does not finalize a stale score and keeps reads scoped to the requesting space", async () => {
    readPull.mockResolvedValueOnce(pull(5)).mockResolvedValueOnce(pull(5))
      .mockResolvedValueOnce({ ...pull(5), merge_commit_sha: "d".repeat(40) });
    const rejected = await m.c.call("POST", `${url}/5/score`, {});
    expect(rejected.status, rejected.text).toBe(409);
    expect((await m.c.get(`${url}/5`)).json).toMatchObject({ result: null });

    const uploaded = await m.c.call("POST", `${url}/5/static`, { baseSha, mergeSha, staticDelta: delta });
    expect(uploaded.status).toBe(200);
    const created = await m.c.call<{ id: string }>("POST", "/api/spaces", { name: "Second quality space" });
    expect(created.status, created.text).toBe(201);
    const foreign = await m.c.call("GET", `${url}/5`, undefined, { "x-space-id": created.json.id });
    expect(foreign.status, foreign.text).toBe(200);
    expect(foreign.json).toMatchObject({ result: null, defectLinks: [] });
  });

  it("skips persistence when automatic work is stopped during static collection", async () => {
    const closing = new AbortController();
    const service = createEvals({
      source: (id) => m.composed.deps.kernel.services.maybe(evalSourceKey(id)) ?? null,
      redactor: m.composed.deps.redactor,
      mirror() {
        closing.abort();
        return Promise.resolve(null);
      },
    });
    expect(await service.score(space, target(12), { automatic: true, signal: closing.signal })).toBeNull();
    expect((await service.read(space, target(12))).result).toBeNull();
  });

  it("serializes same-merge requests under one rubric and never judges automatic work", async () => {
    const checkBudget = vi.fn(() => Promise.resolve(true));
    const dimension = { level: 3 as const, reason: "Fixture behavior held.", evidence: ["A fixture assertion passed."] };
    const score = vi.fn(() => Promise.resolve({
      state: "scored" as const, skipReason: null, costMicrousd: 0, contentTruncated: false,
      rubricScores: { dimensions: { correctness_scope: dimension, simplicity: dimension, tests: dimension } },
    }));
    const patch = vi.spyOn(github, "pullDiff").mockResolvedValue({
      truncated: false,
      items: [{ filename: "x.ts", patch: "@@ -0,0 +1 @@\n+line", status: "added", additions: 1, deletions: 0 }],
    });
    const service = createEvals({
      source: (id) => m.composed.deps.kernel.services.maybe(evalSourceKey(id)) ?? null,
      redactor: m.composed.deps.redactor, judge: { checkBudget, score },
    });
    try {
      const automatic = await service.score(space, target(6), { automatic: true });
      expect(automatic).toMatchObject({ state: "skipped", costMicrousd: 0 });
      expect(checkBudget).not.toHaveBeenCalled();
      expect(patch).not.toHaveBeenCalled();
      const [first, second] = await Promise.all([service.score(space, target(7)), service.score(space, { ...target(7), ref: "Acme/App#7" })]);
      expect(first).toMatchObject({ state: "scored", rubricScores: { dimensions: { tests: dimension } }, rubricVersion: "v1" });
      expect(second?.id).toBe(first?.id);
      expect(score).toHaveBeenCalledTimes(1);
    } finally {
      patch.mockRestore();
    }
  });

  it("checks the fixture budget before reading a diff and scrubs fixture scoring errors", async () => {
    const checkBudget = vi.fn(() => Promise.resolve(false));
    const secret = "synthetic-secret";
    const score = vi.fn(() => Promise.reject(new Error(secret)));
    const readDiff = vi.spyOn(github, "pullDiff").mockResolvedValue({
      truncated: false, items: [{ filename: "x.ts", patch: "@@ -0,0 +1 @@\n+line", status: "added", additions: 1, deletions: 0 }],
    });
    const service = createEvals({
      source: (id) => m.composed.deps.kernel.services.maybe(evalSourceKey(id)) ?? null,
      redactor: m.composed.deps.redactor, judge: { checkBudget, score },
    });
    const original = m.composed.deps.evals;
    m.composed.deps.evals = service;
    try {
      const refused = await m.c.call("POST", `${url}/4/score`, {});
      expect(refused.json).toMatchObject({ state: "skipped", skipReason: "budget", costMicrousd: 0 });
      expect(readDiff).not.toHaveBeenCalled();
      expect(score).not.toHaveBeenCalled();
      checkBudget.mockResolvedValue(true);
      const failed = await m.c.call("POST", `${url}/4/score`, { force: true });
      expect(failed.json).toMatchObject({ state: "failed", errorMessage: "Rubric scoring failed." });
      expect(failed.text).not.toContain(secret);
      expect(score).toHaveBeenCalledTimes(1);
    } finally {
      if (original) m.composed.deps.evals = original;
      readDiff.mockRestore();
    }
  });
});
