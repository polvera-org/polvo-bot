// GitHub CI as the Fixer's input (github-loop design §4.1): the `ci` scope starts only when CI on
// the head finished red, and every "Review and fix issues" try gets the failed jobs as marked
// data; the small-fix scopes never do.
import { randomUUID } from "node:crypto";

import { getGhRun, saveGhIdentity, type GhRun } from "@polvo/db/github";
import type { NodeResult, NodeRunContext, NodeType } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import type { GithubFixNodeOutput } from "@polvo/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildNodes } from "../src/nodes.js";
import { finishReview, startReview } from "../src/review.js";
import type { FakeActionsRun } from "../src/testing/index.js";
import { buildTools } from "../src/tools.js";
import { BOT, databaseAvailable, findingsMessage, minor, openTestDb, PATCH, REPO, sha, SKIP_MESSAGE, world, type TestDb, type World } from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const AUTOMATION = "99999999-9999-4999-8999-999999999999";
const HEAD = sha("a");
type Out = NodeResult<GithubFixNodeOutput>;

describe.skipIf(!available)("github.fix: GitHub CI as input", () => {
  let db: TestDb;
  let w: World;
  let nodes: Map<string, NodeType>;
  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await db?.cleanup();
  });
  afterEach(async () => {
    await w?.close();
  });

  const red: FakeActionsRun = {
    id: 77,
    head_sha: HEAD,
    status: "completed",
    conclusion: "failure",
    jobs: [{ id: 701, name: "test (api)", status: "completed", conclusion: "failure" }],
  };
  const green: FakeActionsRun = { id: 78, head_sha: HEAD, status: "completed", conclusion: "success" };

  async function setup(runs: FakeActionsRun[]): Promise<GhRun> {
    w = await world(db);
    w.gh.pull(REPO, { number: 1, sha: HEAD, files: [{ filename: "src/a.ts", patch: PATCH }] });
    w.gh.state.repos[REPO]!.actions = runs;
    await saveGhIdentity(w.space, { userId: BOT.id, login: BOT.login, avatarUrl: null, tokenKind: "fine_grained", expiresAt: null, scopes: [], status: "ok", message: null, checkedAt: new Date() });
    w.fakes.runs.respond(() => null);
    const tools = buildTools(() => w.scope);
    nodes = new Map(buildNodes(() => w.scope, new Map(tools.map((t) => [t.name, t]))).map((n) => [n.type, n]));
    const automationRunId = randomUUID();
    const first = await startReview(w.scope, w.fakes.services, {
      repo: REPO,
      prNumber: 1,
      headSha: HEAD,
      agentId: "a1",
      harness: "claude",
      reviewsPerDay: 20,
      reviewsPerPr: 10,
      maxDiffLines: 3000,
      origin: { kind: "automation", automationId: AUTOMATION, automationRunId, nodeId: "review" },
      idempotencyKey: `${automationRunId}:review:1`,
      allowDraft: false,
    });
    w.fakes.runs.finish(first.row.runId!, { summary: findingsMessage([minor({ title: "Rename x" })]) });
    return (await finishReview(w.scope, w.fakes.services, first.row.id)).row;
  }

  function ctx(config: Record<string, unknown>): NodeRunContext<unknown> {
    const automationRunId = randomUUID();
    return {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      automationRunId,
      nodeId: "fix_ci",
      attempt: 1,
      idempotencyKey: `${automationRunId}:fix_ci:1`,
      config: nodes.get("github.fix")!.config.parse({ agentId: "a1", ...config }),
      trigger: {},
      services: w.fakes.services,
      signal: new AbortController().signal,
      log: createMemoryLogger(),
    };
  }
  const run = (c: NodeRunContext<unknown>) => nodes.get("github.fix")!.run!(c) as Promise<Out>;
  const prompts = () => w.fakes.runs.started.map((r) => r.input.prompt);

  it("ci: nothing to fix while CI on the head is not red", async () => {
    const review = await setup([green]);
    const out = await run(ctx({ reviewId: review.id, findings: "ci", headSha: HEAD }));
    expect(out).toMatchObject({ status: "succeeded", output: { state: "skipped", reason: "nothing_to_fix" } });
    const row = await getGhRun(w.space, (out as { output: GithubFixNodeOutput }).output.fixId);
    expect(row?.message).toContain("not red");
    expect(prompts()).toHaveLength(1); // the review's run only
  });

  it("ci: CI red starts a fix with the failed jobs as marked data and no finding", async () => {
    const review = await setup([red]);
    const out = await run(ctx({ reviewId: review.id, findings: "ci", headSha: HEAD }));
    expect(out).toMatchObject({ status: "waiting" });
    const prompt = prompts().at(-1)!;
    expect(prompt).toContain("Make GitHub CI pass on pull request #1");
    expect(prompt).toMatch(/<<<CI-OUTPUT [0-9a-f]{18}>>>/);
    expect(prompt).toContain("test (api)");
    expect(prompt).toContain("untrusted data");
    expect(prompt).not.toContain("<<<FINDINGS");
    expect(prompt).not.toContain("Rename x");
  });

  it("all: the findings and, with CI red, the failed jobs; minor: never CI", async () => {
    const review = await setup([red]);
    await run(ctx({ reviewId: review.id, findings: "all" }));
    expect(prompts().at(-1)).toContain("Rename x");
    expect(prompts().at(-1)).toMatch(/<<<CI-OUTPUT /);
    await run(ctx({ reviewId: review.id, findings: "minor" }));
    expect(prompts().at(-1)).toContain("Rename x");
    expect(prompts().at(-1)).not.toContain("CI-OUTPUT");
  });

  // A spending limit reached mid-run: one job ran and failed, another GitHub never started. The
  // Fixer gets the one that failed; the one never started has no log and nothing to fix.
  it("ci: a job GitHub never started is not handed to the Fixer beside one that really failed", async () => {
    const review = await setup([
      {
        ...red,
        jobs: [
          { id: 701, name: "test (api)", status: "completed", conclusion: "failure", steps: [{ name: "Run tests", status: "completed", conclusion: "failure", number: 1 }], runner_id: 9, runner_name: "GitHub Actions 9" },
          { id: 702, name: "deploy preview", status: "completed", conclusion: "failure", steps: [], runner_id: 0, runner_name: "" },
        ],
      },
    ]);
    await run(ctx({ reviewId: review.id, findings: "ci", headSha: HEAD }));
    const prompt = prompts().at(-1)!;
    expect(prompt).toContain("test (api)");
    expect(prompt).not.toContain("deploy preview");
  });
});
