// github-autofix design §2.2, §2.4 (loop limits), §2.6: "Review and fix issues" lands a checked fix
// on the pull request's own branch only when the bot opened that PR from a branch Polvo's server
// named and every check is green; everywhere else it stays a stacked PR or is refused. The landed
// head gets one verifying review; the loop stops at `fixPrsPerPr` rounds and at `reviewsPerPr`.
// The fake workspaces' `publishFix` stands in for the engine's (whose own guards are tested in
// `packages/engine/test/runs/publish-fix.test.ts`) and pushes through the fake GitHub's `receive`,
// which records every ref update: after each test, none may have been forced.
import { randomUUID } from "node:crypto";

import { createAgent, createSession, updateSession } from "@polvo/db";
import { getGhRun, saveGhIdentity, seeGhPr, setGhPrCi, type GhRun } from "@polvo/db/github";
import type { ManagedWorkspaceService, NodeResult, NodeRunContext, NodeType } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import { githubPullRequestTriggerConfig, type GithubFixNodeOutput } from "@polvo/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { isOwnBranch } from "../src/deliver.js";
import { buildNodes } from "../src/nodes.js";
import { finishReview, ledgerOf, startReview, type ReviewRequest } from "../src/review.js";
import { buildTools } from "../src/tools.js";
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
  TOKEN,
  world,
  type TestDb,
  type World,
} from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const AUTOMATION = "88888888-8888-4888-8888-888888888888";
const OWN = "polvo/chat-tabs";
type Out = NodeResult<GithubFixNodeOutput>;

const v2 = (findings: unknown[]) =>
  `I read the change.\n\n\`\`\`polvo-findings\n${JSON.stringify({ version: 2, summary: "Read it.", findings })}\n\`\`\``;
const major = (o: Record<string, unknown> = {}) =>
  minor({ severity: "major", category: "bug", title: "Off by one", decision: "Chose < over <= because the loop is 0-based.", ...o });

