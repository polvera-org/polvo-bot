// `github.sync` (github-loop design §4.3) over the fake GitHub and the kernel's fakes. Behind: one
// update-branch with the expected head, no run. Conflicted: an edit run on the head with the base
// merged in, checks against the head, then a merge landing (the engine's own rules on it are in
// `packages/engine/test/runs/publish-fix.test.ts` and `packages/workspaces/test/pinned-merge.test.ts`).
// What a person must resolve escalates with one comment; the cap and the gate hold.
import { randomUUID } from "node:crypto";

import { getGhPr, getGhRun, insertGhRun, saveGhIdentity, seeGhPr, setGhPrCi } from "@polvo/db/github";
import type { NodeResult, NodeRunContext, NodeType } from "@polvo/kernel";
import { createMemoryLogger } from "@polvo/kernel/testing";
import type { GithubSyncNodeOutput } from "@polvo/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { buildNodes } from "../src/nodes.js";
import { FIX_ON_HEAD, syncCheckoutBranch, syncMarker } from "../src/sync.js";
import { buildTools } from "../src/tools.js";
import { BOT, databaseAvailable, openTestDb, REPO, sha, SKIP_MESSAGE, world, type TestDb, type World } from "./support.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const AUTOMATION = "abababab-abab-4bab-8bab-abababababab";
const HEAD = sha("a");
const BASE = sha("b");
type Out = NodeResult<GithubSyncNodeOutput>;

