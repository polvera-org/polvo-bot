import type { ScorecardObservation } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { describe, expect, it, vi } from "vitest";

import { createScorecard } from "../src/scorecard/index.js";
import type { LocalMetrics } from "../src/scorecard/metrics.js";
import type { EvidenceProvider } from "../src/scorecard/evidence.js";

const day = 86_400_000;
const now = Date.parse("2026-12-01T00:00:00Z");
const stamp = (days: number) => new Date(now - days * day);
const space: SpaceRef = { id: "one", schemaName: "one", slug: "one", timezone: "UTC" };
const other: SpaceRef = { id: "two", schemaName: "two", slug: "two", timezone: "UTC" };
const sha = "a".repeat(40);

function observation(n: number, patch: Partial<ScorecardObservation> = {}): ScorecardObservation {
  return {
    sessionId: `session-${n}`,
    threadId: `thread-${n}`,
    agentId: "builder",
    workspaceId: "folder",
    remoteUrl: "https://github.com/acme/fork.git",
    branch: "agent/build",
    baseSha: sha,
    remoteBranch: "polvo/build",
    prNumber: n,
    prUrl: `https://github.com/Acme/App/pull/${n}`,
    seenAt: stamp(150),
    childId: `child-${n}`,
    childPrNumber: null,
    childCreatedAt: stamp(100),
    ...patch,
  };
}

function fixtures(
  rows: ScorecardObservation[],
  merges: Record<number, Date> = {},
  overrides: Parameters<typeof createScorecard>[0] = {},
) {
  const evidence = vi.fn<EvidenceProvider>((_space, keys) =>
    Promise.resolve({
      reads: keys.length,
      results: keys.map((key) => ({
        ...key,
        status: "merged",
        subject: { source: "github", ref: `${key.repo}#${key.number}` },
        mergeSha: sha,
        headSha: sha,
        createdAt: stamp(40).toISOString(),
        mergedAt: (merges[key.number] ?? stamp(1)).toISOString(),
        firstCommit: { status: "unknown" },
        size: { status: "unknown" },
      })),
    }),
  );
  const observations = vi.fn(() => Promise.resolve({ rows, truncated: false }));
  const service = createScorecard({
    observations,
    evidence,
    now: () => now,
    metrics: () => null,
    ...overrides,
  });
  return { service, evidence, observations };
}

describe("scorecard attribution and window", () => {
  it("resolves competing claims before filtering and retains only proven original builders", async () => {
    const { service, evidence } = fixtures([
      observation(1),
      observation(1, { sessionId: "earlier-segment" }),
      observation(1, { agentId: "fixer", childPrNumber: 1, threadId: "fix-thread" }),
      observation(2),
      observation(2, { agentId: "other", threadId: "other-thread" }),
      observation(3),
      observation(3, { agentId: null, threadId: null }),
      observation(4, { childPrNumber: 9 }),
      observation(5, { prUrl: "https://github.com/acme/app/pull/51" }),
      observation(6, { remoteBranch: null }),
      observation(7, { prUrl: "https://github.com/acme/skip/../app/pull/7" }),
      observation(8, { prUrl: "https://github.com/acme/app/pull/8?x=1" }),
    ]);
    const result = await service.read(space, "builder");
    expect(result.rows.map((r) => r.number)).toEqual([1]);
    expect(result.partial).toBe(true);
    expect(await service.read(space, "fixer")).toMatchObject({ rows: [] });
    expect(evidence).toHaveBeenCalledTimes(1);
    expect(evidence.mock.calls[0]?.[1]).toEqual([
      { repo: "acme/app", number: 1, headRepo: "acme/fork", headRef: "polvo/build" },
    ]);
  });

  it("returns partial for empty truncated discovery and distinguishes a known empty result", async () => {
    const { service, observations, evidence } = fixtures([]);
    observations.mockResolvedValueOnce({ rows: [], truncated: true });
    expect(await service.read(space, "builder")).toMatchObject({ rows: [], partial: true });
    expect(await service.read(other, "builder")).toMatchObject({ rows: [], partial: false });
    expect(evidence).not.toHaveBeenCalled();
  });

  it("uses an exclusive upper bound, includes the lower bound, and pages tied merges without changing totals", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => observation(i + 1));
    const { service } = fixtures(rows, { 1: stamp(0), 2: stamp(30), 3: stamp(31) });
    const first = await service.read(space, "builder");
    expect(first.window).toEqual({ from: stamp(30).toISOString(), to: stamp(0).toISOString() });
    expect(first.rows.map((r) => r.number)).toEqual(Array.from({ length: 20 }, (_, i) => 25 - i));
    expect(first.totals.all.pulls).toBe(23);
    expect(first.totals.bySize.unknown.pulls).toBe(23);
    expect(first.nextCursor).toBeTruthy();
    const second = await service.read(space, "builder", { cursor: first.nextCursor! });
    expect(second.rows.map((r) => r.number)).toEqual([5, 4, 2]);
    expect(second.totals).toEqual(first.totals);
    expect(second.nextCursor).toBeNull();
    expect((await service.read(space, "builder", { days: 90 })).totals.all.pulls).toBe(24);
    await expect(service.read(space, "builder", { days: 91 })).rejects.toThrow();
    await expect(service.read(other, "builder", { cursor: first.nextCursor! })).rejects.toThrow();
  });

  it("shares in-flight evidence within the space and applies one deadline and read budget", async () => {
    const { service, evidence } = fixtures([observation(1)]);
    const [builder, fixer] = await Promise.all([
      service.read(space, "builder"),
      service.read(space, "fixer"),
    ]);
    expect(builder.rows).toHaveLength(1);
    expect(fixer.rows).toHaveLength(0);
    expect(evidence).toHaveBeenCalledTimes(1);
    expect(evidence.mock.calls[0]?.[2]).toMatchObject({
      maxReads: 100,
      deadlineAt: expect.any(Number),
      signal: expect.any(AbortSignal),
    });
    evidence.mockResolvedValueOnce({
      reads: 100,
      results: [{ status: "incomplete", reason: "budget" }],
    });
    expect(await service.read(other, "builder")).toMatchObject({ rows: [], partial: true });
    expect(evidence).toHaveBeenCalledTimes(2);
  });
});