describe.skipIf(!available)("landing a fix (github-autofix §2.2)", () => {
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
    // Never a forced push, in any test here.
    if (w) expect(w.gh.state.refUpdates.filter((u) => u.forced)).toEqual([]);
    await w?.close();
  });

  /**
   * PR #1 at head `a`, reviewed. `own`: opened by the bot's account (by id). `ref`: its head branch.
   * `fork`: from another repository.
   */
  async function setup(o: { own?: boolean; recorded?: boolean; ref?: string; fork?: boolean; rubric?: "standard" | "autonomous"; findings?: string } = {}): Promise<GhRun> {
    w = await world(db);
    errorAfterPush = null;
    const ref = o.ref ?? OWN;
    w.gh.pull(REPO, {
      number: 1,
      sha: sha("a"),
      user: o.own === false ? { login: "dev", id: 7 } : { login: BOT.login, id: BOT.id },
      head: { ref, sha: sha("a"), repo: { full_name: o.fork ? "stranger/app" : REPO } },
      files: [{ filename: "src/a.ts", patch: PATCH }],
    });
    await saveGhIdentity(w.space, { userId: BOT.id, login: BOT.login, avatarUrl: null, tokenKind: "fine_grained", expiresAt: null, scopes: [], status: "ok", message: null, checkedAt: new Date() });
    if (o.own !== false && o.recorded !== false) await recordPolvoPr(w, 1);
    wirePublish();
    w.fakes.runs.respond(() => null);
    const tools = buildTools(() => w.scope);
    nodes = new Map(buildNodes(() => w.scope, new Map(tools.map((t) => [t.name, t]))).map((n) => [n.type, n]));
    return review(sha("a"), { rubric: o.rubric ?? "standard" }, o.findings ?? findingsMessage([minor()]));
  }

  /** A review of PR #1 at `head`; the run ends with `summary`. */
  async function review(head: string, o: Partial<ReviewRequest>, summary: string): Promise<GhRun> {
    const automationRunId = randomUUID();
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
      ...o,
    });
    if (started.kind === "done") return started.row;
    w.fakes.runs.finish(started.row.runId!, { summary });
    return (await finishReview(w.scope, w.fakes.services, started.row.id, o.rubric ?? "standard")).row;
  }

  /**
   * Set: the landing push throws `error`. By default after the remote took the commit `sha`;
   * `reached: false`, before. `lag`: the pull request still reports the head it had (GitHub updates
   * it some time after a push). `readFails`: the next read of a branch fails.
   */
  let errorAfterPush: { error: Error; sha?: string; reached?: boolean; lag?: boolean; readFails?: boolean } | null = null;

  /** The engine's publishFix in small: a moved head is refused; the push goes through `receive`. */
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
      const commit = { sha: errorAfterPush?.sha ?? out.pushedSha, message, parents: [q.expectHeadSha], authorId: BOT.id, committerId: BOT.id };
      if (q.mode === "land") {
        if (errorAfterPush) {
          if (errorAfterPush.reached !== false) {
            w.gh.receive(REPO, q.base, commit);
            if (errorAfterPush.lag) pr.head = { ...pr.head, sha: q.expectHeadSha };
          }
          if (errorAfterPush.readFails) w.gh.state.failNext.push({ prefix: `/repos/${REPO}/branches/`, status: 403, count: 1 });
          throw errorAfterPush.error;
        }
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

  /** The "Review and fix issues" fix step, landing on. */
  function ctx(config: Record<string, unknown>): NodeRunContext<unknown> {
    const automationRunId = randomUUID();
    return {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      automationRunId,
      nodeId: "fix",
      attempt: 1,
      idempotencyKey: `${automationRunId}:fix:1`,
      config: nodes.get("github.fix")!.config.parse({
        agentId: "a1",
        findings: "all",
        attempts: 2,
        landFixes: "own_prs",
        checks: ["pnpm test"],
        ...config,
      }),
      trigger: {},
      services: w.fakes.services,
      signal: new AbortController().signal,
      log: createMemoryLogger(),
    };
  }

  /** Runs the node, ending every run it waits on, until it answers. `beforeEnd` runs before each run ends. */
  async function fixAll(c: NodeRunContext<unknown>, beforeEnd?: () => void): Promise<Out> {
    const node = nodes.get("github.fix")!;
    let out = (await node.run!(c)) as Out;
    for (let i = 0; out.status === "waiting" && i < 10; i++) {
      beforeEnd?.();
      w.fakes.runs.finish(out.wait.ref, { summary: "Done.", costMicrousd: 100_000 });
      out = (await node.resume!(c, out.wait)) as Out;
    }
    return out;
  }

  /** The sandbox: `pnpm test` passes on the fix unless `fix` says no; on the head unless `head` says no. */
  function checks(o: { head?: boolean; fix?: boolean } = {}) {
    w.sandbox.onExec((_s, q) => {
      const ok = q.command !== "pnpm test" || (q.rev === sha("a") ? o.head !== false : o.fix !== false);
      return { exitCode: ok ? 0 : 1, timedOut: false, output: ok ? "ok" : "failed", durationMs: 1000 };
    });
  }

  const ledger = (id: string) => getGhRun(w.space, id);
  const fixId = (o: Out) => (o as { output: GithubFixNodeOutput }).output.fixId;
  const landed = () => w.workspaces.published.filter((p) => p.mode === "land");
  const prHead = () => w.gh.state.repos[REPO]!.pulls.find((p) => p.number === 1)!.head.sha;
  /** Ref updates on the PR's own branch. */
  const ownUpdates = (ref = OWN) => w.gh.state.refUpdates.filter((u) => u.ref === `refs/heads/${ref}`);

  // ── negative cases first ──────────────────────────────────────────────────────────────────

  it("a person's pull request, even on a polvo/* branch, gets a stacked PR; its branch is never pushed to", async () => {
    const r = await setup({ own: false });
    checks();
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ port: "fixed", output: { state: "fixed" } });
    expect(landed()).toHaveLength(0);
    expect(w.workspaces.published[0]).toMatchObject({ base: OWN, expectHeadSha: sha("a") });
    expect(w.workspaces.published[0]!.mode).toBeUndefined();
    expect(w.gh.openedPulls(REPO)).toHaveLength(1);
    expect(ownUpdates()).toEqual([]);
    expect(prHead()).toBe(sha("a"));
    expect(await ledger(fixId(out))).toMatchObject({ delivered: "stacked" });
  });

  // Review m5: the token's account opening it is not enough; Polvo's own flow must have.
  it("a pull request the token's owner opened by hand, not through Polvo, gets a stacked PR", async () => {
    const r = await setup({ recorded: false });
    checks();
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ port: "fixed", output: { state: "fixed" } });
    expect(landed()).toHaveLength(0);
    expect(w.workspaces.published[0]!.mode).toBeUndefined();
    expect(ownUpdates()).toEqual([]);
    expect(await ledger(fixId(out))).toMatchObject({ delivered: "stacked" });
  });

  it("the bot's pull request on a branch Polvo's server did not name gets a stacked PR", async () => {
    for (const [i, ref] of ["feature-1", "polvo/Chat_Tabs", "agentfix", "release/polvo-x", `polvo/${"a".repeat(60)}`].entries()) {
      if (i) await w.close();
      const r = await setup({ ref });
      checks();
      expect(await fixAll(ctx({ reviewId: r.id }))).toMatchObject({ output: { state: "fixed" } });
      expect(landed()).toHaveLength(0);
      expect(ownUpdates(ref)).toEqual([]);
      expect(w.gh.openedPulls(REPO)).toHaveLength(1);
    }
    expect(isOwnBranch("agent/x-1")).toBe(true);
    expect(isOwnBranch(OWN)).toBe(true);
  });

  it("never lands with landFixes off, with the small preset, without checks, or with a check red", async () => {
    const cases: [string, Record<string, unknown>, Parameters<typeof checks>[0] | null, string][] = [
      ["landFixes never", { landFixes: "never" }, {}, "stacked"],
      ["small fix", { findings: "minor" }, {}, "stacked"],
      ["no checks declared", { checks: [] }, null, "draft"],
      ["red before and after", {}, { head: false, fix: false }, "stacked"],
      ["broken by the fix", {}, { fix: false }, "draft"],
    ];
    for (const [i, [name, config, said, delivered]] of cases.entries()) {
      if (i) await w.close();
      const r = await setup();
      if (said) checks(said);
      const out = await fixAll(ctx({ reviewId: r.id, ...config }));
      expect({ name, landed: landed().length, own: ownUpdates().length }).toEqual({ name, landed: 0, own: 0 });
      expect({ name, delivered: (await ledger(fixId(out)))!.delivered }).toEqual({ name, delivered });
      expect(prHead()).toBe(sha("a"));
    }
  });

  it("in development mode (no checks can run) it opens a draft, never lands", async () => {
    const r = await setup();
    w.sandbox.setAvailable("isolation is none");
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ output: { state: "fixed" } });
    expect(landed()).toHaveLength(0);
    expect(await ledger(fixId(out))).toMatchObject({ delivered: "draft" });
  });

  it("a fork is never fixed, let alone landed", async () => {
    const r = await setup({ fork: true });
    checks();
    expect(await fixAll(ctx({ reviewId: r.id }))).toMatchObject({ output: { state: "skipped", reason: "fork" } });
    expect(w.workspaces.published).toHaveLength(0);
    expect(w.gh.state.refUpdates).toEqual([]);
  });

  it("a head that became the default or protected during the run gets a fix PR into it, never a push", async () => {
    for (const [i, [become, words]] of ([
      [() => void (w.gh.state.repos[REPO]!.protectedBranches = [OWN]), "a protected branch"],
      [() => void (w.gh.state.repos[REPO]!.default_branch = OWN), "the default branch"],
    ] as const).entries()) {
      if (i) await w.close();
      const r = await setup();
      checks();
      const out = await fixAll(ctx({ reviewId: r.id }), become);
      expect(out).toMatchObject({ port: "fixed", output: { state: "fixed" } });
      expect((out as { summary: string }).summary).toContain(`into ${OWN}, ${words}`);
      expect(landed()).toHaveLength(0);
      expect(ownUpdates()).toEqual([]);
      expect(w.gh.openedPulls(REPO)).toEqual([expect.objectContaining({ body: expect.objectContaining({ base: OWN }) })]);
    }
  });

  // ── a protected or integration head: a fix PR into it (#226, owner decision) ────────────────

  /** The one fix PR opened: the POST's body. */
  const fixPr = () => {
    const opened = w.gh.openedPulls(REPO);
    expect(opened).toHaveLength(1);
    return opened[0]!.body as { head: string; base: string; body: string; draft?: boolean };
  };
  const fixPrNumber = () => w.gh.state.repos[REPO]!.pulls.find((p) => p.number !== 1)!.number;

  it("a release PR whose head is the default, a protected or a version branch gets a fix PR into that head and a comment linking it", async () => {
    const cases: [string, string, () => void, Record<string, unknown>][] = [
      ["default", "v0.5.0", () => void (w.gh.state.repos[REPO]!.default_branch = "v0.5.0"), { landFixes: "same_repo" }],
      ["protected", "release-x", () => void (w.gh.state.repos[REPO]!.protectedBranches = ["release-x"]), { landFixes: "same_repo" }],
      ["version", "v1.2.3", () => {}, { landFixes: "same_repo" }],
      ["version, own_prs", "v0.5.0", () => {}, {}],
      ["default, small preset", "v0.5.0", () => void (w.gh.state.repos[REPO]!.default_branch = "v0.5.0"), { findings: "minor", landFixes: "never" }],
    ];
    for (const [i, [name, ref, hold, config]] of cases.entries()) {
      if (i) await w.close();
      const r = await setup({ own: false, ref });
      hold();
      checks();
      const out = await fixAll(ctx({ reviewId: r.id, ...config }));
      expect({ name, out }).toMatchObject({ name, out: { port: "fixed", output: { state: "fixed" } } });
      // Nothing pushed onto the head: one fix branch, one PR into the head.
      expect({ name, landed: landed().length, own: ownUpdates(ref).length }).toEqual({ name, landed: 0, own: 0 });
      expect(w.workspaces.published).toEqual([expect.objectContaining({ base: ref, expectHeadSha: sha("a") })]);
      const pr = fixPr();
      expect({ name, base: pr.base, draft: pr.draft ?? false }).toEqual({ name, base: ref, draft: false });
      expect(pr.head).toMatch(/^(agent|polvo)\/fix-1-/);
      expect(pr.body).toContain("#1");
      // The release PR: one comment with the findings and the fix PR, and no stop.
      const said = comments().filter((k) => k.body.includes("<!-- polvo:fix run="));
      expect(said).toHaveLength(1);
      expect(said[0]!.body).toContain(`#${fixPrNumber()}`);
      expect(said[0]!.body).toContain(`\`${ref}\``);
      expect(said[0]!.body).toContain("Typo");
      expect(comments().filter((k) => /<!-- polvo:stopped run=/.test(k.body))).toEqual([]);
      expect(w.gh.state.repos[REPO]!.labels[1] ?? []).not.toContain("needs-human");
      expect(prHead()).toBe(sha("a"));
      const row = (await ledger(fixId(out)))!;
      expect({ name, delivered: row.delivered, fixPrUrl: row.fixPrUrl !== null }).toEqual({ name, delivered: "stacked", fixPrUrl: true });
    }
  });

  it("a protected head with GitHub CI as the gate gets a fix PR that is not a draft, so CI runs on it", async () => {
    const r = await setup({ own: false, ref: "v0.5.0" });
    w.gh.state.repos[REPO]!.default_branch = "v0.5.0";
    await repoHasCi();
    const out = await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo" }));
    expect(out).toMatchObject({ port: "fixed", output: { state: "fixed" } });
    expect(w.sandbox.calls).toHaveLength(0);
    expect(fixPr()).toMatchObject({ base: "v0.5.0" });
    expect(fixPr().draft ?? false).toBe(false);
    expect(fixPr().body).toContain("[auto-fix] ran no checks of its own: GitHub CI on the pull request decides.");
    expect(ownUpdates("v0.5.0")).toEqual([]);
  });

  it("a landing push GitHub refuses as protected goes out as a fix PR into the head instead of a stop", async () => {
    const r = await setup();
    checks();
    const refusal = (text: string) =>
      Object.assign(new Error(`git push failed (exit 1): ${text}`), { code: "refused", detail: { reason: "git" } });
    errorAfterPush = { error: refusal("GH013: Repository rule violations found for refs/heads/polvo/chat-tabs. | refs/heads/polvo/chat-tabs [remote rejected] (push declined due to repository rule violations)"), reached: false };
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ port: "fixed", output: { state: "fixed" } });
    expect((out as { summary: string }).summary).toContain(`into ${OWN}, a protected branch`);
    expect(ownUpdates()).toEqual([]);
    expect(fixPr()).toMatchObject({ base: OWN });
    expect(comments().filter((k) => /<!-- polvo:stopped run=/.test(k.body))).toEqual([]);
    expect(comments().find((k) => k.body.includes("<!-- polvo:fix run="))!.body).toContain(`#${fixPrNumber()}`);
  });

  it("a landing push refused for another reason still stops, as before", async () => {
    const r = await setup();
    checks();
    errorAfterPush = {
      error: Object.assign(new Error("git push failed (exit 1): refs/heads/polvo/chat-tabs [remote rejected] (pre-receive hook declined)"), { code: "refused", detail: { reason: "git" } }),
      reached: false,
    };
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ output: { state: "escalated", reason: "fix_refused" } });
    expect(w.gh.openedPulls(REPO)).toEqual([]);
  });

  it("a moved head throws the fix away, whether the PR says so or the push does", async () => {
    let r = await setup();
    checks();
    const out = await fixAll(ctx({ reviewId: r.id }), () => void w.gh.pull(REPO, { number: 1, sha: sha("b"), head: { ref: OWN, sha: sha("b"), repo: { full_name: REPO } } }));
    expect(out).toMatchObject({ output: { state: "skipped", reason: "stale_head" } });
    expect(w.workspaces.published).toHaveLength(0);
    await w.close();

    // GitHub's API still says `a` at the re-pin, but the branch moved by the time of the push.
    r = await setup();
    checks();
    const ws = w.workspaces;
    const publish = ws.publishFix.bind(ws);
    ws.publishFix = (space, q) => publish(space, { ...q, expectHeadSha: sha("f") });
    expect(await fixAll(ctx({ reviewId: r.id }))).toMatchObject({ output: { state: "skipped", reason: "stale_head" } });
    expect(ownUpdates()).toEqual([]);
    expect(prHead()).toBe(sha("a"));
  });

  it("a fix that touches CI or hook files is refused, and nothing is pushed", async () => {
    const r = await setup();
    checks();
    w.workspaces.refuseNext(
      Object.assign(new Error("The fix changes CI, hook or package-manager configuration: .github/workflows/ci.yml."), {
        code: "refused",
        detail: { reason: "ci_or_hooks" },
      }),
    );
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ output: { state: "escalated", reason: "fix_refused" } });
    expect(w.gh.state.refUpdates).toEqual([]);
    expect(w.gh.openedPulls()).toHaveLength(0);
    expect(prHead()).toBe(sha("a"));
  });

  // Review M3: the engine refuses to land a dependency or lockfile change; it goes out as a PR.
  it("a fix the engine will not land because it changes dependencies goes out as a stacked PR, and says why", async () => {
    const r = await setup({ rubric: "autonomous", findings: v2([minor()]) });
    checks();
    w.workspaces.refuseNext(
      Object.assign(new Error("The fix changes dependencies or a lockfile: package.json, pnpm-lock.yaml."), {
        code: "refused",
        detail: { reason: "dependencies" },
      }),
    );
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ port: "fixed", output: { state: "fixed" } });
    // The land was asked and refused; the second publish is a stacked PR into the PR's branch.
    expect(landed()).toHaveLength(0);
    expect(w.workspaces.published).toEqual([expect.objectContaining({ base: OWN, expectHeadSha: sha("a") })]);
    expect(w.workspaces.published[0]!.mode).toBeUndefined();
    expect(w.workspaces.published[0]!.body).toContain("polvo");
    expect(w.gh.openedPulls(REPO)).toHaveLength(1);
    expect(ownUpdates()).toEqual([]);
    expect(prHead()).toBe(sha("a"));
    expect(await ledger(fixId(out))).toMatchObject({ delivered: "stacked" });
    expect((out as { summary: string }).summary).toContain("It changes dependencies or a lockfile, so it was not added to the branch");
  });

  it("a fix that adds agent instructions is refused in land mode, and nothing is pushed", async () => {
    const r = await setup({ rubric: "autonomous", findings: v2([minor()]) });
    checks();
    w.workspaces.refuseNext(
      Object.assign(new Error("The fix adds or changes agent instructions or settings: AGENTS.md."), {
        code: "refused",
        detail: { reason: "agent_config" },
      }),
    );
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ output: { state: "escalated", reason: "fix_refused" } });
    expect((out as { summary: string }).summary).toContain("AGENTS.md");
    expect(w.workspaces.published).toHaveLength(0);
    expect(w.gh.state.refUpdates).toEqual([]);
    expect(w.gh.openedPulls()).toHaveLength(0);
  });

  // ── landFixes: "same_repo" ────────────────────────────────────────────────────────────────

  it("same_repo lands on a person's pull request on any branch name, and asks the engine for anyBranch", async () => {
    for (const [i, ref] of ["feature-1", "release/x", OWN].entries()) {
      if (i) await w.close();
      const r = await setup({ own: false, ref });
      checks();
      const out = await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo" }));
      expect(out).toMatchObject({ port: "fixed", output: { state: "fixed", fixPrUrl: null } });
      expect(w.workspaces.published).toEqual([
        expect.objectContaining({ mode: "land", base: ref, defaultBranch: "main", expectHeadSha: sha("a"), anyBranch: true }),
      ]);
      expect(ownUpdates(ref)).toEqual([
        { repo: REPO, ref: `refs/heads/${ref}`, before: sha("a"), after: prHead(), forced: false, applied: true },
      ]);
      expect(w.gh.openedPulls()).toHaveLength(0);
      expect(await ledger(fixId(out))).toMatchObject({ delivered: "landed" });
    }
  });

  /** The comments on PR #1 that carry a stopped-fix marker. */
  const stoppedComments = () =>
    (w.gh.state.repos[REPO]!.comments[1] ?? []).filter((k) => /<!-- polvo:stopped run=/.test(k.body ?? ""));

  it("a landed fix whose push errors afterwards is still landed: no stop comment, no needs-human, Ready to merge after the clean re-review", async () => {
    const r = await setup({ rubric: "autonomous", findings: v2([minor()]) });
    checks();
    // The commit the Fixer made is the one the remote takes; the push then fails on the way back.
    w.workspaces.commitNext({ sha: sha("c"), files: 1 });
    errorAfterPush = {
      sha: sha("c"),
      error: Object.assign(new Error("The push response was lost."), { code: "refused", detail: { reason: "network" } }),
    };
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ port: "fixed", output: { state: "fixed" } });
    expect(prHead()).not.toBe(sha("a"));
    expect(await ledger(fixId(out))).toMatchObject({ state: "fixed", delivered: "landed" });
    expect(await review(prHead(), { rubric: "autonomous" }, v2([]))).toMatchObject({ state: "posted", headSha: prHead() });
    expect(stoppedComments()).toHaveLength(0);
    expect(w.gh.state.repos[REPO]!.labels[1] ?? []).toEqual([]);
    expect((w.gh.state.repos[REPO]!.comments[1] ?? []).filter((k) => /<!-- polvo:ready run=/.test(k.body ?? ""))).toHaveLength(1);
  });

  it("a landed fix whose push errors is landed even while the pull request still reports the old head: the branch decides", async () => {
    const r = await setup({ rubric: "autonomous", findings: v2([minor()]) });
    checks();
    w.workspaces.commitNext({ sha: sha("c"), files: 1 });
    errorAfterPush = { sha: sha("c"), lag: true, error: new Error("The push timed out.") };
    const out = await fixAll(ctx({ reviewId: r.id }));
    // GitHub has not caught up: the pull request still says `a`, its branch already says `c`.
    expect(prHead()).toBe(sha("a"));
    expect(w.gh.state.repos[REPO]!.branches?.[OWN]?.sha).toBe(sha("c"));
    expect(out).toMatchObject({ port: "fixed", output: { state: "fixed" } });
    expect(await ledger(fixId(out))).toMatchObject({ state: "fixed", delivered: "landed" });
    expect(stoppedComments()).toHaveLength(0);
    expect(w.gh.state.repos[REPO]!.labels[1] ?? []).toEqual([]);
  });

  it("a landed fix whose push fails with a plain error after the remote took it is still landed", async () => {
    const r = await setup({ rubric: "autonomous", findings: v2([minor()]) });
    checks();
    w.workspaces.commitNext({ sha: sha("c"), files: 1 });
    errorAfterPush = { sha: sha("c"), error: new Error("socket hang up") };
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ port: "fixed", output: { state: "fixed" } });
    expect(prHead()).toBe(sha("c"));
    expect(await ledger(fixId(out))).toMatchObject({ state: "fixed", delivered: "landed" });
    expect(stoppedComments()).toHaveLength(0);
    expect(w.gh.state.repos[REPO]!.labels[1] ?? []).toEqual([]);
  });

  it("a landing push that fails before the remote took it, when the branch cannot be read either, stops once and asks a person", async () => {
    const r = await setup({ rubric: "autonomous", findings: v2([minor()]) });
    checks();
    w.workspaces.commitNext({ sha: sha("c"), files: 1 });
    errorAfterPush = { reached: false, readFails: true, error: new Error("socket hang up") };
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ output: { state: "failed", reason: "push_failed" } });
    // The branch was read after the push failed, and that read failed.
    expect(w.gh.state.failNext.filter((f) => f.prefix === `/repos/${REPO}/branches/`)).toEqual([expect.objectContaining({ count: 0 })]);
    expect(prHead()).toBe(sha("a"));
    expect(ownUpdates()).toEqual([]);
    expect(await ledger(fixId(out))).toMatchObject({ state: "failed", reason: "push_failed" });
    expect(stoppedComments()).toHaveLength(1);
    expect(w.gh.state.repos[REPO]!.labels[1]).toEqual(["needs-human"]);
  });

  it("same_repo still needs green checks, and opens no side PR without them: one comment says why (github-loop §2.6)", async () => {
    const cases: [string, Record<string, unknown>, Parameters<typeof checks>[0] | null, string, string][] = [
      ["no checks declared", { checks: [] }, null, "checks_failed", "No checks were declared"],
      ["red before and after", {}, { head: false, fix: false }, "checks_baseline_red", "Already failing before this fix, and still after"],
      ["broken by the fix", {}, { fix: false }, "attempts_used", "passed before this fix and failed with it"],
    ];
    for (const [i, [name, config, said, reason, words]] of cases.entries()) {
      if (i) await w.close();
      const r = await setup({ own: false, ref: "feature-1" });
      if (said) checks(said);
      const out = await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo", ...config }));
      expect({ name, landed: landed().length, own: ownUpdates("feature-1").length }).toEqual({ name, landed: 0, own: 0 });
      expect({ name, out }).toMatchObject({ name, out: { output: { state: "escalated", reason, fixPrUrl: null } } });
      expect({ name, delivered: (await ledger(fixId(out)))!.delivered }).toEqual({ name, delivered: null });
      expect({ name, published: w.workspaces.published.length, opened: w.gh.openedPulls().length }).toEqual({ name, published: 0, opened: 0 });
      // The checkout of every try is thrown away.
      expect(w.workspaces.discarded.length).toBeGreaterThan(0);
      const said2 = stoppedComments();
      expect({ name, comments: said2.length }).toEqual({ name, comments: 1 });
      expect(said2[0]!.body).toContain(words);
      expect(said2[0]!.body).toContain("Nothing was pushed. Re-run it, or push a fix.");
      expect((out as { summary: string }).summary).toContain("Nothing was pushed.");
    }
  });

  it("same_repo lands a fix when a check fails only in the sandbox and GitHub's CI is green on the head (github-loop §4.1)", async () => {
    const r = await setup({ own: false, ref: "feature-1" });
    checks({ head: false, fix: false });
    w.gh.state.repos[REPO]!.actions = [{ id: 1, head_sha: sha("a"), status: "completed", conclusion: "success" }];
    const out = await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo" }));
    expect(out).toMatchObject({ port: "fixed", output: { state: "fixed", fixPrUrl: null } });
    expect(landed()).toHaveLength(1);
    expect((out as { summary: string }).summary).toContain("only in the fixer's sandbox");
    const row = (await ledger(fixId(out)))!;
    expect(JSON.stringify(row.checks)).toContain('"verdict":"env"');
  });

  it("same_repo with CI red on the head keeps the sandbox failure a blocker", async () => {
    const r = await setup({ own: false, ref: "feature-1" });
    checks({ head: false, fix: false });
    w.gh.state.repos[REPO]!.actions = [{ id: 1, head_sha: sha("a"), status: "completed", conclusion: "failure" }];
    const out = await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo" }));
    expect(out).toMatchObject({ output: { state: "escalated", reason: "checks_baseline_red" } });
    expect(landed()).toHaveLength(0);
  });

  it("same_repo never pushes onto a protected or default branch and never fixes a fork", async () => {
    let r = await setup({ own: false, ref: "feature-1" });
    w.gh.state.repos[REPO]!.protectedBranches = ["feature-1"];
    checks();
    expect(await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo" }))).toMatchObject({ output: { state: "fixed" } });
    expect(ownUpdates("feature-1")).toEqual([]);
    await w.close();

    r = await setup({ own: false, ref: "feature-1" });
    checks();
    const out = await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo" }), () => {
      w.gh.state.repos[REPO]!.default_branch = "feature-1";
    });
    expect((out as { summary: string }).summary).toContain("into feature-1, the default branch");
    expect(ownUpdates("feature-1")).toEqual([]);
    await w.close();

    r = await setup({ own: false, ref: "feature-1", fork: true });
    checks();
    expect(await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo" }))).toMatchObject({ output: { state: "skipped", reason: "fork" } });
    expect(w.gh.state.refUpdates).toEqual([]);
  });

  it("same_repo: a moved head throws the fix away; a dependency change opens no PR either", async () => {
    let r = await setup({ own: false, ref: "feature-1" });
    checks();
    const ws = w.workspaces;
    const publish = ws.publishFix.bind(ws);
    ws.publishFix = (space, q) => publish(space, { ...q, expectHeadSha: sha("f") });
    expect(await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo" }))).toMatchObject({ output: { state: "skipped", reason: "stale_head" } });
    expect(ownUpdates("feature-1")).toEqual([]);
    await w.close();

    r = await setup({ own: false, ref: "feature-1" });
    checks();
    w.workspaces.refuseNext(
      Object.assign(new Error("The fix changes dependencies or a lockfile: package.json."), { code: "refused", detail: { reason: "dependencies" } }),
    );
    const out = await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo" }));
    expect(out).toMatchObject({ output: { state: "escalated", reason: "fix_refused", fixPrUrl: null } });
    expect(landed()).toHaveLength(0);
    expect(w.gh.openedPulls(REPO)).toHaveLength(0);
    expect(ownUpdates("feature-1")).toEqual([]);
    expect(await ledger(fixId(out))).toMatchObject({ delivered: null });
    expect(stoppedComments()).toHaveLength(1);
    expect(stoppedComments()[0]!.body).toContain("changes dependencies or a lockfile");
  });

  // ── landing ────────────────────────────────────────────────────────────────────────────────

  it("lands one fix commit on the bot's own PR as a fast-forward of the reviewed head, and says so on the PR", async () => {
    const r = await setup({ rubric: "autonomous", findings: v2([minor(), major()]) });
    checks();
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ port: "fixed", output: { state: "fixed", reason: null, fixPrUrl: null } });
    // What the plugin asked of the engine: land on the PR's own branch, pinned to the reviewed head.
    expect(w.workspaces.published).toEqual([
      expect.objectContaining({ mode: "land", base: OWN, defaultBranch: "main", expectHeadSha: sha("a") }),
    ]);
    expect(w.workspaces.published[0]!.draft).toBeUndefined();
    // What GitHub received: one update of the PR's branch, from `a`, not forced. No fix branch, no PR.
    const row = (await ledger(fixId(out)))!;
    expect(w.gh.state.refUpdates).toEqual([
      { repo: REPO, ref: `refs/heads/${OWN}`, before: sha("a"), after: prHead(), forced: false, applied: true },
    ]);
    expect(w.gh.openedPulls()).toHaveLength(0);
    expect(w.gh.state.repos[REPO]!.commits.find((c) => c.sha === prHead())).toMatchObject({ parents: [sha("a")], authorId: BOT.id });
    // The ledger, the comment on the PR (with the Decisions), the audit.
    expect(row).toMatchObject({ delivered: "landed", attempts: 1, fixPrUrl: null, state: "fixed" });
    expect((out as { summary: string }).summary).toBe(`Added fix commit ${prHead().slice(0, 12)} to ${OWN}. Its checks passed.`);
    const comment = w.gh.state.repos[REPO]!.comments[1]!.at(-1)!.body;
    expect(comment).toContain(`[auto-fix] added \`${prHead().slice(0, 12)}\` to \`${OWN}\``);
    expect(comment).toContain("**Decisions**\n- Off by one: Chose \\< over \\<= because the loop is 0-based.");
    expect(comment).toContain(`<!-- polvo:fix run=${fixId(out)} -->`);
    expect(w.fakes.audit.rows.map((x) => x.action)).toContain("github.fix.land");
    expect(w.workspaces.discarded).toHaveLength(1);
  });

  it("a fix that removes a test lands nowhere, under own_prs and same_repo (#256)", async () => {
    const removesTest = [
      "diff --git a/test/a.test.ts b/test/a.test.ts",
      "index 1111111..2222222 100644",
      "--- a/test/a.test.ts",
      "+++ b/test/a.test.ts",
      "@@ -1 +0,0 @@",
      '-it("works", () => {});',
      "",
    ].join("\n");
    for (const [i, landFixes] of (["own_prs", "same_repo"] as const).entries()) {
      if (i) await w.close();
      const r = await setup();
      checks();
      // Every try removes it: the last one stops.
      w.workspaces.patchNext({ patch: removesTest }, { patch: removesTest });
      const out = await fixAll(ctx({ reviewId: r.id, landFixes }));
      expect(out).toMatchObject({ port: "not_fixed", output: { state: "escalated", reason: "fix_refused" } });
      expect(w.workspaces.published).toHaveLength(0);
      expect(w.gh.state.refUpdates).toEqual([]);
      expect(w.gh.openedPulls()).toHaveLength(0);
      expect(prHead()).toBe(sha("a"));
      expect(await ledger(fixId(out))).toMatchObject({ attempts: 2, delivered: null });
    }
  });

  it("an agent/* branch lands too, and a check the fix repaired is named", async () => {
    const r = await setup({ ref: "agent/chat-tabs" });
    checks({ head: false });
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ output: { state: "fixed" } });
    expect(landed()).toHaveLength(1);
    expect((out as { summary: string }).summary).toContain("Its checks passed, `pnpm test` for the first time.");
    expect(ownUpdates("agent/chat-tabs")).toHaveLength(1);
  });

  it("a pull request a chat opened without a proposal is Polvo's own too: the fix lands on it", async () => {
    // Live run: a chat's pull request, which no proposal or earlier fix recorded.
    const r = await setup({ recorded: false });
    await (async () => {
      const agent = await createAgent(w.space, { name: "Chat", slug: "chat" });
      const chat = await createSession(w.space, { agentId: agent.id });
      await updateSession(w.space, chat.id, { prUrl: `${w.gh.url}/${REPO}/pull/1`, changes: "pr_open" });
    })();
    checks();
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ output: { state: "fixed", fixPrUrl: null } });
    expect(landed()).toHaveLength(1);
    expect(await ledger(fixId(out))).toMatchObject({ delivered: "landed" });
  });

  it("records the findings a fix acted on, and the PR's history marks only those as fixed", async () => {
    const r = await setup({ rubric: "autonomous", findings: v2([minor({ title: "Typo" }), major({ title: "Off by one" })]) });
    checks();
    const out = await fixAll(ctx({ reviewId: r.id, findings: "minor", landFixes: "never" }));
    expect(out).toMatchObject({ output: { state: "fixed" } });
    expect((await ledger(fixId(out)))!.findings).toMatchObject({ version: 2, findings: [expect.objectContaining({ title: "Typo" })] });
    const lines = await ledgerOf(w.scope, { fullName: REPO, prNumber: 1, headSha: sha("b") });
    expect(lines.map((l) => [l.title, l.status])).toEqual([
      ["Typo", "fixed"],
      ["Off by one", "decided"],
    ]);
  });

  // ── the loop ───────────────────────────────────────────────────────────────────────────────

  it("the landed head fires the trigger once and gets exactly one verifying review, counted against the cap", async () => {
    const r = await setup({ rubric: "autonomous", findings: v2([minor()]) });
    checks();
    await fixAll(ctx({ reviewId: r.id }));
    const head = prHead();
    expect(head).not.toBe(sha("a"));

    // The poll fires the landed head, once.
    const fired: string[] = [];
    const tctx = {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      config: githubPullRequestTriggerConfig.parse({ repo: REPO, debounceMinutes: 1 }),
      services: w.fakes.services,
      fire: (e: { key: string }) => {
        fired.push(e.key);
        return Promise.resolve();
      },
    };
    const armed = { fired: new Map<number, string>(), ticks: 0 };
    await pollOnce(w.scope, tctx, armed, { overdueBy: 0 });
    w.clock.now = new Date(w.clock.now.getTime() + 120_000);
    await pollOnce(w.scope, tctx, armed, { overdueBy: 0 });
    await pollOnce(w.scope, tctx, armed, { overdueBy: 0 });
    expect(fired).toEqual([`${REPO}#1@${head}`]);

    // The standard rubric still calls it polvo's own; the autonomous one reviews it, once.
    expect(await review(head, {}, findingsMessage([]))).toMatchObject({ state: "skipped", reason: "own_commit" });
    expect(await review(head, { rubric: "autonomous" }, v2([]))).toMatchObject({ state: "posted", headSha: head });
    expect(await review(head, { rubric: "autonomous" }, v2([]))).toMatchObject({ state: "skipped", reason: "duplicate" });
    expect(w.gh.reviews(REPO)).toHaveLength(2); // the first review and the verifying one
  });

  it("the verifying review stops at the per-PR review cap", async () => {
    const r = await setup({ rubric: "autonomous", findings: v2([minor()]) });
    checks();
    await fixAll(ctx({ reviewId: r.id }));
    expect(await review(prHead(), { rubric: "autonomous", reviewsPerPr: 1 }, v2([]))).toMatchObject({ state: "skipped", reason: "pr_cap" });
    expect(w.gh.reviews(REPO)).toHaveLength(1);
  });

  it("a stacked fix PR merged by hand is still polvo's own head: no review, no trigger", async () => {
    const r = await setup({ own: false, rubric: "autonomous", findings: v2([minor()]) });
    checks();
    await fixAll(ctx({ reviewId: r.id }));
    const fixPr = w.gh.state.repos[REPO]!.pulls.find((p) => p.number === 2)!;
    w.gh.pull(REPO, { number: 1, sha: fixPr.head.sha, head: { ref: OWN, sha: fixPr.head.sha, repo: { full_name: REPO } } });
    expect(await review(fixPr.head.sha, { rubric: "autonomous" }, v2([]))).toMatchObject({ state: "skipped", reason: "own_commit" });
  });

  it("stops at fixPrsPerPr rounds and says what is left, once", async () => {
    const r = await setup();
    checks();
    expect(await fixAll(ctx({ reviewId: r.id, fixPrsPerPr: 1, landFixes: "never" }))).toMatchObject({ output: { state: "fixed" } });
    const second = await fixAll(ctx({ reviewId: r.id, fixPrsPerPr: 1, landFixes: "never" }));
    expect(second).toMatchObject({ port: "not_fixed", output: { state: "skipped", reason: "rounds_used" } });
    expect((second as { summary: string }).summary).toBe("This pull request used its 1 fix round with 1 finding left.");
    expect(await fixAll(ctx({ reviewId: r.id, fixPrsPerPr: 1, landFixes: "never" }))).toMatchObject({ output: { reason: "rounds_used" } });
    const said = w.gh.state.repos[REPO]!.comments[1]!.filter((c) => c.body.includes("### Fix rounds used"));
    expect(said).toHaveLength(1);
    expect(said[0]!.body).toContain("[auto-fix] made its 1 fix round on this pull request and stops here. 1 finding is left for a person:");
    expect(said[0]!.body).toMatch(/<!-- polvo:rounds run=[0-9a-f-]{36} -->/);
    // The small preset keeps its words.
    expect(await fixAll(ctx({ reviewId: r.id, fixPrsPerPr: 1, findings: "minor" }))).toMatchObject({ output: { reason: "pr_cap" } });
    expect(w.fakes.runs.started.filter((x) => x.input.checkout?.mode === "edit")).toHaveLength(1);
  });

  // ── checksMode "ci" (soak1 re-run, owner direction) ───────────────────────────────────────

  /** The repo's CI was seen to run: some other pull request of it had a CI state. */
  async function repoHasCi() {
    await (async () => {
      await seeGhPr(
        w.space,
        { fullName: REPO, number: 9, headSha: sha("9"), headRef: "feature-9", baseRef: "main", fromFork: false, draft: false, title: "PR 9", url: `${w.gh.url}/${REPO}/pull/9`, authorLogin: "dev", labels: [] },
        new Date(),
      );
      await setGhPrCi(w.space, REPO, 9, sha("9"), { ciSha: sha("9"), ciState: "red" });
    })();
  }
  const comments = () => w.gh.state.repos[REPO]!.comments[1] ?? [];

  it("ci: with the repo's CI readable, no sandbox check runs; the fix lands and says GitHub CI checks it", async () => {
    const r = await setup({ own: false, ref: "feature-1" });
    await repoHasCi();
    checks();
    const out = await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo" }));
    expect(out).toMatchObject({ port: "fixed", output: { state: "fixed", fixPrUrl: null } });
    expect(w.sandbox.calls).toHaveLength(0);
    expect(landed()).toEqual([expect.objectContaining({ mode: "land", base: "feature-1", expectHeadSha: sha("a"), anyBranch: true })]);
    expect(w.gh.state.refUpdates.filter((u) => u.forced)).toEqual([]);
    expect((out as { summary: string }).summary).toContain("GitHub CI on the pull request checks it.");
    const said = comments().find((k) => k.body.includes("### [auto-fix]"))!;
    expect(said.body).toContain("for GitHub CI to check");
    expect(said.body).toContain("[auto-fix] ran no checks of its own: GitHub CI on the pull request decides.");
    // Defect 5: a person's branch polvo landed on is not "a branch it opened".
    expect(said.body).not.toContain("a branch it opened");
    expect(await ledger(fixId(out))).toMatchObject({ delivered: "landed", attempts: 1 });
  });

  it("ci: needs no declared checks when CI gates", async () => {
    const r = await setup({ own: false, ref: "feature-1" });
    await repoHasCi();
    const out = await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo", checks: [], noChecks: "refuse" }));
    expect(out).toMatchObject({ output: { state: "fixed" } });
    expect(landed()).toHaveLength(1);
  });

  it("ci falls back to the sandbox on a repo whose CI was never seen; sandbox mode always runs it", async () => {
    let r = await setup({ own: false, ref: "feature-1" });
    checks();
    expect(await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo" }))).toMatchObject({ output: { state: "fixed" } });
    expect(w.sandbox.calls.length).toBeGreaterThan(0);
    await w.close();

    r = await setup({ own: false, ref: "feature-1" });
    await repoHasCi();
    checks();
    expect(await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo", checksMode: "sandbox" }))).toMatchObject({ output: { state: "fixed" } });
    expect(w.sandbox.calls.length).toBeGreaterThan(0);
    const said = comments().find((k) => k.body.includes("### [auto-fix]"))!;
    expect(said.body).toContain("after its checks passed");
  });

  it("the landed comment says \"a branch it opened\" only for a pull request polvo opened", async () => {
    const r = await setup();
    checks();
    await fixAll(ctx({ reviewId: r.id, landFixes: "same_repo" }));
    expect(comments().find((k) => k.body.includes("### [auto-fix]"))!.body).toContain(", a branch it opened,");
  });

  // ── a stop is never silent (soak1 re-run defect 3) ───────────────────────────────────────

  it("an escalated fix posts one marked comment with the reason, labels the PR needs-human and counts for a person", async () => {
    const r = await setup();
    w.workspaces.commitNext({ sha: null, files: 0 });
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ output: { state: "escalated", reason: "fix_refused" } });
    const said = comments().filter((k) => /<!-- polvo:stopped run=/.test(k.body));
    expect(said).toHaveLength(1);
    expect(said[0]!.body).toContain("[auto-fix] stopped: the fix could not be added to this pull request.");
    expect(w.gh.state.repos[REPO]!.labels[1]).toEqual(["needs-human"]);
    expect((await ledger(fixId(out)))!.needsHuman).toBeGreaterThanOrEqual(1);
  });

  it("a fix whose checks were stopped says so on the PR instead of nothing", async () => {
    const r = await setup();
    w.sandbox.onExec(() => {
      throw Object.assign(new Error("The sandbox could not be prepared: aborted"), { code: "unavailable" });
    });
    const out = await fixAll(ctx({ reviewId: r.id }));
    expect(out).toMatchObject({ output: { state: "escalated", reason: "checks_failed" } });
    const said = comments().filter((k) => /<!-- polvo:stopped run=/.test(k.body));
    expect(said).toHaveLength(1);
    expect(said[0]!.body).toContain("the checks could not run, so nothing was pushed.");
    // Host words only: the error text stays in the ledger.
    expect(said[0]!.body).not.toContain("aborted");
    expect(w.gh.state.repos[REPO]!.labels[1]).toEqual(["needs-human"]);
  });
});
