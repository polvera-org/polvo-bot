// Fixes wait for GitHub CI (owner decision of 2026-11-26), over the fake GitHub and a real tenant
// schema. Where GitHub CI checks what lands (`checksMode: "ci"`, a repo whose CI was seen) and
// GitHub did not start CI on the head (`not_run`: the account's Actions billing), the review
// posts, but the fix and the base sync wait (`ci_not_run`) before any round, try or day's fix is
// taken, and one comment on the pull request says why. The CI watch starts the waiting work again
// once CI on that head runs: green fires the fix once (`ci_resumed`), red goes the `ci_failed`
// way, once. Answers whose fix waited are held until then. Polvo's sandbox mode never waits.
// A head whose workflow runs could not be read (`unknown`, issue #57) waits the same way, with
// words of its own, and goes on once the runs are read.
import { randomUUID } from "node:crypto";

import { getGhDaily, getGhPr, insertGhQuestions, listGhQuestions, saveGhIdentity, seeGhPr, setGhPrCi, type GhRun } from "@polvo/db/github";
import type { NodeResult, NodeRunContext, NodeType, TriggerContext } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import {
  GITHUB_PR_EVENTS,
  githubPullRequestTriggerConfig,
  type GithubFixNodeOutput,
  type GithubPullRequestPayload,
  type GithubPullRequestTriggerConfig,
  type GithubSyncNodeOutput,
} from "@polvo/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { CI_UNREADABLE_RETRY_MS } from "../src/ci.js";
import { CI_PAUSED_TEXT, CI_PAUSED_UNREAD, ciPausedMarker } from "../src/ci-pause.js";
import { CI_NOT_RUN, CI_UNREAD, CI_UNREADABLE } from "../src/loop.js";
import { buildNodes } from "../src/nodes.js";
import { githubQueue } from "../src/queue.js";
import { finishReview, startReview } from "../src/review.js";
import { dayOf } from "../src/store.js";
import type { FakeActionsRun } from "../src/testing/index.js";
import { buildTools } from "../src/tools.js";
import { pollOnce } from "../src/trigger.js";
import { BOT, databaseAvailable, findingsMessage, human, minor, openTestDb, PATCH, REPO, sha, SKIP_MESSAGE, TOKEN, world, type TestDb, type World } from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const AUTOMATION = "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1";
const HEAD = sha("a");
const BASE = sha("b");
type Fired = { key: string; payload: GithubPullRequestPayload; overlap?: string };

