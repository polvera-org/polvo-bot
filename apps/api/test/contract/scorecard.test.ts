import {
  createAgent,
  createSession,
  createWorkspace,
  getSpace,
  listAudit,
  listMembers,
  updateSession,
  upsertEvalResult,
  upsertSessionWork,
} from "@polvo/db";
import { insertGhRun } from "@polvo/db/github";
import { ScorecardEvidenceSource, type RunRequest, type ScorecardEvidenceService, type SpaceRef } from "@polvo/kernel";
import { agentScorecardSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { spaceRefOf } from "../../src/spaces.js";
import { dbReachable } from "../e2e/support/stack.js";
import { startManage } from "./support/manage.js";
import type { Manage } from "./support/manage.js";

const repo = "acme/app";
const sha = "b".repeat(40);
const secret = `ghp_${"z".repeat(36)}`;
const time = (days: number) => new Date(Date.now() - days * 86_400_000);
const pathOf = (id: string) => `/api/agents/${id}/scorecard`;

async function rpc(mcp: NonNullable<RunRequest["mcp"]>, method: string, params?: unknown) {
  const response = await fetch(mcp.url, {
    method: "POST",
    headers: { authorization: `Bearer ${mcp.token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  expect(response.status).toBe(200);
  return (
    (await response.json()) as {
      result: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean };
    }
  ).result;
}

describe.skipIf(!(await dbReachable()))("scorecard consumer contract", () => {
  let m: Manage;
  let space: SpaceRef;
  let builder: string;
  let other: string;
  beforeAll(async () => {
    m = await startManage({ mode: "fake", logDestination: { write() {} } });
    space = spaceRefOf((await getSpace(m.spaceId))!);
    builder = (
      await createAgent(space, {
        name: "Scorecard builder",
        slug: "scorecard-builder",
        harness: "claude",
      })
    ).id;
    other = (
      await createAgent(space, {
        name: "Scorecard reader",
        slug: "scorecard-reader",
        harness: "claude",
      })
    ).id;
    const evidence = m.composed.deps.kernel.services.maybe(ScorecardEvidenceSource)!;
    const createdAt = time(3).toISOString();
    const mergedAt = time(1).toISOString();
    evidence.read = vi.fn<ScorecardEvidenceService["read"]>((_space, keys) =>
      Promise.resolve({
        reads: keys.length,
        results: keys.map((key) => ({
          ...key,
          status: "merged",
          subject: { source: "github", ref: `${key.repo}#${key.number}` },
          mergeSha: sha,
          headSha: sha,
          createdAt,
          mergedAt,
          firstCommit: { status: "unknown" },
          size: { status: "unknown" },
        })),
      }),
    );
    const workspace = await createWorkspace(space, {
      name: "App",
      sourceKind: "clone",
      cloneUrl: "https://github.com/acme/app.git",
      remoteUrl: "https://github.com/acme/app.git",
    });
    for (let n = 1; n <= 22; n++) {
      const session = await createSession(space, { agentId: builder, workspaceId: workspace.id });
      await updateSession(space, session.id, { branch: `agent/build-${n}` });
      await upsertSessionWork(space, session.id, workspace.id, {
        prNumber: n,
        prUrl: `https://github.com/${repo}/pull/${n}`,
        remoteBranch: `polvo/build-${n}`,
        seenAt: time(2),
      });
    }
    // Older evidence is outside the discovery page. Only the exact canonical key competes.
    for (let n = 0; n < 501; n++) {
      const session = await createSession(space, { agentId: other, workspaceId: workspace.id });
      await upsertSessionWork(space, session.id, workspace.id, {
        prNumber: n === 0 ? 22 : 21,
        prUrl:
          n === 0 ? "https://github.com/ACME/App/pull/22" : "https://github.com/acme/other/pull/21",
        remoteBranch: "polvo/other",
        seenAt: time(4),
      });
    }
    await insertGhRun(space, {
      kind: "review",
      state: "posted",
      source: "automation",
      harness: "claude",
      fullName: "Acme/App",
      prNumber: 21,
      prTitle: "Synthetic",
      prUrl: "https://github.com/Acme/App/pull/21",
      headSha: sha,
      fromFork: false,
      finishedAt: time(2),
      reviewUrl: "https://github.com/Acme/App/pull/21#pullrequestreview-123",
    });
    await upsertEvalResult(space, {
      source: "github",
      subjectRef: `${repo}#21`,
      subjectVersion: sha,
      baseVersion: sha,
      subjectAt: time(1),
      subjectMeta: { headSha: sha },
      rubricId: "pr-quality",
      rubricVersion: "v1",
      rubricSha256: "a".repeat(64),
      state: "scored",
      skipReason: null,
      errorMessage: null,
      judgeModel: "fixture",
      judgeProvider: "fixture",
      contentTruncated: false,
      staticDelta: null,
      rubricScores: {
        dimensions: {
          correctness_scope: { level: 3, reason: `Stored ${secret}`, evidence: ["Synthetic"] },
          simplicity: null,
          tests: null,
        },
      },
      costMicrousd: 0,
      scoredAt: time(0),
    });
  });
  afterAll(async () => {
    await m?.stop();
  });

  it("enforces profile authorization, redacts stored text, and validates cursors", async () => {
    expect((await fetch(m.api + pathOf(builder))).status).toBe(401);
    const page = await m.c.get(pathOf(builder));
    expect(page.status, page.text).toBe(200);
    const first = agentScorecardSchema.parse(page.json);
    expect(first.rows).toHaveLength(20);
    expect(first.totals.all.pulls).toBe(21);
    expect(first.partial).toBe(true);
    expect(first.rows[0]).toMatchObject({ number: 21, reviews: { postedRounds: 1 } });
    expect(page.text).not.toContain(secret);
    expect(
      first.rows.find((row) => row.number === 21)?.quality?.rubricScores.correctness_scope?.reason,
    ).toContain("[redacted]");
    const cursor = encodeURIComponent(first.nextCursor!);
    expect(
      agentScorecardSchema.parse((await m.c.get(`${pathOf(builder)}?cursor=${cursor}`)).json).rows,
    ).toHaveLength(1);
    for (const query of ["days=91", "days=1e1", "cursor=bad", "other=1"])
      expect((await m.c.get(`${pathOf(builder)}?${query}`)).status).toBe(400);
    expect((await m.c.get(`${pathOf(other)}?cursor=${cursor}`)).status).toBe(400);
    expect(agentScorecardSchema.parse((await m.c.get(pathOf(other))).json).rows).toEqual([]);
    const foreignSpace = await m.c.call<{ id: string }>("POST", "/api/spaces", {
      name: "Foreign scorecards",
    });
    const foreign = await createAgent(spaceRefOf((await getSpace(foreignSpace.json.id))!), {
      name: "Foreign",
      slug: "foreign",
    });
    expect((await m.c.get(pathOf(foreign.id))).status).toBe(404);
  });

  it("checks live diagnostics opt-in, rejects extra keys, and reads only the acting agent", async () => {
    const owner = (await listMembers(space.id)).find((row) => row.role === "owner")!;
    const thread = await m.composed.engine.threads.open(space, other);
    m.fake!.script([{ hang: true }]);
    const started = await m.composed.engine.threads.send(space, thread.threadId, {
      origin: { kind: "owner", userId: owner.userId },
      text: "Read my scorecard.",
    });
    if (started.kind !== "started") throw new Error("Fixture run did not start.");
    try {
      const mcp = await vi.waitFor(() => {
        const config = m.fake!.runs.find((r) => r.runId === started.runId)?.mcp;
        expect(config).toBeTruthy();
        return config!;
      });
      const name = "read_my_scorecard";
      const listed = async () => (await rpc(mcp, "tools/list")).tools?.map((tool) => tool.name);
      const call = (args: unknown) => rpc(mcp, "tools/call", { name, arguments: args });
      const grant = (on: boolean) =>
        m.c.call("PATCH", `/api/agents/${other}`, { canReadDiagnostics: on });
      expect(await listed()).not.toContain(name);
      expect((await call({})).isError).toBe(true);
      expect((await grant(true)).status).toBe(200);
      expect(await listed()).toContain(name);
      expect((await call({ agentId: builder })).isError).toBe(true);
      expect((await call({ cursor: "bad" })).isError).toBe(true);
      const read = await call({ days: 30 });
      expect(read.isError).not.toBe(true);
      expect(agentScorecardSchema.parse(JSON.parse(read.content![0]!.text)).rows).toEqual([]);
      expect(
        (await listAudit(space, { action: "diagnostics.read", target: other }))[0]?.detail,
      ).toMatchObject({ tool: name });
      expect((await grant(false)).status).toBe(200);
      expect(await listed()).not.toContain(name);
      expect((await call({})).isError).toBe(true);
    } finally {
      await m.composed.engine.runs.stop(space, started.runId, { userId: owner.userId });
    }
  });
});
