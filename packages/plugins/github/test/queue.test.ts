// github-autofix design §2.6 end to end, over a real tenant schema and the fake GitHub: each row of
// the Review page's table appears from the plugin's own tables (`queue.ts`) and closes by itself
// once the poll sees GitHub change (merged, closed, resolved, a new head); the "ready" comment is
// posted once. Also the S6 gap: answers whose fix was refused before it started (the daily cap)
// show as "answered, not started" and fire again once the cap resets.
import { randomUUID } from "node:crypto";

import { getGhPr, getGhRepo, getGhRun, insertGhRun, listGhQuestions, listOpenGhPrsAll, saveGhChecks, saveGhIdentity, seeGhPr, setGhPrCi, takeGhQuota, updateGhQuestion, type GhNewRun, type GhRun } from "@polvo/db/github";
import type { ManagedWorkspaceService, NodeResult, NodeRunContext, NodeType, TriggerContext } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import {
  GITHUB_PR_EVENTS,
  githubPullRequestTriggerConfig,
  type GithubFixNodeOutput,
  type GithubPullRequestPayload,
  type GithubPullRequestTriggerConfig,
} from "@polvo/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createControl } from "../src/control.js";
import { questionMarker } from "../src/markdown.js";
import { answerInApp } from "../src/questions.js";
import { buildNodes } from "../src/nodes.js";
import { githubQueue } from "../src/queue.js";
import { sayReady } from "../src/ready.js";
import { finishReview, startReview, type ReviewRequest } from "../src/review.js";
import { dayOf, nextMidnight } from "../src/store.js";
import { buildTools } from "../src/tools.js";
import { pollOnce } from "../src/trigger.js";
import { BOT, databaseAvailable, findingsMessage, minor, openTestDb, PATCH, recordPolvoPr, REPO, sha, SKIP_MESSAGE, TOKEN, world, type TestDb, type World } from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const AUTOMATION = "77777777-7777-4777-8777-777777777777";
const OWN = "polvo/chat-tabs";
const OWNER = { id: 7, login: "owner" };
type Out = NodeResult<GithubFixNodeOutput>;
type Fired = { key: string; payload: GithubPullRequestPayload };

const v2 = (findings: unknown[]) =>
  `I read the change.\n\n\`\`\`polvo-findings\n${JSON.stringify({ version: 2, summary: "Read it.", findings })}\n\`\`\``;
const ask = () => ({
  severity: "needs_human",
  category: "design",
  path: "src/a.ts",
  line: 2,
  title: "Where sessions live",
  body: "Sessions could live in Postgres or in Valkey.",
  fix: null,
  question: "Should sessions live in Postgres?",
  options: ["Postgres", "Valkey"],
  recommended: "Postgres",
});