describe.skipIf(!available)("github.sync", () => {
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

  async function setup(o: { state: string; fork?: boolean }) {
    w = await world(db);
    w.gh.pull(REPO, {
      number: 1,
      sha: HEAD,
      head: { ref: "feature-1", sha: HEAD, repo: { full_name: o.fork ? "stranger/app" : REPO } },
      base: { ref: "main", sha: BASE },
      mergeable: o.state === "dirty" ? false : true,
      mergeable_state: o.state,
    });
    await (async () => {
      await saveGhIdentity(w.space, { userId: BOT.id, login: BOT.login, avatarUrl: null, tokenKind: "fine_grained", expiresAt: null, scopes: [], status: "ok", message: null, checkedAt: new Date() });
      await seeGhPr(
        w.space,
        { fullName: REPO, number: 1, headSha: HEAD, headRef: "feature-1", baseRef: "main", fromFork: !!o.fork, draft: false, title: "PR 1", url: `${w.gh.url}/${REPO}/pull/1`, authorLogin: "dev", labels: [] },
        w.clock.now,
      );
    })();
    w.fakes.runs.respond(() => null);
    w.sandbox.onExec(() => ({ exitCode: 0, timedOut: false, output: "ok", durationMs: 1000 }));
    const tools = buildTools(() => w.scope);
    nodes = new Map(buildNodes(() => w.scope, new Map(tools.map((t) => [t.name, t]))).map((n) => [n.type, n]));
  }

  function ctx(config: Record<string, unknown> = {}): NodeRunContext<unknown> {
    const automationRunId = randomUUID();
    return {
      space: w.space,
      automation: { id: AUTOMATION, name: "Review and fix issues · acme/app" },
      automationRunId,
      nodeId: "sync",
      attempt: 1,
      idempotencyKey: `${automationRunId}:sync:1`,
      config: nodes.get("github.sync")!.config.parse({
        repo: REPO,
        prNumber: 1,
        headSha: HEAD,
        baseSha: BASE,
        agentId: "a1",
        landFixes: "same_repo",
        checks: ["pnpm test"],
        ...config,
      }),
      trigger: {},
      services: w.fakes.services,
      signal: new AbortController().signal,
      log: createMemoryLogger(),
    };
  }

  async function sync(c: NodeRunContext<unknown>): Promise<Out> {
    const node = nodes.get("github.sync")!;
    let out = (await node.run!(c)) as Out;
    for (let i = 0; out.status === "waiting" && i < 5; i++) {
      w.fakes.runs.finish(out.wait.ref, { summary: "Resolved src/app.ts.", costMicrousd: 100_000 });
      out = (await node.resume!(c, out.wait)) as Out;
    }
    return out;
  }
  const row = (o: Out) => getGhRun(w.space, (o as { output: GithubSyncNodeOutput }).output.syncId);
  const updates = () => w.gh.state.writes.filter((x) => x.method === "PUT" && x.path.endsWith("/update-branch"));
  const comments = () => w.gh.state.repos[REPO]!.comments[1] ?? [];

  it("behind: GitHub updates the branch with the expected head; no run, no push of polvo's", async () => {
    await setup({ state: "behind" });
    const out = await sync(ctx());
    expect(out).toMatchObject({ status: "succeeded", port: "synced", output: { state: "fixed" } });
    expect(updates()).toEqual([expect.objectContaining({ body: { expected_head_sha: HEAD } })]);
    expect(w.fakes.runs.started).toHaveLength(0);
    expect(w.workspaces.published).toHaveLength(0);
    expect(await row(out)).toMatchObject({ kind: "sync", delivered: "landed" });
    expect((await getGhPr(w.space, REPO, 1))?.syncs).toBe(1);
  });

  it("conflicted: the base merged into an edit run, checked against the head, landed as a merge", async () => {
    await setup({ state: "dirty" });
    const out = await sync(ctx());
    expect(out).toMatchObject({ status: "succeeded", port: "synced", output: { state: "fixed" } });
    const started = w.fakes.runs.started.at(-1)!.input;
    expect(started).toMatchObject({
      profile: "untrusted",
      checkout: { sha: HEAD, mode: "edit", branch: syncCheckoutBranch(1, HEAD), baseRef: "main", merge: { sha: BASE } },
    });
    expect(started.prompt).toContain("conflict markers");
    expect(w.workspaces.commits.at(-1)!.message).toMatch(/^Merge the base into #1\n\nAuto-Run: /);
    // The checks ran on the head (baseline) and on the merge.
    expect(new Set(w.sandbox.calls.map((x) => x.rev))).toContain(HEAD);
    expect(w.workspaces.published).toEqual([
      expect.objectContaining({ mode: "land", base: "feature-1", expectHeadSha: HEAD, anyBranch: true, merge: { baseSha: BASE, baseRef: "main" } }),
    ]);
    expect((out as { output: GithubSyncNodeOutput }).output.headSha).toMatch(/^[0-9a-f]{40}$/);
    expect(w.workspaces.discarded).toHaveLength(1);
    expect(updates()).toHaveLength(0);
  });

  it("checksMode ci: with the repo's CI readable, the merge lands with no sandbox check and CI decides", async () => {
    await setup({ state: "dirty" });
    await setGhPrCi(w.space, REPO, 1, HEAD, { ciSha: HEAD, ciState: "pending" });
    const out = await sync(ctx());
    expect(out).toMatchObject({ port: "synced", output: { state: "fixed" } });
    expect(w.sandbox.calls).toHaveLength(0);
    expect(w.workspaces.published).toEqual([expect.objectContaining({ mode: "land", base: "feature-1", expectHeadSha: HEAD, merge: { baseSha: BASE, baseRef: "main" } })]);
    expect((out as { summary: string }).summary).toContain("GitHub CI on the pull request checks it.");
    expect((out as { output: GithubSyncNodeOutput }).output.headSha).toMatch(/^[0-9a-f]{40}$/);
    // sandbox mode keeps today's checks.
    await w.close();
    await setup({ state: "dirty" });
    await setGhPrCi(w.space, REPO, 1, HEAD, { ciSha: HEAD, ciState: "green" });
    expect(await sync(ctx({ checksMode: "sandbox" }))).toMatchObject({ output: { state: "fixed" } });
    expect(w.sandbox.calls.length).toBeGreaterThan(0);
  });

  it("a conflict a person must resolve (lockfile, CI, agent config) escalates before any run, with one comment", async () => {
    await setup({ state: "dirty" });
    const start = w.fakes.runs.start.bind(w.fakes.runs);
    w.fakes.runs.start = () =>
      Promise.reject(Object.assign(new Error("conflicts a person must resolve: pnpm-lock.yaml"), { code: "refused", detail: { reason: "merge_refused" } }));
    const out = await sync(ctx());
    w.fakes.runs.start = start;
    expect(out).toMatchObject({ port: "not_synced", output: { state: "escalated", reason: "base_conflict" } });
    expect(w.workspaces.published).toHaveLength(0);
    expect(comments()).toHaveLength(1);
    expect(comments()[0]!.body).toContain("pnpm-lock.yaml");
    expect(comments()[0]!.body).toContain(syncMarker((out as { output: GithubSyncNodeOutput }).output.syncId));
    // Never silent, and it waits on a person (soak1 re-run defect 3).
    expect(w.gh.state.repos[REPO]!.labels[1]).toEqual(["needs-human"]);
    expect((await row(out))!.needsHuman).toBe(1);
  });

  it("own_prs: a PR polvo did not open gets its \"Base not merged\" comment once, not once per head", async () => {
    await setup({ state: "dirty" });
    expect(await sync(ctx({ landFixes: "own_prs" }))).toMatchObject({ output: { state: "escalated", reason: "base_conflict" } });
    expect(await sync(ctx({ landFixes: "own_prs" }))).toMatchObject({ output: { state: "escalated", reason: "base_conflict" } });
    expect(comments().filter((k) => k.body.includes("### Base not merged"))).toHaveLength(1);
  });

  it("markers left: the merge commit is refused and nothing is pushed", async () => {
    await setup({ state: "dirty" });
    w.workspaces.commitFix = () => Promise.reject(Object.assign(new Error("conflict markers left in: src/app.ts"), { code: "refused" }));
    const out = await sync(ctx());
    expect(out).toMatchObject({ output: { state: "escalated", reason: "base_conflict" } });
    expect((await row(out))?.message).toContain("conflict markers left in: src/app.ts");
    expect(w.workspaces.published).toHaveLength(0);
    expect(w.workspaces.discarded).toHaveLength(1);
  });

  it("a merge that breaks a check goes again, then escalates; nothing is pushed", async () => {
    await setup({ state: "dirty" });
    w.sandbox.onExec((_s, q) => {
      const ok = q.command !== "pnpm test" || q.rev === HEAD;
      return { exitCode: ok ? 0 : 1, timedOut: false, output: ok ? "ok" : "failed", durationMs: 1000 };
    });
    const out = await sync(ctx({ attempts: 2 }));
    expect(out).toMatchObject({ output: { state: "escalated", reason: "base_conflict" } });
    expect(w.fakes.runs.started).toHaveLength(2);
    expect(w.workspaces.published).toHaveLength(0);
  });

  it("a next try that cannot start escalates with its audit entry and one comment", async () => {
    await setup({ state: "dirty" });
    w.sandbox.onExec((_s, q) => {
      const ok = q.command !== "pnpm test" || q.rev === HEAD;
      return { exitCode: ok ? 0 : 1, timedOut: false, output: ok ? "ok" : "failed", durationMs: 1000 };
    });
    const start = w.fakes.runs.start.bind(w.fakes.runs);
    let starts = 0;
    w.fakes.runs.start = (...args: Parameters<typeof start>) =>
      ++starts === 1
        ? start(...args)
        : Promise.reject(Object.assign(new Error("conflicts a person must resolve: pnpm-lock.yaml"), { code: "refused", detail: { reason: "merge_refused" } }));
    const out = await sync(ctx({ attempts: 2 }));
    w.fakes.runs.start = start;
    expect(out).toMatchObject({ output: { state: "escalated", reason: "base_conflict" } });
    expect(starts).toBe(2);
    expect(w.workspaces.published).toHaveLength(0);
    const id = (out as { output: GithubSyncNodeOutput }).output.syncId;
    expect(w.fakes.audit.rows.filter((r) => r.action === "github.run.skip" && (r.detail as { ledgerId?: string }).ledgerId === id)).toHaveLength(1);
    expect(comments().filter((k) => k.body.includes(syncMarker(id)))).toHaveLength(1);
    expect((await row(out))!.needsHuman).toBe(1);
  });

  it("never starts beside a fix of the same head; another head is fine (github-loop review #4)", async () => {
    await setup({ state: "dirty" });
    const fixRow = { kind: "fix", source: "automation", harness: "claude", fullName: REPO, prNumber: 1, prTitle: "PR 1", prUrl: `${w.gh.url}/${REPO}/pull/1`, fromFork: false };
    await insertGhRun(w.space, { ...fixRow, headSha: sha("c"), state: "running" });
    await insertGhRun(w.space, { ...fixRow, headSha: HEAD, state: "fixed" });
    await insertGhRun(w.space, { ...fixRow, headSha: HEAD, state: "running" });
    const out = await sync(ctx());
    expect(out).toMatchObject({ port: "not_synced", output: { state: "skipped", reason: "stale_head" } });
    expect((await row(out))?.message).toBe(FIX_ON_HEAD);
    expect(w.fakes.runs.started).toHaveLength(0);
    expect(comments()).toHaveLength(0);
  });

  it("the gate: never on a branch it may not change, a fork, a PR in step, or past its cap", async () => {
    await setup({ state: "dirty" });
    expect(await sync(ctx({ landFixes: "never" }))).toMatchObject({ output: { state: "escalated", reason: "base_conflict" } });
    expect(await sync(ctx({ landFixes: "own_prs" }))).toMatchObject({ output: { state: "escalated", reason: "base_conflict" } });
    expect(w.fakes.runs.started).toHaveLength(0);
    await w.close();

    await setup({ state: "dirty", fork: true });
    expect(await sync(ctx())).toMatchObject({ output: { state: "skipped", reason: "fork" } });
    await w.close();

    await setup({ state: "clean" });
    expect(await sync(ctx())).toMatchObject({ output: { state: "skipped", reason: "nothing_to_fix" } });
    await w.close();

    await setup({ state: "behind" });
    expect(await sync(ctx({ syncsPerPr: 1 }))).toMatchObject({ output: { state: "fixed" } });
    expect(await sync(ctx({ syncsPerPr: 1 }))).toMatchObject({ output: { state: "skipped", reason: "sync_cap" } });
    expect(updates()).toHaveLength(1);
  });
});
