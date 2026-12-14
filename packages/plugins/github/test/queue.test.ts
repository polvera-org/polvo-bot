// github-autofix design §2.6 end to end, over a real tenant schema and the fake GitHub: each row of
// the Review page's table appears from the plugin's own tables (`queue.ts`) and closes by itself
// once the poll sees GitHub change (merged, closed, resolved, a new head); the "ready" comment is
// posted once. The entries of fixes and base syncs show for rows those steps wrote before #623.
import { randomUUID } from "node:crypto";

import {
  getGhPr,
  getGhRepo,
  getGhRun,
  insertGhRun,
  listGhQuestions,
  listOpenGhPrsAll,
  saveGhChecks,
  saveGhIdentity,
  seeGhPr,
  setGhPrCi,
  updateGhQuestion,
  type GhNewRun,
  type GhRun,
} from "@polvo/db/github";
import type { TriggerContext } from "@polvo/kernel";
import {
  GITHUB_PR_EVENTS,
  githubPullRequestTriggerConfig,
  type GithubPullRequestPayload,
  type GithubPullRequestTriggerConfig,
} from "@polvo/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createControl } from "../src/control.js";
import { questionMarker } from "../src/markdown.js";
import { githubQueue } from "../src/queue.js";
import { finishReview, startReview, type ReviewRequest } from "../src/review.js";
import { pollOnce } from "../src/trigger.js";
import {
  BOT,
  databaseAvailable,
  findingsMessage,
  minor,
  openTestDb,
  PATCH,
  recordPolvoPr,
  REPO,
  sha,
  SKIP_MESSAGE,
  world,
  type TestDb,
  type World,
} from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const AUTOMATION = "77777777-7777-4777-8777-777777777777";
const OWN = "polvo/chat-tabs";
const OWNER = { id: 7, login: "owner" };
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
    w.fakes.runs.respond(() => null);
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

  // ── #542: the two symptoms (R-1 of ui-qol-pass-review-retry) ────────────────────────────────
  // Causes: docs/reviews/ui-qol-pass-review-retry.causes.md.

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
