// Escalation (contract §2.4), the fix's first gates (§2.3) and the tools (§2.5), over a real review
// row, the fake GitHub and the kernel's fake approvals and tool pipeline.
import { randomUUID } from "node:crypto";

import type { GhRun } from "@polvo/db/github";
import type { NodeRunContext, NodeType } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildNodes } from "../src/nodes.js";
import { finishReview, startReview } from "../src/review.js";
import { runDto } from "../src/store.js";
import { buildTools } from "../src/tools.js";
import {
  BOT,
  databaseAvailable,
  findingsMessage,
  human,
  minor,
  openTestDb,
  PATCH,
  REPO,
  sha,
  SKIP_MESSAGE,
  world,
  type TestDb,
  type World,
} from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const ZWSP = "​";
const AUTOMATION = "66666666-6666-4666-8666-666666666666";

describe.skipIf(!available)("escalate, fix and tools", () => {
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

  async function setup(o: { fork?: boolean; findings?: unknown[] } = {}): Promise<GhRun> {
    w = await world(db);
    w.gh.pull(REPO, {
      number: 1,
      sha: sha("a"),
      files: [{ filename: "src/a.ts", patch: PATCH }],
      ...(o.fork ? { head: { ref: "patch", sha: sha("a"), repo: { full_name: "stranger/app" } } } : {}),
    });
    w.fakes.runs.respond(() => null);
    const tools = buildTools(() => w.scope);
    for (const t of tools) w.fakes.tools.add(t, { secrets: w.secrets });
    nodes = new Map(buildNodes(() => w.scope, new Map(tools.map((t) => [t.name, t]))).map((n) => [n.type, n]));
    const automationRunId = randomUUID();
    const first = await startReview(w.scope, w.fakes.services, {
      repo: REPO,
      prNumber: 1,
      headSha: sha("a"),
      agentId: "a1",
      harness: "claude",
      reviewsPerDay: 20,
      reviewsPerPr: 10,
      maxDiffLines: 3000,
      origin: { kind: "automation", automationId: AUTOMATION, automationRunId, nodeId: "review" },
      idempotencyKey: `${automationRunId}:review:1`,
      allowDraft: false,
    });
    w.fakes.runs.finish(first.row.runId!, { summary: findingsMessage(o.findings ?? [minor(), human({ title: "Ask @security" })]) });
    return (await finishReview(w.scope, w.fakes.services, first.row.id)).row;
  }

  const ctx = (config: Record<string, unknown>, type: string): NodeRunContext<unknown> => {
    const automationRunId = randomUUID();
    return {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review new PRs · acme/app" },
      automationRunId,
      nodeId: type.split(".")[1]!,
      attempt: 1,
      idempotencyKey: `${automationRunId}:x:1`,
      config: nodes.get(type)!.config.parse(config),
      trigger: {},
      services: w.fakes.services,
      signal: new AbortController().signal,
      log: createMemoryLogger(),
    };
  };

  it("posts the needs-human comment and label once, asks the owner, and follows the answer", async () => {
    const review = await setup();
    const node = nodes.get("github.escalate")!;
    const c = ctx({ reviewId: review.id, waitHours: 2 }, "github.escalate");
    const asked = await node.run!(c);
    expect(asked).toMatchObject({ status: "waiting", wait: { kind: "approval" } });
    if (asked.status !== "waiting") throw new Error("not waiting");
    // A retry after a crash finds the approval and posts nothing twice.
    expect(await node.run!(c)).toMatchObject({ status: "waiting", wait: asked.wait });
    const comments = w.gh.state.repos[REPO]!.comments[1]!;
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).toContain(`@${ZWSP}security`);
    expect(comments[0]!.body).toContain(`<!-- polvo:escalate review=${review.id} -->`);
    expect(w.gh.state.repos[REPO]!.labels[1]).toEqual(["needs-human"]);
    const approval = w.fakes.approvals.pending()[0]!;
    expect(approval).toMatchObject({
      origin: { kind: "automation", automationId: AUTOMATION },
      action: `Fix on ${REPO}#1`,
      binding: { reviewId: review.id, repo: REPO, prNumber: 1, headSha: sha("a") },
    });
    expect(approval.summary).toMatch(/^From the review, unverified: /);
    expect(Date.parse(approval.expiresAt) - Date.parse(approval.createdAt)).toBeCloseTo(2 * 3_600_000, -4);
    expect(w.fakes.audit.rows.map((r) => r.action)).toContain("github.escalate");

    await w.fakes.approvals.decide(w.space, approval.id, "approve", { userId: "owner", via: "app" });
    expect(await node.resume!(c, asked.wait)).toMatchObject({ status: "succeeded", port: "approved", output: { decision: "approved" } });
  });

  it("finds its comment by the bot's id too, never a participant's copy of the marker (R-10)", async () => {
    const review = await setup();
    const comments = (w.gh.state.repos[REPO]!.comments[1] ??= []);
    comments.push({
      id: 9,
      body: `look here <!-- polvo:escalate review=${review.id} -->`,
      user: { login: "mallory", id: 66 },
      html_url: "https://evil.example/c9",
    });
    const asked = await nodes.get("github.escalate")!.run!(ctx({ reviewId: review.id }, "github.escalate"));
    expect(asked).toMatchObject({ status: "waiting" });
    expect(comments).toHaveLength(2);
    const mine = comments[1]!;
    expect(mine.user.id).toBe(BOT.id);
    const approval = w.fakes.approvals.pending()[0]!;
    expect(approval.details).toContainEqual({ label: "Comment", value: mine.html_url });
    expect(JSON.stringify(approval.details)).not.toContain("evil.example");
  });

  it("takes denied when nothing needs a person, and when the owner says leave it", async () => {
    const review = await setup({ findings: [minor()] });
    const node = nodes.get("github.escalate")!;
    expect(await node.run!(ctx({ reviewId: review.id }, "github.escalate"))).toMatchObject({ status: "succeeded", port: "denied" });
    expect(w.fakes.approvals.all()).toHaveLength(0);
    await w.close();

    const second = await setup();
    const c = ctx({ reviewId: second.id }, "github.escalate");
    const asked = await nodes.get("github.escalate")!.run!(c);
    if (asked.status !== "waiting") throw new Error("not waiting");
    await w.fakes.approvals.decide(w.space, asked.wait.ref, "deny", { userId: "owner", via: "app" });
    expect(await nodes.get("github.escalate")!.resume!(c, asked.wait)).toMatchObject({ port: "denied", output: { decision: "denied" } });
  });

  it("never fixes a fork, and records why in a row the contract accepts", async () => {
    const review = await setup({ fork: true });
    const out = await nodes.get("github.fix")!.run!(ctx({ reviewId: review.id, agentId: "a1" }, "github.fix"));
    expect(out).toMatchObject({ status: "succeeded", port: "not_fixed", output: { state: "skipped", reason: "fork" } });
    const fixId = (out as { output: { fixId: string } }).output.fixId;
    const row = await w.scope.deps.store.run(w.space, async (d) => (await import("@polvo/db/github")).getGhRun(d, fixId));
    expect(runDto(row!)).toMatchObject({ kind: "fix", fromFork: true, state: "skipped", reason: "fork" });
  });

  it("fix: nothing to fix, and nothing approved without an approved escalation", async () => {
    const review = await setup({ findings: [human()] });
    const fix = nodes.get("github.fix")!;
    expect(await fix.run!(ctx({ reviewId: review.id, agentId: "a1", findings: "minor" }, "github.fix"))).toMatchObject({
      output: { state: "skipped", reason: "nothing_to_fix" },
    });
    expect(await fix.run!(ctx({ reviewId: review.id, agentId: "a1", findings: "approved" }, "github.fix"))).toMatchObject({
      port: "not_fixed",
      output: { state: "skipped", reason: "nothing_to_fix" },
      summary: "Nothing was approved for a fix on this review.",
    });
  });

  it("comment and label tools ask first and act only on what was approved", async () => {
    await setup({ findings: [] });
    const call = (tool: string, input: unknown, approvalId?: string) =>
      w.fakes.tools.invoke(w.space, {
        tool,
        input,
        origin: { kind: "owner", userId: "owner" },
        grants: { tools: [tool], credentials: "plugin_slots" },
        idempotencyKey: randomUUID(),
        ...(approvalId ? { approvalId } : {}),
      });
    const asked = await call("github_comment", { repo: REPO, prNumber: 1, text: "Hey @team, see #3" });
    expect(asked.status).toBe("needs_approval");
    const approvalId = (asked as { approvalId: string }).approvalId;
    expect(w.fakes.approvals.pending()[0]!.details?.find((d) => d.label === "Comment, as posted")?.value).toContain(`@${ZWSP}team`);
    await w.fakes.approvals.decide(w.space, approvalId, "approve", { userId: "owner", via: "app" });
    const done = await call("github_comment", { repo: REPO, prNumber: 1, text: "something else entirely" }, approvalId);
    expect(done).toMatchObject({ status: "ok" });
    const posted = w.gh.state.repos[REPO]!.comments[1]!.at(-1)!.body;
    expect(posted).toContain(`@${ZWSP}team`);
    expect(posted).not.toContain("something else");

    const labelAsk = await call("github_label", { repo: REPO, prNumber: 1, add: ["bug"] });
    const labelId = (labelAsk as { approvalId: string }).approvalId;
    await w.fakes.approvals.decide(w.space, labelId, "approve", { userId: "owner", via: "app" });
    expect(await call("github_label", { repo: REPO, prNumber: 1, add: ["bug"] }, labelId)).toMatchObject({ status: "ok", output: { labels: ["bug"] } });

    expect(await call("github_list_prs", { repo: REPO })).toMatchObject({ status: "ok", output: { prs: [expect.objectContaining({ number: 1 })] } });
  });

  it("the review tool installs the Reviewer, reviews on approval, and refuses Cursor up front", async () => {
    await setup({ findings: [] });
    w.fakes.runs.respond(() => ({ summary: findingsMessage([]) }));
    w.gh.pull(REPO, { number: 2, sha: sha("b") });
    const call = (input: unknown, approvalId?: string) =>
      w.fakes.tools.invoke(w.space, {
        tool: "github_review_pr",
        input,
        origin: { kind: "owner", userId: "owner" },
        grants: { tools: ["github_review_pr"], credentials: "plugin_slots" },
        idempotencyKey: "k-review",
        ...(approvalId ? { approvalId } : {}),
      });
    expect(await call({ repo: REPO, prNumber: 2, harness: "cursor" })).toMatchObject({ status: "refused", reason: "blocked" });
    const asked = await call({ repo: REPO, prNumber: 2 });
    const approvalId = (asked as { approvalId: string }).approvalId;
    await w.fakes.approvals.decide(w.space, approvalId, "approve", { userId: "owner", via: "app" });
    const done = await call({ repo: REPO, prNumber: 2 }, approvalId);
    expect(done).toMatchObject({ status: "ok", output: { prNumber: 2, needsHuman: 0 } });
    expect(w.agents.agents.size).toBe(1);
    expect(w.fakes.runs.started.at(-1)!.input.agentId).toBe([...w.agents.agents.values()][0]);
    expect(w.gh.reviews(REPO).at(-1)!.path).toContain("/pulls/2/reviews");
  });
});