describe("scorecard measured facts", () => {
  it("clips older distinct runs and separates measured zero from missing evidence", async () => {
    const { service } = fixtures(
      [observation(1), observation(2), observation(3)],
      {},
      {
        metrics: (_space, item): LocalMetrics => ({
          runs:
            item.merge.number === 2
              ? []
              : item.merge.number === 3
                ? [{ id: "instant", startedAt: stamp(2), finishedAt: stamp(2) }]
                : [
                    { id: "older-than-period", startedAt: stamp(120), finishedAt: stamp(70) },
                    { id: "across-merge", startedAt: stamp(15), finishedAt: stamp(0) },
                    { id: "across-merge", startedAt: stamp(15), finishedAt: stamp(0) },
                  ],
          ledger: [],
          quality: null,
          defects: [],
        }),
      },
    );
    const result = await service.read(space, "builder");
    expect(result.rows.map((row) => [row.number, row.speed.runMs])).toEqual([
      [3, 0],
      [2, null],
      [1, 44 * day],
    ]);
    expect(result.totals.bySize.unknown.measures.runMs).toEqual({ sum: 44 * day, samples: 2 });
    expect(result.rows[2]?.speed).toMatchObject({
      startedAt: stamp(100).toISOString(),
      startToOpenMs: 60 * day,
      openToMergeMs: 39 * day,
    });
  });

  it("uses a verified first commit fallback and keeps recorded defects separate from stale quality", async () => {
    const quality: NonNullable<LocalMetrics["quality"]> = {
      id: "quality",
      source: "github",
      subjectRef: "acme/app#1",
      subjectVersion: "b".repeat(40),
      baseVersion: sha,
      subjectAt: stamp(1),
      subjectMeta: { headSha: sha },
      rubricId: "pr-quality",
      rubricVersion: "1",
      rubricSha256: "1".repeat(64),
      state: "scored",
      skipReason: null,
      errorMessage: null,
      judgeModel: "",
      judgeProvider: "",
      contentTruncated: false,
      staticDelta: null,
      rubricScores: {
        dimensions: {
          correctness_scope: { level: 3, evidence: ["Fixture"], reason: "Stored review" },
          simplicity: null,
          tests: null,
        },
      },
      costMicrousd: 0,
      scoredAt: stamp(0),
      updatedAt: stamp(0),
      createdAt: stamp(0),
    };
    const defect: LocalMetrics["defects"][number] = {
      id: "defect",
      source: "github",
      subjectRef: "acme/app#1",
      defectKind: "issue",
      defectRef: "acme/app#2",
      defectUrl: "https://github.com/acme/app/issues/2",
      tier: 1,
      confidence: "high",
      evidence: "Recorded synthetic regression",
      detectedAt: stamp(0),
    };
    const { service, evidence } = fixtures(
      [observation(1, { childId: null, childCreatedAt: null })],
      {},
      {
        metrics: () => ({ runs: [], ledger: [], quality, defects: [defect] }),
      },
    );
    evidence.mockImplementationOnce((_space, [key]) =>
      Promise.resolve({
        reads: 2,
        results: [
          {
            ...key!,
            status: "merged",
            subject: { source: "github", ref: `${key!.repo}#${key!.number}` },
            headSha: sha,
            mergeSha: sha,
            createdAt: stamp(40).toISOString(),
            mergedAt: stamp(1).toISOString(),
            size: { status: "unknown" },
            firstCommit: { status: "verified", value: { sha, at: stamp(41).toISOString() } },
          },
        ],
      }),
    );
    expect((await service.read(space, "builder")).rows[0]).toMatchObject({
      size: "unknown",
      quality: null,
      speed: { startedAt: stamp(41).toISOString(), startToOpenMs: day },
      escapedDefects: [{ id: "defect" }],
    });
    quality.subjectVersion = sha;
    expect((await service.read(space, "builder")).rows[0]?.quality).toMatchObject({
      rubricVersion: "1",
      rubricScores: { dimensions: { correctness_scope: { level: 3, reason: "Stored review" } } },
    });
  });

  it("counts stable posted rounds and deduplicates delivered findings without counting a draft", async () => {
    const common = {
      source: "automation",
      finishedAt: stamp(2),
      state: "posted",
      reviewUrl: null,
      reviewRunId: null,
      findings: null,
      delivered: null,
      fixPrUrl: null,
    };
    const posted = {
      ...common,
      kind: "review",
      reviewUrl: "https://github.com/acme/app/pull/1#pullrequestreview-123",
    };
    const fix = {
      ...common,
      kind: "fix",
      state: "fixed",
      delivered: "landed",
      reviewRunId: "review-a",
      findings: {
        version: 1,
        summary: "",
        findings: [
          {
            severity: "minor",
            category: "bug",
            path: "app.ts",
            line: 3,
            title: "Repair",
            body: "Repair it",
            fix: "Use A",
          },
        ],
      },
    };
    const { service } = fixtures(
      [observation(1)],
      {},
      {
        metrics: () => ({
          runs: null,
          quality: null,
          defects: [],
          ledger: [
            posted,
            posted,
            fix,
            { ...fix, reviewRunId: "review-b" },
            { ...fix, delivered: "draft", findings: null },
          ],
        }),
      },
    );
    const result = await service.read(space, "builder");
    expect(result.rows[0]?.reviews).toEqual({
      postedRounds: 1,
      deliveredFindings: 1,
      ownerRequests: null,
      veroRequests: null,
    });
  });

  it("keeps verified merges returned at the adapter deadline", async () => {
    vi.useFakeTimers();
    try {
      const { service, evidence } = fixtures([observation(1)]);
      const respond = evidence.getMockImplementation()!;
      evidence.mockImplementationOnce(async (space, keys, options) => {
        await new Promise((resolve) => setTimeout(resolve, options.deadlineAt - Date.now()));
        const response = await respond(space, keys, options);
        const merge = response.results[0]!;
        if (merge.status !== "merged") throw new Error("Expected a fixture merge.");
        return {
          ...response,
          results: [{ ...merge, size: { status: "incomplete", reason: "deadline" } }],
        };
      });
      const pending = service.read(space, "builder");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toMatchObject({ rows: [{ number: 1 }], partial: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a timed-out evidence refresh and returns partial coverage", async () => {
    vi.useFakeTimers();
    try {
      const { service, evidence } = fixtures([observation(1)]);
      evidence.mockImplementationOnce(
        () =>
          new Promise(() => {
            /* Held until the core deadline. */
          }),
      );
      const pending = service.read(space, "builder");
      await vi.advanceTimersByTimeAsync(5_250);
      const result = await pending;
      expect(result).toMatchObject({ rows: [], partial: true });
      expect(evidence.mock.calls[0]?.[2].signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("scorecard evidence freshness", () => {
  it("omits a remote source mismatch and refreshes expired watcher observations", async () => {
    let clock = now;
    const { service, evidence, observations } = fixtures(
      [observation(1)],
      {},
      { now: () => clock },
    );
    evidence.mockImplementationOnce((_space, [key]) =>
      Promise.resolve({
        reads: 1,
        results: [
          {
            ...key!,
            headRepo: "acme/unrelated",
            status: "merged",
            subject: { source: "github", ref: `${key!.repo}#${key!.number}` },
            headSha: sha,
            mergeSha: sha,
            createdAt: stamp(40).toISOString(),
            mergedAt: stamp(1).toISOString(),
            firstCommit: { status: "unknown" },
            size: { status: "unknown" },
          },
        ],
      }),
    );
    expect(await service.read(space, "builder")).toMatchObject({ rows: [], partial: true });
    expect(await service.read(space, "builder")).toMatchObject({ rows: [], partial: true });
    expect(evidence).toHaveBeenCalledTimes(1);
    clock += 30_001;
    observations.mockResolvedValueOnce({ rows: [], truncated: false });
    expect(await service.read(space, "builder")).toMatchObject({ rows: [], partial: false });
    expect(observations).toHaveBeenCalledTimes(2);
  });
});