describe.skipIf(!available)("fixes wait for GitHub CI that did not run", () => {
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

  /** PR #1 at HEAD, a person's, on `feature-1`. `state`: GitHub's merge check. */
  async function setup(o: { state?: string } = {}): Promise<void> {
    w = await world(db);
    w.gh.pull(REPO, {
      number: 1,
      sha: HEAD,
      user: { login: "dev", id: 7 },
      head: { ref: "feature-1", sha: HEAD, repo: { full_name: REPO } },
      base: { ref: "main", sha: BASE },
      files: [{ filename: "src/a.ts", patch: PATCH }],
      ...(o.state ? { mergeable: o.state !== "dirty", mergeable_state: o.state } : {}),
    });
    await saveGhIdentity(w.space, { userId: BOT.id, login: BOT.login, avatarUrl: null, tokenKind: "fine_grained", expiresAt: null, scopes: [], status: "ok", message: null, checkedAt: new Date() });
    await seeGhPr(
      w.space,
      { fullName: REPO, number: 1, headSha: HEAD, headRef: "feature-1", baseRef: "main", fromFork: false, draft: false, title: "PR 1", url: `${w.gh.url}/${REPO}/pull/1`, authorLogin: "dev", labels: [] },
      w.clock.now,
    );
    w.fakes.runs.respond(() => null);
    w.sandbox.onExec(() => ({ exitCode: 0, timedOut: false, output: "ok", durationMs: 1000 }));
    const tools = buildTools(() => w.scope);
    nodes = new Map(buildNodes(() => w.scope, new Map(tools.map((t) => [t.name, t]))).map((n) => [n.type, n]));
  }

  /** The repo's CI was seen to run: another pull request of it had a CI state. */
  async function repoHasCi() {
    await seeGhPr(
      w.space,
      { fullName: REPO, number: 9, headSha: sha("9"), headRef: "feature-9", baseRef: "main", fromFork: false, draft: false, title: "PR 9", url: `${w.gh.url}/${REPO}/pull/9`, authorLogin: "dev", labels: [] },
      w.clock.now,
    );
    await setGhPrCi(w.space, REPO, 9, sha("9"), { ciSha: sha("9"), ciState: "green" });
  }

  /** CI on HEAD as the watch keeps it. */
  const keepCi = (ciState: string) => setGhPrCi(w.space, REPO, 1, HEAD, { ciSha: HEAD, ciState });

  /** A standard review of PR #1 at HEAD whose run ends with `summary`. */
  async function review(summary: string): Promise<GhRun> {
    const automationRunId = randomUUID();
    const started = await startReview(w.scope, w.fakes.services, {
      repo: REPO,
      prNumber: 1,
      headSha: HEAD,
      agentId: "a1",
      harness: "claude",
      reviewsPerDay: 20,
      reviewsPerPr: 10,
      origin: { kind: "automation", automationId: AUTOMATION, automationRunId, nodeId: "review" },
      idempotencyKey: `${automationRunId}:review:1`,
      allowDraft: false,
    });
    if (started.kind === "done") return started.row;
    w.fakes.runs.finish(started.row.runId!, { summary });
    return (await finishReview(w.scope, w.fakes.services, started.row.id, "standard")).row;
  }

  function nodeCtx(type: string, nodeId: string, config: Record<string, unknown>): NodeRunContext<unknown> {
    const automationRunId = randomUUID();
    return {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      automationRunId,
      nodeId,
      attempt: 1,
      idempotencyKey: `${automationRunId}:${nodeId}:1`,
      config: nodes.get(type)!.config.parse(config),
      trigger: {},
      services: w.fakes.services,
      signal: new AbortController().signal,
      log: createMemoryLogger(),
    };
  }

  /** "Review and fix issues"'s fix step: lands on any of the repo's pull requests, GitHub CI checks. */
  const fixCtx = (config: Record<string, unknown>) =>
    nodeCtx("github.fix", "fix_all", { agentId: "a1", findings: "all", attempts: 2, landFixes: "same_repo", checks: ["pnpm test"], ...config });
  const syncCtx = (config: Record<string, unknown> = {}) =>
    nodeCtx("github.sync", "sync", { repo: REPO, prNumber: 1, headSha: HEAD, baseSha: BASE, agentId: "a1", landFixes: "same_repo", checks: ["pnpm test"], ...config });

  /** Runs a node, ending every run it waits on, until it answers. */
  async function run<T>(c: NodeRunContext<unknown>): Promise<NodeResult<T>> {
    const node = nodes.get(c.nodeId.startsWith("sync") ? "github.sync" : "github.fix")!;
    let out = (await node.run!(c)) as NodeResult<T>;
    for (let i = 0; out.status === "waiting" && i < 10; i++) {
      w.fakes.runs.finish(out.wait.ref, { summary: "Done.", costMicrousd: 100_000 });
      out = (await node.resume!(c, out.wait)) as NodeResult<T>;
    }
    return out;
  }
  const fix = (config: Record<string, unknown>) => run<GithubFixNodeOutput>(fixCtx(config));

  function trigger(over: Partial<GithubPullRequestTriggerConfig> = {}) {
    const fired: Fired[] = [];
    const tctx: TriggerContext<GithubPullRequestTriggerConfig> = {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      config: githubPullRequestTriggerConfig.parse({ repo: REPO, debounceMinutes: 1, events: [...GITHUB_PR_EVENTS], ...over }),
      services: w.fakes.services,
      fire: (e) => {
        fired.push(e as Fired);
        return Promise.resolve();
      },
    };
    const armed = { fired: new Map<number, string>(), ticks: 0 };
    const of = (event: string) => fired.filter((f) => f.payload.event === event);
    return { of, poll: () => pollOnce(w.scope, tctx, armed, { overdueBy: 0 }) };
  }

  const later = (ms: number) => {
    w.clock.now = new Date(w.clock.now.getTime() + ms);
  };
  const setRuns = (runs: FakeActionsRun[]) => {
    w.gh.state.repos[REPO]!.actions = runs;
  };
  /** Every job failed without starting: no runner, no step (an account whose Actions billing failed). */
  const notStarted = (): FakeActionsRun => ({
    id: 77,
    head_sha: HEAD,
    status: "completed",
    conclusion: "failure",
    jobs: [{ id: 701, name: "test", status: "completed", conclusion: "failure", steps: [], runner_id: 0, runner_name: "" }],
  });
  const green = (): FakeActionsRun => ({ id: 77, head_sha: HEAD, status: "completed", conclusion: "success", run_attempt: 2 });
  const red = (): FakeActionsRun => ({
    id: 77,
    head_sha: HEAD,
    status: "completed",
    conclusion: "failure",
    run_attempt: 2,
    jobs: [{ id: 701, name: "test", status: "completed", conclusion: "failure", steps: [{ name: "Test", status: "completed", conclusion: "failure", number: 1 }], runner_id: 9, runner_name: "GitHub Actions 9" }],
  });

  const summary = (o: NodeResult<unknown>) => (o as { summary: string }).summary;
  const edits = () => w.fakes.runs.started.filter((r) => r.input.checkout?.mode === "edit");
  const comments = () => w.gh.state.repos[REPO]!.comments[1] ?? [];
  const waitComments = () => comments().filter((k) => k.body.includes(ciPausedMarker(HEAD)));
  const pr = () => getGhPr(w.space, REPO, 1);
  /** Nothing of the fix's budget was taken: no round, no try, no day's fix, nothing pushed or checked. */
  async function nothingTaken() {
    expect((await pr())!.fixPrs).toBe(0);
    expect((await getGhDaily(w.space, REPO, dayOf(w.clock.now, "UTC"))).fixes).toBe(0);
    expect(edits()).toHaveLength(0);
    expect(w.workspaces.published).toHaveLength(0);
    expect(w.sandbox.calls).toHaveLength(0);
  }

  it("CI gates, the head not run: the review posts its findings, the fix waits with nothing taken, said once on the PR", async () => {
    await setup();
    await repoHasCi();
    const r = await review(findingsMessage([minor()]));
    expect(r).toMatchObject({ state: "posted", minor: 1 });
    expect(w.gh.reviews(REPO)).toHaveLength(1);
    await keepCi("not_run");
    const out = await fix({ reviewId: r.id });
    expect(out).toMatchObject({ status: "succeeded", port: "not_fixed", output: { state: "skipped", reason: "ci_not_run" } });
    expect(summary(out)).toBe(CI_PAUSED_TEXT);
    expect(CI_PAUSED_TEXT).toBe(`Fixes are paused until CI runs. ${CI_NOT_RUN}`);
    await nothingTaken();
    // One comment, with the CI sentence; no label.
    expect(waitComments()).toHaveLength(1);
    expect(waitComments()[0]!.body).toContain("### [auto-fix] waiting for CI");
    expect(waitComments()[0]!.body).toContain(CI_PAUSED_TEXT);
    expect(w.gh.state.repos[REPO]!.labels[1] ?? []).toEqual([]);
    // Another fix of the same head waits too, and says nothing more.
    expect(await fix({ reviewId: r.id })).toMatchObject({ output: { reason: "ci_not_run" } });
    expect(waitComments()).toHaveLength(1);
    await nothingTaken();
    // The Review page: the CI stop, and the fixes paused.
    const [item] = await githubQueue(w.scope);
    expect(item).toMatchObject({ kind: "loop", loop: { waitingOn: "owner", ci: CI_NOT_RUN, fixesPaused: true } });
  });

  it("the answered and ci scopes wait the same way", async () => {
    await setup();
    await repoHasCi();
    const r = await review(findingsMessage([minor(), human()]));
    await keepCi("not_run");
    const [q] = await insertGhQuestions(w.space, [{ fullName: REPO, prNumber: 1, reviewRunId: r.id, findingIndex: 1, state: "answered", answer: JSON.stringify([{ author: "owner", body: "Yes." }]), answeredAt: w.clock.now }]);
    const answered = await fix({ reviewId: r.id, findings: "answered", headSha: HEAD, questionIds: [q!.id] });
    expect(answered).toMatchObject({ output: { state: "skipped", reason: "ci_not_run" } });
    // The answer stays answered, put back to fire again (held by the trigger until CI runs).
    expect((await listGhQuestions(w.space, { fullName: REPO, prNumber: 1 }))[0]).toMatchObject({ state: "answered", answeredAt: w.clock.now });
    expect(await fix({ reviewId: r.id, findings: "ci", headSha: HEAD })).toMatchObject({ output: { state: "skipped", reason: "ci_not_run" } });
    await nothingTaken();
    expect(waitComments()).toHaveLength(1);
  });

  it("not gated by CI: polvo's sandbox checks the fix, so it goes on; so does the small fix", async () => {
    await setup();
    await repoHasCi();
    const r = await review(findingsMessage([minor()]));
    await keepCi("not_run");
    expect(await fix({ reviewId: r.id, checksMode: "sandbox" })).toMatchObject({ output: { state: "fixed" } });
    expect(w.sandbox.calls.length).toBeGreaterThan(0);
    expect(await fix({ reviewId: r.id, findings: "minor", landFixes: "never" })).toMatchObject({ output: { state: "fixed" } });
    expect(waitComments()).toHaveLength(0);
  });

  // The fix starts right after the review, possibly before the CI watch read the new head.
  it("the watch has not read the head yet: the fix reads CI itself, waits, and keeps it as the watch would", async () => {
    await setup();
    await repoHasCi();
    const r = await review(findingsMessage([minor()]));
    setRuns([notStarted()]);
    expect((await pr())!.ciSha).toBeNull();
    expect(await fix({ reviewId: r.id })).toMatchObject({ output: { state: "skipped", reason: "ci_not_run" } });
    const row = (await pr())!;
    expect(row).toMatchObject({ ciSha: HEAD, ciState: "not_run" });
    expect(row.ciNextAt!.getTime() - row.ciCheckedAt!.getTime()).toBe(CI_UNREADABLE_RETRY_MS);
    await nothingTaken();
    // Still pending when the watch last read it: read again, and a real run goes on.
    await keepCi("pending");
    setRuns([{ id: 78, head_sha: HEAD, status: "in_progress" }]);
    expect(await fix({ reviewId: r.id })).toMatchObject({ output: { state: "fixed" } });
  });

  it("resume: CI turns green on the same head, the waiting fix fires once and lands; polling again fires nothing", async () => {
    await setup();
    await repoHasCi();
    const r = await review(findingsMessage([minor()]));
    setRuns([notStarted()]);
    const waited = await fix({ reviewId: r.id });
    const t = trigger();
    await t.poll();
    expect(t.of("ci_resumed")).toHaveLength(0);
    // Paid up and re-run: green at the watch's next read.
    setRuns([green()]);
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    const resumed = t.of("ci_resumed");
    expect(resumed).toEqual([
      expect.objectContaining({ key: `${REPO}#1@${HEAD}:resume:${(waited as { output: GithubFixNodeOutput }).output.fixId}`, overlap: "allow" }),
    ]);
    expect(resumed[0]!.payload).toMatchObject({ event: "ci_resumed", headSha: HEAD, reviewId: r.id });
    // No second review of the head, and no CI fix.
    expect(t.of("ci_failed")).toHaveLength(0);
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    await trigger().poll(); // another automation, a restart
    expect(t.of("ci_resumed")).toHaveLength(1);
    // "Fix what the review found, now CI runs": CI on the head is green, so it goes.
    const out = await fix({ reviewId: resumed[0]!.payload.reviewId, headSha: HEAD });
    expect(out).toMatchObject({ output: { state: "fixed" } });
    expect(w.workspaces.published).toEqual([expect.objectContaining({ mode: "land", expectHeadSha: HEAD })]);
  });

  it("resume: CI turns red instead, the normal CI fix fires once and the waiting fix does not", async () => {
    await setup();
    w.gh.state.tokens[TOKEN]!.permissions = { actions: "read" };
    await repoHasCi();
    const r = await review(findingsMessage([minor()]));
    setRuns([notStarted()]);
    await fix({ reviewId: r.id });
    const t = trigger();
    setRuns([red()]);
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(t.of("ci_failed")).toHaveLength(1);
    expect(t.of("ci_failed")[0]!.payload).toMatchObject({ headSha: HEAD, reviewId: r.id });
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(t.of("ci_failed")).toHaveLength(1);
    expect(t.of("ci_resumed")).toHaveLength(0);
  });

  it("an automation installed before ci_resumed: the fix waits, nothing is fired that it would not route", async () => {
    await setup();
    await repoHasCi();
    const r = await review(findingsMessage([minor()]));
    setRuns([notStarted()]);
    await fix({ reviewId: r.id });
    const t = trigger({ events: ["opened", "new_commit", "ready_for_review", "answered", "ci_failed", "base_sync"] });
    setRuns([green()]);
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(t.of("ci_resumed")).toHaveLength(0);
  });

  it("answers whose fix waited are held while CI has not run, and fire once it has", async () => {
    await setup();
    await repoHasCi();
    const r = await review(findingsMessage([human()]));
    const [q] = await insertGhQuestions(w.space, [{ fullName: REPO, prNumber: 1, reviewRunId: r.id, findingIndex: 0, state: "answered", answer: JSON.stringify([{ author: "owner", body: "Yes." }]), answeredAt: w.clock.now }]);
    setRuns([notStarted()]);
    const t = trigger({ debounceMinutes: 3 });
    later(4 * 60_000);
    await t.poll();
    const first = t.of("answered");
    expect(first).toHaveLength(1);
    expect(await fix({ reviewId: r.id, findings: "answered", headSha: HEAD, questionIds: [q!.id] })).toMatchObject({ output: { reason: "ci_not_run" } });
    // Put back, but held: no firing at every debounce while CI has not run.
    for (let i = 0; i < 3; i++) {
      later(4 * 60_000);
      await t.poll();
    }
    expect(t.of("answered")).toHaveLength(1);
    setRuns([green()]);
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll(); // the watch reads it green
    await t.poll(); // the answers go
    expect(t.of("answered")).toHaveLength(2);
    expect(t.of("answered")[1]!.payload).toMatchObject({ questionIds: [q!.id], reviewId: r.id });
  });

  it("the base sync waits the same way, and goes again once CI ran green", async () => {
    await setup({ state: "behind" });
    await repoHasCi();
    await keepCi("not_run");
    const out = await run<GithubSyncNodeOutput>(syncCtx());
    expect(out).toMatchObject({ output: { state: "skipped", reason: "ci_not_run" } });
    expect(summary(out)).toBe(CI_PAUSED_TEXT);
    expect(w.gh.state.writes.filter((x) => x.path.endsWith("/update-branch"))).toHaveLength(0);
    expect(edits()).toHaveLength(0);
    expect((await pr())!.syncs).toBe(0);
    // Polvo's sandbox mode: the sync goes on.
    expect(await run<GithubSyncNodeOutput>(syncCtx({ checksMode: "sandbox" }))).toMatchObject({ output: { state: "fixed" } });
  });

  it("resume of a waiting sync: base_sync once, with the base GitHub has now", async () => {
    await setup({ state: "behind" });
    await repoHasCi();
    await keepCi("not_run");
    await setGhPrCi(w.space, REPO, 1, HEAD, { ciNextAt: w.clock.now });
    const waited = await run<GithubSyncNodeOutput>(syncCtx());
    const syncId = (waited as { output: GithubSyncNodeOutput }).output.syncId;
    const t = trigger();
    setRuns([green()]);
    await t.poll();
    const syncs = t.of("base_sync").filter((f) => f.key.includes(":resume:"));
    expect(syncs).toEqual([expect.objectContaining({ key: `${REPO}#1@${HEAD}:base:${BASE}:resume:${syncId}` })]);
    expect(syncs[0]!.payload).toMatchObject({ baseSha: BASE, baseState: "behind" });
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(t.of("base_sync").filter((f) => f.key.includes(":resume:"))).toHaveLength(1);
  });
  // Issue #57, review finding M1: a head whose workflow runs the token cannot read is `unknown`.
  // Where GitHub CI checks what lands, a fix or sync of it would land with nothing checked and
  // nothing seen, so it waits as on `not_run`.
  const NEEDS_ACTIONS = `${CI_PAUSED_UNREAD} ${CI_UNREADABLE}`;
  const NOT_READ = `${CI_PAUSED_UNREAD} ${CI_UNREAD}`;
  const actions = (access: "none" | "read") => {
    w.gh.state.tokens[TOKEN]!.permissions = { actions: access };
  };

  it("CI gates, the workflow runs refused: the fix waits with nothing taken, says why once; Actions: Read granted and CI green, it resumes and lands", async () => {
    await setup();
    await repoHasCi();
    const r = await review(findingsMessage([minor()]));
    actions("none");
    setRuns([green()]); // there, and unseen
    const waited = await fix({ reviewId: r.id });
    expect(waited).toMatchObject({ status: "succeeded", port: "not_fixed", output: { state: "skipped", reason: "ci_not_run" } });
    expect(summary(waited)).toBe(NEEDS_ACTIONS);
    expect(NEEDS_ACTIONS).toBe(
      "Fixes are paused until CI on this commit can be read. The GitHub token cannot read this commit's workflow runs. The review loop waits until the token has Actions: Read.",
    );
    await nothingTaken();
    // Kept as the watch keeps it, read again in 15 minutes.
    const row = (await pr())!;
    expect(row).toMatchObject({ ciSha: HEAD, ciState: "unknown", ciUnread: [{ source: "workflow runs", denied: true, needs: "actions" }] });
    expect(row.ciNextAt!.getTime() - row.ciCheckedAt!.getTime()).toBe(CI_UNREADABLE_RETRY_MS);
    // One comment with the sentence, nothing of CI that did not run; no label.
    expect(waitComments()).toHaveLength(1);
    expect(waitComments()[0]!.body).toContain(NEEDS_ACTIONS);
    expect(waitComments()[0]!.body).toContain("Once [auto-fix] can read CI on this commit, it goes on with the fix by itself.");
    expect(waitComments()[0]!.body).not.toContain(CI_NOT_RUN);
    expect(w.gh.state.repos[REPO]!.labels[1] ?? []).toEqual([]);
    // A second fix of the head (now from the stored state) waits too and says nothing more.
    const again = await fix({ reviewId: r.id });
    expect(summary(again)).toBe(NEEDS_ACTIONS);
    expect(waitComments()).toHaveLength(1);
    await nothingTaken();
    // The Review page: waiting on CI it cannot read, the fixes paused.
    expect((await githubQueue(w.scope))[0]).toMatchObject({ kind: "loop", loop: { waitingOn: "ci", ci: CI_UNREADABLE, fixesPaused: true } });
    // Still refused at the next read: nothing fires.
    const t = trigger();
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(t.of("ci_resumed")).toHaveLength(0);
    // The owner grants Actions: Read: the head is read green, the waiting fix fires once and lands.
    actions("read");
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    const resumed = t.of("ci_resumed");
    expect(resumed).toEqual([
      expect.objectContaining({ key: `${REPO}#1@${HEAD}:resume:${(again as { output: GithubFixNodeOutput }).output.fixId}`, overlap: "allow" }),
    ]);
    expect(resumed[0]!.payload).toMatchObject({ event: "ci_resumed", headSha: HEAD, reviewId: r.id });
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(t.of("ci_resumed")).toHaveLength(1);
    expect(t.of("ci_failed")).toHaveLength(0);
    expect(await fix({ reviewId: resumed[0]!.payload.reviewId, headSha: HEAD })).toMatchObject({ output: { state: "fixed" } });
    expect(w.workspaces.published).toEqual([expect.objectContaining({ mode: "land", expectHeadSha: HEAD })]);
    expect((await githubQueue(w.scope))[0]?.loop?.fixesPaused ?? false).toBe(false);
  });

  it("the runs unread with no permission named (403 without the header, 404, a stored row): the fix waits and names none", async () => {
    await setup();
    await repoHasCi();
    const r = await review(findingsMessage([minor()]));
    setRuns([green()]);
    // SSO or an IP allow list: GitHub refuses without saying which permission.
    w.gh.state.failNext.push({ prefix: `/repos/${REPO}/actions/runs`, status: 403, count: 1 });
    const out = await fix({ reviewId: r.id });
    expect(out).toMatchObject({ output: { state: "skipped", reason: "ci_not_run" } });
    expect(summary(out)).toBe(NOT_READ);
    expect(NOT_READ).toBe(
      "Fixes are paused until CI on this commit can be read. [auto-fix] could not read this commit's workflow runs. Check the bot token's access to this repository and its Actions permission. It reads again in 15 minutes.",
    );
    expect((await pr())!.ciUnread).toEqual([{ source: "workflow runs", denied: true }]);
    expect(waitComments()[0]!.body).toContain(NOT_READ);
    expect(waitComments()[0]!.body).not.toContain("Actions: Read");
    // A 404 read by the fix itself (the watch last read the head pending).
    await keepCi("pending");
    w.gh.state.failNext.push({ prefix: `/repos/${REPO}/actions/runs`, status: 404, count: 1 });
    expect(summary(await fix({ reviewId: r.id }))).toBe(NOT_READ);
    expect((await pr())!.ciUnread).toEqual([{ source: "workflow runs", denied: false }]);
    // What the watch stored before the proof was kept.
    await setGhPrCi(w.space, REPO, 1, HEAD, { ciSha: HEAD, ciState: "unknown", ciUnread: [{ source: "workflow runs", denied: true }] });
    expect(summary(await fix({ reviewId: r.id }))).toBe(NOT_READ);
    await nothingTaken();
    expect(waitComments()).toHaveLength(1);
  });

  it("the runs unread, not gated by CI: the fix runs on the repo's own checks in the sandbox", async () => {
    await setup();
    const r = await review(findingsMessage([minor()]));
    actions("none");
    await keepCi("unknown");
    // The repo's CI was never seen (the token never read a run): the sandbox checks the fix.
    expect(await fix({ reviewId: r.id })).toMatchObject({ output: { state: "fixed" } });
    expect(w.sandbox.calls.length).toBeGreaterThan(0);
    // Seen, but the automation checks in the sandbox, or lands nothing.
    await repoHasCi();
    const calls = w.sandbox.calls.length;
    expect(await fix({ reviewId: r.id, checksMode: "sandbox" })).toMatchObject({ output: { state: "fixed" } });
    expect(w.sandbox.calls.length).toBeGreaterThan(calls);
    expect(waitComments()).toHaveLength(0);
  });

  it("the runs unread, then read red: the normal CI fix fires once and the waiting fix does not", async () => {
    await setup();
    await repoHasCi();
    const r = await review(findingsMessage([minor()]));
    actions("none");
    setRuns([red()]);
    expect(await fix({ reviewId: r.id })).toMatchObject({ output: { reason: "ci_not_run" } });
    const t = trigger();
    actions("read");
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(t.of("ci_failed")).toHaveLength(1);
    expect(t.of("ci_failed")[0]!.payload).toMatchObject({ headSha: HEAD, reviewId: r.id });
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(t.of("ci_failed")).toHaveLength(1);
    expect(t.of("ci_resumed")).toHaveLength(0);
  });

  it("answers whose fix waited are held while the runs cannot be read, and fire once they can", async () => {
    await setup();
    await repoHasCi();
    const r = await review(findingsMessage([human()]));
    const [q] = await insertGhQuestions(w.space, [{ fullName: REPO, prNumber: 1, reviewRunId: r.id, findingIndex: 0, state: "answered", answer: JSON.stringify([{ author: "owner", body: "Yes." }]), answeredAt: w.clock.now }]);
    actions("none");
    setRuns([green()]);
    const t = trigger({ debounceMinutes: 3 });
    later(4 * 60_000);
    await t.poll();
    expect(t.of("answered")).toHaveLength(1);
    expect(await fix({ reviewId: r.id, findings: "answered", headSha: HEAD, questionIds: [q!.id] })).toMatchObject({ output: { reason: "ci_not_run" } });
    for (let i = 0; i < 3; i++) {
      later(4 * 60_000);
      await t.poll();
    }
    expect(t.of("answered")).toHaveLength(1);
    actions("read");
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll(); // the watch reads it green
    await t.poll(); // the answers go
    expect(t.of("answered")).toHaveLength(2);
    expect(t.of("answered")[1]!.payload).toMatchObject({ questionIds: [q!.id], reviewId: r.id });
  });

  it("the base sync waits the same way on runs it cannot read: nothing pushed; read green, base_sync fires once", async () => {
    await setup({ state: "behind" });
    await repoHasCi();
    actions("none");
    setRuns([green()]);
    const waited = await run<GithubSyncNodeOutput>(syncCtx());
    expect(waited).toMatchObject({ output: { state: "skipped", reason: "ci_not_run" } });
    expect(summary(waited)).toBe(NEEDS_ACTIONS);
    expect(w.gh.state.writes.filter((x) => x.path.endsWith("/update-branch"))).toHaveLength(0);
    expect(edits()).toHaveLength(0);
    expect(w.workspaces.published).toHaveLength(0);
    expect((await pr())!.syncs).toBe(0);
    expect((await githubQueue(w.scope))[0]).toMatchObject({ kind: "loop", loop: { waitingOn: "ci", fixesPaused: true } });
    const syncId = (waited as { output: GithubSyncNodeOutput }).output.syncId;
    const t = trigger();
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(t.of("base_sync").filter((f) => f.key.includes(":resume:"))).toHaveLength(0);
    actions("read");
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    const syncs = t.of("base_sync").filter((f) => f.key.includes(":resume:"));
    expect(syncs).toEqual([expect.objectContaining({ key: `${REPO}#1@${HEAD}:base:${BASE}:resume:${syncId}` })]);
    later(CI_UNREADABLE_RETRY_MS);
    await t.poll();
    expect(t.of("base_sync").filter((f) => f.key.includes(":resume:"))).toHaveLength(1);
    // Not gated: the sync goes on.
    await keepCi("unknown");
    expect(await run<GithubSyncNodeOutput>(syncCtx({ checksMode: "sandbox" }))).toMatchObject({ output: { state: "fixed" } });
  });
});
