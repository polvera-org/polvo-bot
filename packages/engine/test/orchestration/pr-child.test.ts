// A child started for a pull request (#530): spawn names it, the child's run is given the pre-push
// hook's variables from the pull request as GitHub has it at that moment, and the child's guide
// says what it may push.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getWorkspace, updateWorkspace } from "@polvo/db";
import type { GithubResult, PrRef, PrState } from "@polvo/workspaces";

import { childPrEnv, runPrEnv } from "../../src/computer/index.js";
import { childGuide } from "../../src/orchestration/guide.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { refusalOf, reply, spawnStep, startCrew } from "./support.js";
import type { Crew } from "./support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const HEAD = "a".repeat(40);

describe.skipIf(!reachable)("a child started for a pull request", () => {
  let db: TestDb;
  let t: Crew;
  let restore: () => void;
  const prs = new Map<number, PrState>();
  const reads: PrRef[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  let failRead = false;

  const pr = (number: number, over: Partial<PrState> = {}): PrState => ({
    number,
    state: "open",
    merged: false,
    base: "main",
    headRef: "polvo/fix-me",
    headSha: HEAD,
    headRepo: "acme/repo",
    title: "Fix me",
    body: "",
    mergeCommitSha: null,
    mergeParents: null,
    ...over,
  });

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space() });
    const ws = t.engine.internals.deps.workspaces;
    const real = ws.getPr.bind(ws);
    ws.getPr = (i, o) => {
      reads.push(i);
      signals.push(o?.signal);
      const found = prs.get(i.number);
      const miss: GithubResult<PrState> = { ok: false, reason: "not_found", status: 404, retryAt: null };
      return Promise.resolve(failRead ? { ...miss, reason: "failed" } : found ? { ok: true, value: { ...found } } : miss);
    };
    restore = () => {
      ws.getPr = real;
    };
    const cred = await t.credentials.create(t.space, {
      label: "github",
      secret: { type: "token", value: "ghp_prchildtest0123456789" },
    });
    await updateWorkspace(t.space, t.ws.id, {
      remoteUrl: "https://github.com/acme/repo.git",
      pushCredentialId: cred.id,
    });
  });
  afterAll(async () => {
    restore?.();
    await t?.dispose();
    await db?.cleanup();
  });

  /** A lead spawns one child with `extra` in the call; the call's result. */
  async function spawnWith(title: string, extra: Record<string, unknown>) {
    const lead = await t.lead();
    const kid = await t.member("Kid");
    await t.line(lead, kid);
    t.script(lead, [
      spawnStep({ agent: kid.name, task: "fix the findings", title, base: "branch", ...extra }),
      ...reply(),
    ]);
    const sent = await t.ask(lead);
    await t.done(sent.runId);
    return { result: t.results("spawn", (i) => i.title === title)[0]!, lead, sent };
  }

  it("is stored on the child and read again at each run", async () => {
    prs.set(41, pr(41));
    const { result, sent } = await spawnWith("with-pr", { pr: 41 });
    expect(result.ok).toBe(true);
    const child = await t.childOf(sent.threadId, "with-pr");
    expect(child.prNumber).toBe(41);
    const folder = (await getWorkspace(t.space, t.ws.id))!;
    const d = { workspaces: t.engine.internals.deps.workspaces, credentials: t.credentials };
    const ask = () =>
      childPrEnv(d, t.space, { threadId: child.childThreadId, folder, own: ["agent/fix-findings", "polvo/fix-findings"] });

    // Open: its branch is named, nothing refuses it, the child's own names are listed.
    expect(await ask()).toStrictEqual({
      POLVO_PR_NUMBER: "41",
      POLVO_PR_BRANCH: "polvo/fix-me",
      POLVO_OWN_BRANCHES: "agent/fix-findings polvo/fix-findings",
    });
    expect(reads.at(-1)).toMatchObject({ number: 41, token: "ghp_prchildtest0123456789" });

    // Closed since: the next run's hook refuses it, naming the rule.
    prs.set(41, pr(41, { state: "closed" }));
    expect(await ask()).toMatchObject({
      POLVO_PR_BRANCH: "polvo/fix-me",
      POLVO_PR_REFUSED: expect.stringContaining("closed pull request rule"),
    });
    prs.set(41, pr(41, { state: "closed", merged: true }));
    expect((await ask()).POLVO_PR_REFUSED).toMatch(/is merged.*closed pull request rule/);

    // Unreadable: closed to the child, never open.
    prs.set(41, pr(41));
    failRead = true;
    const unread = await ask();
    failRead = false;
    expect(unread.POLVO_PR_REFUSED).toMatch(/could not be read/);
    expect(unread.POLVO_PR_BRANCH).toBeUndefined();
  });

  it("a chat that is not a child, or a child with no pull request, gets nothing", async () => {
    const { sent } = await spawnWith("no-pr", {});
    const child = await t.childOf(sent.threadId, "no-pr");
    expect(child.prNumber).toBeNull();
    const folder = (await getWorkspace(t.space, t.ws.id))!;
    const d = { workspaces: t.engine.internals.deps.workspaces, credentials: t.credentials };
    for (const threadId of [child.childThreadId, sent.threadId, null])
      expect(await childPrEnv(d, t.space, { threadId, folder, own: ["agent/x"] })).toStrictEqual({});
  });

  it("is refused at spawn when its branch is not open to a child, each naming its rule", async () => {
    prs.set(50, pr(50, { state: "closed" }));
    prs.set(51, pr(51, { headRepo: "someone/fork" }));
    prs.set(52, pr(52, { headRef: "feature/x" }));
    prs.set(53, pr(53, { headRef: "main" }));
    for (const [n, rule] of [
      [50, /closed pull request rule/],
      [51, /own repository rule/],
      [52, /polvo\/\* rule/],
      [53, /polvo\/\* rule/],
      [99, /could not be read/],
    ] as const) {
      const { result, sent } = await spawnWith(`refused-${n}`, { pr: n });
      expect(result.ok).toBe(false);
      expect(refusalOf(result)).toMatchObject({ reason: "pr_not_open", message: expect.stringMatching(rule) });
      expect(await t.children(sent.threadId)).toHaveLength(0);
    }
  });

  it("is refused for a stacked child, which only its lead merges", async () => {
    prs.set(60, pr(60));
    const { result, sent } = await spawnWith("stacked-pr", { pr: 60, base: undefined });
    expect(refusalOf(result)).toMatchObject({
      reason: "pr_needs_independent",
      message: expect.stringContaining("stacked child"),
    });
    expect(await t.children(sent.threadId)).toHaveLength(0);
  });

  it("reads the pull request with a short timeout, so a slow GitHub cannot hold the lead's lock", async () => {
    prs.set(61, pr(61));
    signals.length = 0;
    await spawnWith("timed-pr", { pr: 61 });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0]!.aborted).toBe(false);
  });

  it("gives the hook's variables to a run with the computer's box, and to no other run", async () => {
    prs.set(62, pr(62));
    const { sent } = await spawnWith("env-pr", { pr: 62 });
    const child = await t.childOf(sent.threadId, "env-pr");
    const folder = (await getWorkspace(t.space, t.ws.id))!;
    const d = { workspaces: t.engine.internals.deps.workspaces, credentials: t.credentials };
    const o = { threadId: child.childThreadId, folder, own: ["agent/env-pr"] };
    expect(await runPrEnv({ box: true, credential: true }, d, t.space, o)).toMatchObject({
      POLVO_PR_NUMBER: "62",
      POLVO_PR_BRANCH: "polvo/fix-me",
    });
    for (const none of [null, undefined, { box: false }])
      expect(await runPrEnv(none, d, t.space, o)).toStrictEqual({});
  });

  it("needs a folder", async () => {
    const { result } = await spawnWith("scratch-pr", { pr: 41, folder: "none", base: undefined });
    expect(refusalOf(result)).toMatchObject({ reason: "needs_repository" });
  });

  it("is told, on a computer run only, what it may push", () => {
    const g = childGuide({ kind: "independent", pr: 41 }, { computer: true, repository: true })!;
    expect(g).toContain("pull request #41");
    expect(g).toContain("$POLVO_PR_BRANCH");
    expect(g).toMatch(/rebase.*never merge, never force-push/);
    expect(g).not.toContain("push your own branch with an explicit refspec");
    expect(childGuide({ kind: "stacked", pr: 41 }, { computer: true, repository: true })).not.toContain("$POLVO_PR_BRANCH");
    expect(childGuide({ kind: "independent", pr: 41 }, { computer: false, repository: true })).not.toContain("$POLVO_PR_BRANCH");
    expect(childGuide({ kind: "scratch", pr: 41 }, { computer: true, repository: false })).toBeNull();
  });
});