describe.skipIf(!available)("the Review page's GitHub entries (github-autofix §2.6)", () => {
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
    if (w) expect(w.gh.state.refUpdates.filter((u) => u.forced)).toEqual([]);
    await w?.close();
  });

  /** PR #1 at head `a`: the bot's own on `polvo/chat-tabs`, or (`own: false`) a person's. */
  async function setup(o: { own?: boolean; recorded?: boolean } = {}): Promise<void> {
    w = await world(db);
    w.gh.pull(REPO, {
      number: 1,
      sha: sha("a"),
      user: o.own === false ? { login: "dev", id: 7 } : { login: BOT.login, id: BOT.id },
      head: { ref: OWN, sha: sha("a"), repo: { full_name: REPO } },
      files: [{ filename: "src/a.ts", patch: PATCH }],
    });
    await saveGhIdentity(w.space, { userId: BOT.id, login: BOT.login, avatarUrl: null, tokenKind: "fine_grained", expiresAt: null, scopes: [], status: "ok", message: null, checkedAt: new Date() });
    if (o.own !== false && o.recorded !== false) await recordPolvoPr(w, 1);
    wirePublish();
    w.fakes.runs.respond(() => null);
    const tools = buildTools(() => w.scope);
    nodes = new Map(buildNodes(() => w.scope, new Map(tools.map((t) => [t.name, t]))).map((n) => [n.type, n]));
  }

  async function review(head: string, summary: string, o: Partial<ReviewRequest> = {}): Promise<GhRun> {
    const automationRunId = randomUUID();
    const rubric = o.rubric ?? "autonomous";
    const started = await startReview(w.scope, w.fakes.services, {
      repo: REPO,
      prNumber: 1,
      headSha: head,
      agentId: "a1",
      harness: "claude",
      reviewsPerDay: 20,
      reviewsPerPr: 10,
      maxDiffLines: 3000,
      origin: { kind: "automation", automationId: AUTOMATION, automationRunId, nodeId: "review" },
      idempotencyKey: `${automationRunId}:review:1`,
      allowDraft: false,
      rubric,
      ...o,
    });
    if (started.kind === "done") return started.row;
    w.fakes.runs.finish(started.row.runId!, { summary });
    return (await finishReview(w.scope, w.fakes.services, started.row.id, rubric)).row;
  }

  /** The engine's publishFix in small, pushing through the fake GitHub's `receive`. */
  function wirePublish() {
    const ws = w.workspaces;
    const record = ws.publishFix.bind(ws);
    const publish: ManagedWorkspaceService["publishFix"] = async (space, q) => {
      const run = w.fakes.runs.started.find((r) => r.run.sessionId === q.sessionId)!;
      const branch = run.input.checkout!.branch!;
      const pr = w.gh.state.repos[REPO]!.pulls.find((p) => p.head.ref === q.base)!;
      if (pr.head.sha !== q.expectHeadSha)
        throw Object.assign(new Error("The pull request moved after the fix was made."), { code: "refused", detail: { reason: "head_moved" } });
      const out = await record(space, q);
      const message = ws.commits.filter((c) => c.sessionId === q.sessionId).at(-1)!.message;
      const commit = { sha: out.pushedSha, message, parents: [q.expectHeadSha], authorId: BOT.id, committerId: BOT.id };
      if (q.mode === "land") {
        w.gh.receive(REPO, q.base, commit);
        return { prUrl: null, prNumber: null, pushedSha: out.pushedSha };
      }
      w.gh.receive(REPO, branch, commit);
      const res = await fetch(`${w.gh.url}/repos/${REPO}/pulls`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ title: q.title, head: branch, base: q.base, body: q.body, ...(q.draft ? { draft: true } : {}) }),
      });
      const opened = (await res.json()) as { html_url: string; number: number };
      return { prUrl: opened.html_url, prNumber: opened.number, pushedSha: out.pushedSha };
    };
    ws.publishFix = publish;
  }

  function ctx(config: Record<string, unknown>, trigger: unknown = {}): NodeRunContext<unknown> {
    const automationRunId = randomUUID();
    return {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      automationRunId,
      nodeId: "fix",
      attempt: 1,
      idempotencyKey: `${automationRunId}:fix:1`,
      config: nodes.get("github.fix")!.config.parse({ agentId: "a1", findings: "all", attempts: 2, landFixes: "own_prs", checks: ["pnpm test"], ...config }),
      trigger,
      services: w.fakes.services,
      signal: new AbortController().signal,
      log: createMemoryLogger(),
    };
  }

  async function fixAll(c: NodeRunContext<unknown>): Promise<Out> {
    const node = nodes.get("github.fix")!;
    let out = (await node.run!(c)) as Out;
    for (let i = 0; out.status === "waiting" && i < 10; i++) {
      w.fakes.runs.finish(out.wait.ref, { summary: "Done.", costMicrousd: 100_000 });
      out = (await node.resume!(c, out.wait)) as Out;
    }
    return out;
  }

  /** `pnpm test` passes on any commit unless `fix` says it fails on the fix. */
  function checks(o: { fix?: boolean } = {}) {
    w.sandbox.onExec((_s, q) => {
      const ok = q.command !== "pnpm test" || q.rev === sha("a") || o.fix !== false;
      return { exitCode: ok ? 0 : 1, timedOut: false, output: ok ? "ok" : "failed", durationMs: 1000 };
    });
  }

  function trigger(over: Partial<GithubPullRequestTriggerConfig> = {}) {
    const fired: Fired[] = [];
    const tctx: TriggerContext<GithubPullRequestTriggerConfig> = {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      config: githubPullRequestTriggerConfig.parse({ repo: REPO, debounceMinutes: 3, events: [...GITHUB_PR_EVENTS], answerers: [], ...over }),
      services: w.fakes.services,
      fire: (e) => {
        fired.push(e as Fired);
        return Promise.resolve();
      },
    };
    const armed = { fired: new Map<number, string>(), ticks: 0 };
    return { poll: () => pollOnce(w.scope, tctx, armed, { overdueBy: 0 }), answered: () => fired.filter((f) => f.payload.event === "answered") };
  }

  // What waits on the owner; `all` adds the in-progress `loop` entry.
  const all = () => githubQueue(w.scope);
  const queue = async () => (await all()).filter((i) => i.kind !== "loop");
  const kinds = async () => (await queue()).map((e) => e.kind).sort();
  const later = (ms: number) => {
    w.clock.now = new Date(w.clock.now.getTime() + ms);
  };
  const prHead = () => w.gh.state.repos[REPO]!.pulls.find((p) => p.number === 1)!.head.sha;
  const comments = () => w.gh.state.repos[REPO]!.comments[1] ?? [];
  const readyComments = () => comments().filter((c) => c.body.startsWith("### Ready to merge"));
  const questions = () => listGhQuestions(w.space, { fullName: REPO, prNumber: 1 });
  /** A person pushes `head` to PR #1. */
  const push = (head: string) => w.gh.pull(REPO, { number: 1, sha: head, head: { ref: OWN, sha: head, repo: { full_name: REPO } } });

  // ── Ready to merge ─────────────────────────────────────────────────────────────────────────

  it("Ready to merge: a clean review after a landed fix says so once on the PR, and a new head closes the entry", async () => {
    await setup();
    checks();
    const first = await review(sha("a"), v2([minor()]));
    expect(await fixAll(ctx({ reviewId: first.id }))).toMatchObject({ output: { state: "fixed" } });
    const head = prHead();
    expect(await kinds()).toEqual([]); // fixed and landed: nothing waits yet
    expect(await all()).toEqual([
      expect.objectContaining({ kind: "loop", loop: expect.objectContaining({ waitingOn: "idle", round: { used: 1, of: 3 }, tries: null }) }),
    ]);
    // A head held because GitHub refused its workflow runs: the loop entry carries what was not read.
    const before = (await getGhPr(w.space, REPO, 1))!;
    const refused = [{ source: "workflow runs", denied: true, needs: "actions" }];
    // The row keeps the head the poll last saw; the CI watch's columns are set for that one.
    expect(await setGhPrCi(w.space, REPO, 1, before.headSha, { ciSha: before.headSha, ciState: "unknown", ciUnread: refused })).toBe(true);
    expect(await all()).toEqual([
      expect.objectContaining({ kind: "loop", loop: expect.objectContaining({ waitingOn: "ci" }), ci: { state: "unknown", unread: refused } }),
    ]);
    await setGhPrCi(w.space, REPO, 1, before.headSha, { ciSha: before.ciSha, ciState: before.ciState, ciUnread: null });

    const verifying = await review(head, v2([]));
    expect(verifying).toMatchObject({ state: "posted", headSha: head });
    expect(readyComments()).toHaveLength(1);
    const body = readyComments()[0]!.body;
    expect(body).toContain("Reviewed and fixed. 1 finding fixed, 0 decisions, checks: `pnpm test` passed.");
    expect(body).toContain(`on \`${head.slice(0, 12)}\``);
    expect(body).toContain("It never merges: that is yours.");
    expect(body).toContain(`<!-- polvo:ready run=${verifying.id} -->`);
    expect((await getGhPr(w.space, REPO, 1))?.readySha).toBe(head);
    expect(await queue()).toEqual([
      expect.objectContaining({
        kind: "ready",
        id: verifying.id,
        prNumber: 1,
        url: expect.stringMatching(/\/acme\/app\/pull\/1$/),
        fixed: 1,
        decisions: 0,
        checks: expect.arrayContaining([{ command: "pnpm test", install: false, passed: true }]),
        // CI as sayReady read it on the head, kept on the PR: none here, every source read.
        ci: { state: "none", unread: [] },
        automationId: AUTOMATION,
      }),
    ]);
    // What the CI watch could not read on the head reaches the entry; another head's does not.
    const unread = [{ source: "check runs", denied: true }];
    await setGhPrCi(w.space, REPO, 1, head, { ciState: "green", ciUnread: unread });
    expect((await queue())[0]!.ci).toEqual({ state: "green", unread });
    await setGhPrCi(w.space, REPO, 1, head, { ciSha: sha("d") });
    expect((await queue())[0]!.ci).toEqual({ state: null, unread: [] });
    await setGhPrCi(w.space, REPO, 1, head, { ciSha: head, ciState: "none", ciUnread: null });

    // Asked again (a re-run, a retry): never a second comment.
    expect(await sayReady(w.scope, verifying)).toBe(true);
    expect(await review(head, v2([]))).toMatchObject({ state: "skipped", reason: "duplicate" });
    expect(readyComments()).toHaveLength(1);

    // A person pushes: the poll sees the new head and the entry is gone.
    push(sha("c"));
    await trigger().poll();
    expect(await kinds()).toEqual([]);
  });

  it("not ready while a question is open or the last checks are red; the standard rubric never says it", async () => {
    await setup({ own: false });
    await review(sha("a"), v2([ask()]));
    const [q] = await questions();
    const items = await queue();
    expect(items).toEqual([
      expect.objectContaining({
        kind: "question",
        id: q!.id,
        url: expect.stringMatching(new RegExp(`/pull/1#discussion_r${q!.commentId}$`)),
        question: { text: "Should sessions live in Postgres?", options: ["Postgres", "Valkey"], recommended: "Postgres" },
      }),
    ]);
    // A new head reviewed clean, with the question still open: not ready.
    push(sha("b"));
    expect(await review(sha("b"), v2([]))).toMatchObject({ state: "posted" });
    expect(readyComments()).toEqual([]);
    expect(await kinds()).toEqual(["question"]);

    // The owner resolves the thread with an answer: the poll closes the question entry.
    const thread = w.gh.threads(REPO, 1).find((t) => t.comments[0]!.body.includes(questionMarker(q!.id)))!;
    w.gh.reply(thread.id, OWNER, "Postgres.");
    w.gh.resolve(thread.id, OWNER);
    await trigger().poll();
    expect((await questions())[0]).toMatchObject({ state: "answered" });
    expect(await kinds()).toEqual([]);

    // The standard rubric: a clean review says nothing more.
    push(sha("c"));
    expect(await review(sha("c"), findingsMessage([]), { rubric: "standard" })).toMatchObject({ state: "posted" });
    expect(readyComments()).toEqual([]);
  });

  // Review m2: only checks of the head itself count; an older head's never do.
  it("an older head's red checks do not count: a clean new head with declared checks that did not run on it is held back", async () => {
    await setup({ own: false });
    checks({ fix: false });
    const first = await review(sha("a"), v2([minor()]));
    // "Review and fix issues" after its tries: a draft fix PR that names the failing check.
    expect(await fixAll(ctx({ reviewId: first.id }))).toMatchObject({ output: { state: "escalated", reason: "attempts_used" } });
    const items = await queue();
    expect(items).toEqual([expect.objectContaining({ kind: "fix_failed", draft: true, url: expect.stringMatching(/\/pull\/2$/) })]);
    // The person pushes a new head, which a review finds clean. The repo declares checks and none ran
    // on it: no "Ready to merge" (review N2).
    push(sha("b"));
    expect(await review(sha("b"), v2([]))).toMatchObject({ state: "posted" });
    expect(readyComments()).toEqual([]);
    expect((await getGhPr(w.space, REPO, 1))?.readySha).toBeNull();
    expect((await queue()).map((e) => e.kind)).not.toContain("ready");
  });

  it("a clean first review with no fix is ready, and never shows checks it did not run", async () => {
    await setup({ own: false });
    expect(await review(sha("a"), v2([]))).toMatchObject({ state: "posted" });
    expect(readyComments()).toHaveLength(1);
    expect(readyComments()[0]!.body).toContain("Reviewed. 0 findings fixed, 0 decisions, checks: not run on this head.");
  });

  it("not ready when the head's own checks are red", async () => {
    await setup({ own: false });
    await saveGhChecks(w.space, {
        fullName: REPO,
        headSha: sha("a"),
        commandsHash: "h",
        results: [
          { command: "install", status: "passed", exit: 0, timedOut: false, durationMs: 1, tail: "" },
          { command: "pnpm test", status: "failed", exit: 1, timedOut: false, durationMs: 1, tail: "red" },
        ],
      });
    expect(await review(sha("a"), v2([]))).toMatchObject({ state: "posted" });
    expect(readyComments()).toEqual([]);
    expect(await kinds()).toEqual([]);
  });

  // ── Fix to merge, Fix did not pass its checks, Fix rounds used ────────────────────────────

  it("Fix to merge links to the fix PR and closes once the poll sees it closed", async () => {
    await setup({ own: false });
    checks();
    const first = await review(sha("a"), findingsMessage([minor()]), { rubric: "standard" });
    const out = await fixAll(ctx({ reviewId: first.id, findings: "minor" }));
    expect(out).toMatchObject({ output: { state: "fixed" } });
    const items = await queue();
    expect(items).toEqual([
      expect.objectContaining({ kind: "fix", url: expect.stringMatching(/\/pull\/2$/), checks: expect.arrayContaining([expect.objectContaining({ command: "pnpm test", passed: true })]) }),
    ]);
    const t = trigger();
    await t.poll();
    expect(await kinds()).toEqual(["fix"]);
    const fixPr = w.gh.state.repos[REPO]!.pulls.find((p) => p.number === 2)!;
    w.gh.pull(REPO, { number: 2, sha: fixPr.head.sha, state: "closed" });
    await t.poll();
    expect(await kinds()).toEqual([]);
  });

  it("Fix did not pass its checks: the small fix pushed nothing and links to the PR", async () => {
    await setup({ own: false });
    checks({ fix: false });
    const first = await review(sha("a"), findingsMessage([minor()]), { rubric: "standard" });
    expect(await fixAll(ctx({ reviewId: first.id, findings: "minor" }))).toMatchObject({ output: { state: "escalated", reason: "attempts_used" } });
    const [item] = await queue();
    expect(item).toMatchObject({ kind: "fix_failed", draft: false, url: expect.stringMatching(/\/pull\/1$/), message: expect.stringContaining("`pnpm test` passed before this fix and failed with it") });
    expect(item!.checks).toEqual(expect.arrayContaining([expect.objectContaining({ command: "pnpm test", passed: false })]));
  });

  it("Fix rounds used shows until a new head, and a closed PR closes every entry", async () => {
    await setup({ own: false });
    checks();
    const first = await review(sha("a"), v2([minor()]));
    expect(await fixAll(ctx({ reviewId: first.id, fixPrsPerPr: 1, landFixes: "never" }))).toMatchObject({ output: { state: "fixed" } });
    expect(await fixAll(ctx({ reviewId: first.id, fixPrsPerPr: 1, landFixes: "never" }))).toMatchObject({ output: { reason: "rounds_used" } });
    expect(await kinds()).toEqual(["fix", "rounds"]);
    expect((await queue()).find((i) => i.kind === "rounds")).toMatchObject({ message: "This pull request used its 1 fix round with 1 finding left." });
    const t = trigger();
    await t.poll();
    w.gh.pull(REPO, { number: 1, sha: sha("a"), state: "closed" });
    await t.poll();
    expect(await kinds()).toEqual([]);
  });

  // ── answered, not started (S6 gap) ─────────────────────────────────────────────────────────

  it("answers refused by the daily cap show as answered, not started, and fire again once the cap resets", async () => {
    await setup();
    checks();
    await review(sha("a"), v2([ask()]));
    const [q] = await questions();
    const thread = w.gh.threads(REPO, 1).find((x) => x.comments[0]!.body.includes(questionMarker(q!.id)))!;
    w.gh.reply(thread.id, OWNER, "Postgres.");
    w.gh.resolve(thread.id, OWNER);
    const t = trigger();
    await t.poll();
    later(4 * 60_000);
    await t.poll();
    expect(t.answered()).toHaveLength(1);
    const first = t.answered()[0]!;

    // Today's fix runs are used: refused before the round started.
    await takeGhQuota(w.space, { fullName: REPO, prNumber: 1, day: dayOf(w.clock.now, "UTC"), kind: "fix", perDay: 1, perPr: 10 });
    const answersCtx = (p: GithubPullRequestPayload) =>
      ctx({ reviewId: p.reviewId, findings: "answered", headSha: p.headSha, questionIds: p.questionIds, fixesPerDay: 1, attempts: 1 }, p);
    expect(await fixAll(answersCtx(first.payload))).toMatchObject({ output: { state: "skipped", reason: "daily_cap" } });
    const midnight = nextMidnight(w.clock.now, "UTC");
    expect((await questions())[0]).toMatchObject({ state: "answered", answeredAt: midnight });
    // Said on the PR (#451): the answers fire again after midnight.
    expect(comments().filter((k) => k.body.includes("polvo:cap-day")).map((k) => k.body.split("\n").slice(0, 3))).toEqual([
      [
        "### Fix waits for tomorrow",
        "",
        "[auto-fix] waits for tomorrow: today's 1 fix runs for this repo are used. It is tried again after midnight, 2026-11-11 00:00 (UTC). To fix more pull requests a day, raise Fixes a day in the review bot's settings for this repo.",
      ],
    ]);
    expect(await queue()).toEqual([
      expect.objectContaining({ kind: "answered", count: 1, message: "Today's 1 fix runs for this repo are used. More tomorrow.", url: expect.stringMatching(/\/pull\/1$/) }),
    ]);

    // Not again today, not at midnight sharp: once the day turned and the debounce passed.
    later(60 * 60_000);
    await t.poll();
    w.clock.now = new Date(midnight.getTime() + 60_000);
    await t.poll();
    expect(t.answered()).toHaveLength(1);
    w.clock.now = new Date(midnight.getTime() + 4 * 60_000);
    await t.poll();
    await t.poll();
    expect(t.answered()).toHaveLength(2);
    const second = t.answered()[1]!;
    expect(second.key).not.toBe(first.key);
    expect(second.payload.questionIds).toEqual([q!.id]);

    expect(await fixAll(answersCtx(second.payload))).toMatchObject({ output: { state: "fixed" } });
    expect((await questions())[0]).toMatchObject({ state: "fixed" });
    expect((await queue()).filter((i) => i.kind === "answered")).toEqual([]);
  });

  // ── #542: the two symptoms (R-1 of ui-qol-pass-review-retry) ────────────────────────────────
  // Causes: docs/reviews/ui-qol-pass-review-retry.causes.md.

  /** The head commit `h` as an agent pushed it with the token's account, a minute ago (#456). */
  const byAgent = (h: string) => {
    const c = w.gh.state.repos[REPO]!.commits.find((x) => x.sha === h)!;
    Object.assign(c, { authorId: BOT.id, committerId: BOT.id, message: "Fix by an agent", committedAt: new Date(w.clock.now.getTime() - 60_000).toISOString() });
  };
  /** PR #1 as `gh_prs` has it, in the shape the poll and a review record it with. */
  const seenRow = async (fullName = REPO) => {
    const r = (await getGhPr(w.space, REPO, 1))!;
    return { fullName, number: r.number, headSha: r.headSha, headRef: r.headRef, baseRef: r.baseRef, fromFork: r.fromFork, draft: r.draft, title: r.title, url: r.url, authorLogin: r.authorLogin, labels: r.labels };
  };
  const merge = () => w.gh.pull(REPO, { number: 1, sha: prHead(), state: "closed", merged: true });

  /**
   * A review (or "Try again") that read PR #1 as open, and, before it recorded it as seen, the poll
   * read the list with the PR closed (`how`) and closed the row: the race of #545. The review then
   * writes the row open again. Three more polls follow, as the list does not change any more.
   */
  async function raced(how: { merged: boolean }) {
    await setup({ own: false });
    const t = trigger();
    await t.poll();
    const real = globalThis.fetch;
    let racing = false;
    vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const res = await real(input, init);
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (!racing && (init?.method ?? "GET") === "GET" && url.pathname === `/repos/${REPO}/pulls/1`) {
        racing = true;
        w.gh.pull(REPO, { number: 1, sha: prHead(), state: "closed", merged: how.merged });
        later(60_000);
        await t.poll();
        expect(await all()).toEqual([]); // the poll closed it
      }
      return res;
    });
    try {
      await review(sha("a"), v2([minor()]));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(racing).toBe(true);
    expect((await getGhPr(w.space, REPO, 1))?.closedAt).toBeNull(); // the review wrote it open again
    expect((await getGhRepo(w.space, REPO))?.etag).toBeNull(); // and forgot the list's ETag
    for (let i = 0; i < 3; i++) {
      later(5 * 60_000);
      await t.poll();
    }
    expect((await getGhPr(w.space, REPO, 1))?.closedAt).not.toBeNull();
    expect(await all()).toEqual([]);
    expect((await getGhRepo(w.space, REPO))?.lastPollOutcome).toBe("not_modified"); // read in full once, then 304 again
  }

  it("#545: a merged PR recorded as seen again after the poll closed it closes again on the next poll", () => raced({ merged: true }));

  it("#545: a PR closed without merging, recorded as seen again after the poll closed it, closes again too", () => raced({ merged: false }));

  it("#545: a PR recorded under another letter case of its repo is the same row, and the poll closes it", async () => {
    await setup({ own: false });
    const t = trigger();
    await t.poll();
    await review(sha("a"), v2([minor()]));
    // A review asked for "ACME/app" (a tool, the owner) records the PR under that name (review.ts
    // `seenOf(req.repo, pull)`); `gh_prs` is keyed case-sensitively, `listGhRuns` reads either case.
    await seeGhPr(w.space, await seenRow(REPO.toUpperCase()), w.clock.now);
    expect((await listOpenGhPrsAll(w.space)).filter((p) => p.number === 1)).toHaveLength(1); // not a second row
    merge();
    later(60_000);
    await t.poll();
    expect(await all()).toEqual([]);
  });

  it("#541 (not reproduced): an answer given in Polvo hours after the push window fires on the next tick and starts the fix", async () => {
    await setup({ own: false });
    checks();
    byAgent(sha("a"));
    const t = trigger();
    await t.poll();
    const first = await review(sha("a"), v2([minor(), ask()]));
    expect(await fixAll(ctx({ reviewId: first.id }))).toMatchObject({ output: { state: "skipped", reason: "stale_head" } });
    later(3 * 60 * 60_000);
    const [q] = await questions();
    expect(await answerInApp(w.scope, q!.id, { choice: "Postgres" })).toMatchObject({ ok: true });
    await t.poll();
    later(4 * 60_000);
    await t.poll();
    expect(t.answered()).toHaveLength(1);
    const p = t.answered()[0]!.payload;
    expect(await fixAll(ctx({ reviewId: p.reviewId, findings: "answered", headSha: p.headSha, questionIds: p.questionIds }, p))).toMatchObject({ output: { state: "fixed" } });
  });

  it("#541: answered questions on a branch free again for hours do not show the busy reason stored at the skip", async () => {
    await setup({ own: false });
    checks();
    byAgent(sha("a"));
    const first = await review(sha("a"), v2([minor(), ask()]));
    expect(await fixAll(ctx({ reviewId: first.id }))).toMatchObject({ output: { state: "skipped", reason: "stale_head" } });
    later(3 * 60 * 60_000);
    const [q] = await questions();
    await answerInApp(w.scope, q!.id, { choice: "Postgres" });
    // The card is anchored on the review's findings fix (`newestFix`, queue.ts ~212-216), not on a
    // fix of these answers, and repeats that row's stored reason.
    const card = (await queue()).find((i) => i.kind === "answered");
    expect(card?.message ?? "").not.toContain("in the last 10 minutes");
    expect(card).toMatchObject({ kind: "answered", message: "The answers start on the next check." });
    // The loop card does not show the busy skip as a stop either.
    expect((await all()).find((i) => i.kind === "loop")?.loop?.lastStop ?? null).toBeNull();
  });

  it("#542: a busy skip newer than the answer, and a fix of answers skipped as busy, still show their reason on the answered card", async () => {
    await setup({ own: false });
    checks();
    byAgent(sha("a"));
    const t = trigger();
    await t.poll();
    const first = await review(sha("a"), v2([minor(), ask()]));
    expect(await fixAll(ctx({ reviewId: first.id }))).toMatchObject({ output: { state: "skipped", reason: "stale_head" } });
    later(3 * 60 * 60_000);
    const [q] = await questions();
    await answerInApp(w.scope, q!.id, { choice: "Postgres" });
    // The branch is busy again, and a fix of the findings is skipped after the answer: that reason holds.
    byAgent(sha("a"));
    later(1000);
    expect(await fixAll(ctx({ reviewId: first.id }))).toMatchObject({ output: { state: "skipped", reason: "stale_head" } });
    expect((await queue()).find((i) => i.kind === "answered")?.message).toContain("in the last 10 minutes");
  });

  // ── Dismissed by the owner (#153) ──────────────────────────────────────────────────────────

  /** The owner dismisses the entry whose id is a run's, through the control the API route calls. */
  const dismiss = (id: string) => createControl(new Map([[w.space.id, w.scope]]), w.scope.deps).dismissRun(w.space, id);
  /** A ledger row on PR #1, `s` seconds after every row written so far (newest first is by `createdAt`). */
  const t0 = Date.now() + 60_000;
  const row = (s: number, o: Partial<GhNewRun>): Promise<GhRun> =>
    insertGhRun(w.space, {
      kind: "review",
      state: "queued",
      source: "automation",
      harness: "claude",
      fullName: REPO,
      prNumber: 1,
      prTitle: "Add chat tabs",
      prUrl: `https://github.com/${REPO}/pull/1`,
      headSha: sha("a"),
      fromFork: false,
      automationId: AUTOMATION,
      createdAt: new Date(t0 + s * 1000),
      ...o,
    });

  it("dismissing a failed run takes the stopped loop off, keeps the run, and a new run shows again", async () => {
    await setup({ own: false });
    await review(sha("a"), v2([minor()]));
    const failed = await row(1, { state: "failed", reason: "harness_error", message: "That agent does not exist." });
    expect(await all()).toEqual([
      expect.objectContaining({ kind: "loop", id: failed.id, loop: expect.objectContaining({ waitingOn: "owner", lastStop: expect.objectContaining({ reason: "harness_error" }) }) }),
    ]);
    expect(await dismiss(failed.id)).toBe(true);
    expect(await all()).toEqual([]);
    // Idempotent; the run keeps its history.
    expect(await dismiss(failed.id)).toBe(true);
    expect(await getGhRun(w.space, failed.id)).toMatchObject({ state: "failed", reason: "harness_error", message: "That agent does not exist.", dismissedAt: w.clock.now });
    // A run that is not there.
    expect(await dismiss(randomUUID())).toBe(false);
    // A newer run on the PR (a retry that failed again) shows again.
    const again = await row(2, { state: "failed", reason: "checkout_failed" });
    expect(await all()).toEqual([expect.objectContaining({ kind: "loop", id: again.id, loop: expect.objectContaining({ waitingOn: "owner" }) })]);
  });

  it("a duplicate skip after a stopped run: the loop names the stopped run, so dismissing it leaves no entry", async () => {
    await setup({ own: false });
    await review(sha("a"), v2([minor()]));
    const failed = await row(1, { state: "failed", reason: "invalid_output" });
    const dup = await row(2, { state: "skipped", reason: "duplicate" });
    const [loop] = await all();
    expect(loop).toMatchObject({ kind: "loop", id: failed.id, loop: { waitingOn: "owner" } });
    expect(loop!.id).not.toBe(dup.id);
    await dismiss(failed.id);
    expect(await all()).toEqual([]);
    // Work under way always shows, as the run under way.
    const live = await row(3, { state: "running", source: "manual" });
    expect(await all()).toEqual([expect.objectContaining({ kind: "loop", id: live.id, loop: expect.objectContaining({ waitingOn: "review" }) })]);
  });

  it("a loop held on CI it cannot read can be dismissed", async () => {
    await setup({ own: false });
    const posted = await review(sha("a"), v2([minor()]));
    const pr = (await getGhPr(w.space, REPO, 1))!;
    await setGhPrCi(w.space, REPO, 1, pr.headSha, { ciSha: pr.headSha, ciState: "unknown", ciUnread: [{ source: "workflow runs", denied: true, needs: "actions" }] });
    expect(await all()).toEqual([expect.objectContaining({ kind: "loop", id: posted.id, loop: expect.objectContaining({ waitingOn: "ci" }), ci: expect.objectContaining({ state: "unknown" }) })]);
    await dismiss(posted.id);
    expect(await all()).toEqual([]);
  });

  it("dismissing Fix did not pass its checks leaves no loop behind it, and a new head's run shows", async () => {
    await setup({ own: false });
    checks({ fix: false });
    const first = await review(sha("a"), findingsMessage([minor()]), { rubric: "standard" });
    await fixAll(ctx({ reviewId: first.id, findings: "minor" }));
    const [item] = await all();
    expect(item).toMatchObject({ kind: "fix_failed" });
    await dismiss(item!.id);
    expect(await all()).toEqual([]);
    expect(await getGhRun(w.space, item!.id)).toMatchObject({ state: "escalated", reason: "attempts_used" });
    // A person pushes a new head and it is reviewed: that run shows.
    push(sha("b"));
    const next = await review(sha("b"), findingsMessage([minor()]), { rubric: "standard" });
    expect(await all()).toEqual([expect.objectContaining({ kind: "loop", id: next.id })]);
  });

  it("Fix to merge and Fix rounds used are dismissed one by one, with no loop after them", async () => {
    await setup({ own: false });
    checks();
    const first = await review(sha("a"), v2([minor()]));
    await fixAll(ctx({ reviewId: first.id, fixPrsPerPr: 1, landFixes: "never" }));
    await fixAll(ctx({ reviewId: first.id, fixPrsPerPr: 1, landFixes: "never" }));
    expect(await kinds()).toEqual(["fix", "rounds"]);
    const items = await all();
    await dismiss(items.find((i) => i.kind === "rounds")!.id);
    expect((await all()).map((i) => i.kind)).toEqual(["fix"]);
    await dismiss(items.find((i) => i.kind === "fix")!.id);
    expect(await all()).toEqual([]);
  });

  it("Ready to merge is dismissed with no loop after it", async () => {
    await setup({ own: false });
    const clean = await review(sha("a"), v2([]));
    expect(await all()).toEqual([expect.objectContaining({ kind: "ready", id: clean.id })]);
    await dismiss(clean.id);
    expect(await all()).toEqual([]);
  });

  it("a base conflict is dismissed with no loop after it", async () => {
    await setup({ own: false });
    await review(sha("a"), v2([minor()]));
    const sync = await row(1, { kind: "sync", state: "escalated", reason: "base_conflict", message: "src/a.ts conflicts with main." });
    expect(await all()).toEqual([expect.objectContaining({ kind: "conflict", id: sync.id })]);
    await dismiss(sync.id);
    expect(await all()).toEqual([]);
  });

  it("a newer run on the same head that stops after a dismissed Ready to merge shows, anchored on it", async () => {
    await setup({ own: false });
    const clean = await review(sha("a"), v2([]));
    await dismiss(clean.id);
    expect(await all()).toEqual([]);
    // A duplicate skip only says the head's outcome stands: still dismissed.
    await row(1, { state: "skipped", reason: "duplicate" });
    expect(await all()).toEqual([]);
    // A manual run on the same head that failed: the posted review is still found, still dismissed,
    // but the new stop is newer than it and shows.
    const failed = await row(2, { state: "failed", reason: "invalid_output", source: "manual" });
    expect(await all()).toEqual([expect.objectContaining({ kind: "loop", id: failed.id })]);
    // Dismissed in turn: gone again.
    await dismiss(failed.id);
    expect(await all()).toEqual([]);
  });

  it("a newer run on the same head that stops after a dismissed base conflict shows, waiting on the owner", async () => {
    await setup({ own: false });
    await review(sha("a"), v2([minor()]));
    const sync = await row(1, { kind: "sync", state: "escalated", reason: "base_conflict", message: "src/a.ts conflicts with main." });
    await dismiss(sync.id);
    expect(await all()).toEqual([]);
    const failed = await row(2, { state: "failed", reason: "harness_error", message: "That agent does not exist." });
    expect(await all()).toEqual([
      expect.objectContaining({ kind: "loop", id: failed.id, loop: expect.objectContaining({ waitingOn: "owner", lastStop: expect.objectContaining({ reason: "harness_error" }) }) }),
    ]);
  });

  it("answered, not started is dismissed with no loop after it; the question stays answered", async () => {
    await setup({ own: false });
    await review(sha("a"), v2([ask()]));
    const [q] = await questions();
    await updateGhQuestion(w.space, q!.id, { state: "answered", answer: "Postgres.", answeredAt: w.clock.now });
    const refused = await row(1, { kind: "fix", state: "skipped", reason: "daily_cap", message: "Today's 1 fix runs for this repo are used. More tomorrow." });
    expect(await all()).toEqual([expect.objectContaining({ kind: "answered", id: refused.id, count: 1 })]);
    await dismiss(refused.id);
    expect(await all()).toEqual([]);
    expect((await questions())[0]).toMatchObject({ state: "answered" });
  });

  // ── A finding that needs a person (#542) ───────────────────────────────────────────────────

  /** The standard rubric asks no thread: a needs-a-person finding stops the review as `escalated`. */
  const v1 = (findings: unknown[]) => v2(findings).replace('"version":2', '"version":1');
  const stoppedOnPerson = () => {
    const { question: _q, options: _o, recommended: _r, ...v1Finding } = ask();
    return review(sha("a"), v1([v1Finding]), { rubric: "standard" });
  };

  it("#542: a review that stopped on a finding for a person is its own entry, not the loop's \"nothing to do\"", async () => {
    await setup({ own: false });
    const stop = await stoppedOnPerson();
    expect(stop).toMatchObject({ state: "escalated", reason: "needs_human" });
    const [entry, ...rest] = await all();
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ kind: "needs_person", id: stop.id, message: expect.stringContaining("1 finding needs a person"), findings: ["Where sessions live"] });
  });

  it("#542: the needs-a-person entry goes with a fix after it, and a dismiss leaves no loop in its place", async () => {
    await setup({ own: false });
    const stop = await stoppedOnPerson();
    expect((await all()).map((i) => i.kind)).toEqual(["needs_person"]);
    expect(await dismiss(stop.id)).toBe(true);
    expect(await all()).toEqual([]);
    expect(await getGhRun(w.space, stop.id)).toMatchObject({ state: "escalated", dismissedAt: w.clock.now });
  });

  it("#542: a fix run after the stop takes the needs-a-person entry off", async () => {
    await setup({ own: false });
    await stoppedOnPerson();
    await row(1, { kind: "fix", state: "running" });
    expect((await all()).map((i) => i.kind)).not.toContain("needs_person");
  });
});
