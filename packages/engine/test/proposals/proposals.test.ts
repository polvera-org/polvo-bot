// Pull request proposals (pr-proposals design 2.3 to 2.5, 5): propose, pin, approve, publish; a
// moved tip is re-pinned and needs a fresh approval; stacks publish bottom-up on the lower branch;
// a lower proposal that will not land blocks the upper; the CI guard reads the pull request's real
// base; a row left publishing by a crash is recovered; text is made inert before it is stored.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ensureCurrentSegment,
  getProposal,
  listAudit,
  listSessionMessages,
  setProposalState,
  updateWorkspace,
} from "@polvo/db";
import type { OpenPrInput } from "@polvo/workspaces";

import {
  STALE_NOTE,
  UNSAVED_NOTE,
  cleanBody,
  cleanTitle,
  createReviewQueue,
  proposalSource,
  stackOrder,
  waitingCount,
} from "../../src/index.js";
import type { Proposals } from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { until } from "../support/engine.js";
import {
  family,
  gitIn,
  lastResult,
  leadRun,
  put,
  refusalOf,
  startCrew,
  toolStep,
} from "../orchestration/support.js";
import type { Crew, Family } from "../orchestration/support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe("proposal text", () => {
  const redactor = { redact: (s: string) => s.replaceAll("hunter2-token", "[redacted]") };

  it("is one line of at most 120 characters, inert, and redacted", () => {
    const t = cleanTitle("Fix @octocat's bug\nCloses #12 with hunter2-token​", redactor);
    expect(t).not.toContain("\n");
    expect(t).not.toContain("hunter2-token");
    expect(t).toContain("`@octocat`");
    expect(t).toContain("`#12`");
    const long = cleanTitle(`${"a".repeat(110)} @someone-with-a-long-name`, redactor);
    expect(long.length).toBeLessThanOrEqual(120);
    // A cut through a code span never leaves a live mention.
    expect(long).not.toMatch(/(^|[^`])@some/);
  });

  it("a body keeps its lines, loses HTML, links and credit trailers, and is capped", () => {
    const b = cleanBody(
      "What\n\n<img src=https://x.example/b.png>Hi [here](https://evil.example)\nCo-authored-by: Mallory <m@x>\nhunter2-token",
      redactor,
    );
    expect(b).toContain("What\n\nHi here");
    expect(b).not.toContain("<img");
    expect(b).not.toContain("evil.example");
    expect(b).not.toContain("Co-authored-by");
    expect(b).not.toContain("hunter2-token");
    expect(cleanBody("x".repeat(25_000), redactor).length).toBeLessThanOrEqual(20_000);
  });

  it("orders a stack bottom-up, siblings oldest first", () => {
    const at = (n: number) => new Date(2026, 0, 1, 0, 0, n);
    const rows = [
      { id: "c", parentId: "a", createdAt: at(3) },
      { id: "b", parentId: null, createdAt: at(2) },
      { id: "d", parentId: "c", createdAt: at(1) },
      { id: "a", parentId: null, createdAt: at(1) },
    ];
    expect(stackOrder(rows).map((r) => r.id)).toEqual(["a", "c", "d", "b"]);
  });
});

describe.skipIf(!reachable)("pull request proposals", () => {
  let db: TestDb;
  let t: Crew;
  let opened: OpenPrInput[] = [];
  let restore: () => void;
  const p = (): Proposals => t.engine.internals.actions.proposals;
  const by = () => ({ userId: t.ownerId });
  const owner = () => ({ kind: "owner" as const, userId: t.ownerId });

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), orchestration: { reportBatchMs: 50 } });
    // A fake GitHub: the push goes to a bare repository on disk, the pull request is "opened".
    const ws = t.engine.internals.deps.workspaces;
    const real = ws.openPr.bind(ws);
    let n = 0;
    ws.openPr = (i) => {
      opened.push(i);
      n += 1;
      return Promise.resolve({
        url: `https://github.com/acme/repo/pull/${n}`,
        compareUrl: null,
        number: n,
      });
    };
    restore = () => {
      ws.openPr = real;
    };
  });
  afterAll(async () => {
    restore?.();
    await t?.dispose();
    await db?.cleanup();
  });

  async function withRemote(): Promise<string> {
    opened = [];
    const remote = path.join(t.dataDir, "remotes", `${Math.random().toString(36).slice(2)}.git`);
    mkdirSync(remote, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await t.db((d) => updateWorkspace(d, t.ws.id, { remoteUrl: remote }));
    return remote;
  }
  const heads = (remote: string) =>
    gitIn(remote, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads");
  const copyOf = async (threadId: string) =>
    (await t.db((d) => ensureCurrentSegment(d, threadId))).checkoutPath!;
  const commit = async (threadId: string, file: string, content: string) => {
    put(await copyOf(threadId), file, content);
    const s = await t.db((d) => ensureCurrentSegment(d, threadId));
    return (await t.engine.sessions.commit(t.space, s.id, { message: `docs: ${file}`, by: by() })).sha!;
  };
  /** A lead's default chat with one file of its own, kept. */
  async function rootChat() {
    const lead = await t.lead();
    await leadRun(t, lead, [{ writeFile: { path: "root.md", content: "root\n" } }]);
    const ref = await t.engine.threads.open(t.space, lead.id);
    return { lead, threadId: ref.threadId };
  }

  it("pins the commit, re-pins a moved tip, and publishes only what the owner approved", async () => {
    const remote = await withRemote();
    const { threadId } = await rootChat();
    const first = await p().propose(t.space, {
      sourceThreadId: threadId,
      title: "Add the root note",
      body: "Why: @someone asked.",
      by: owner(),
    });
    expect(first).toMatchObject({
      state: "proposed",
      leadThreadId: threadId,
      baseKind: "folder",
      baseBranch: "main",
      remoteBranch: "polvo/add-the-root-note",
      title: "Add the root note",
      body: "Why: `@someone` asked.",
      files: 1,
      proposedBy: "owner",
      unpushed: false,
    });
    expect(await p().waiting(t.space)).toContainEqual(expect.objectContaining({ id: first.id }));

    // The branch moves after it was proposed: approving is `changed`, re-pinned, nothing leaves.
    const moved = await commit(threadId, "more.md", "more\n");
    const stale = await p().decide(t.space, first.id, { decision: "approve", by: by() });
    expect(stale.outcome).toBe("changed");
    expect(stale.proposal).toMatchObject({ state: "proposed", tipSha: moved, files: 2, note: STALE_NOTE });
    expect(heads(remote)).toBe("");

    // Approved as it is now: pushed at that commit, the pull request opened into main.
    const ok = await p().decide(t.space, first.id, { decision: "approve", by: by() });
    expect(ok.outcome).toBe("publishing");
    await p().idle();
    const open = (await p().get(t.space, first.id))!;
    expect(open).toMatchObject({ state: "open", prNumber: 1, unpushed: false });
    expect(heads(remote)).toBe(`polvo/add-the-root-note ${moved}`);
    expect(opened.at(-1)).toMatchObject({ base: "main", branch: "polvo/add-the-root-note" });
    const row = await t.db((d) => getProposal(d, first.id));
    expect(row!.pushedSha).toBe(moved);

    // New commits on an open proposal wait for the owner, then go to the same branch.
    const next = await commit(threadId, "next.md", "next\n");
    const again = await p().propose(t.space, { sourceThreadId: threadId, by: owner() });
    expect(again).toMatchObject({ id: first.id, state: "open", tipSha: next, unpushed: true });
    expect(await p().waiting(t.space)).toContainEqual(expect.objectContaining({ id: first.id }));
    await p().decide(t.space, first.id, { decision: "approve", by: by() });
    await p().idle();
    expect(await p().get(t.space, first.id)).toMatchObject({ state: "open", unpushed: false });
    expect(heads(remote)).toBe(`polvo/add-the-root-note ${next}`);

    const actions = (await t.db((d) => listAudit(d, { target: first.id }))).map((a) => a.action);
    for (const a of ["proposal.propose", "proposal.stale", "proposal.approve", "proposal.publish", "proposal.update"])
      expect(actions).toContain(a);
  });

  it("approving over unsaved changes sends nothing and says to keep or discard them", async () => {
    const remote = await withRemote();
    const { threadId } = await rootChat();
    const made = await p().propose(t.space, { sourceThreadId: threadId, title: "Unsaved", body: "", by: owner() });
    put(await copyOf(threadId), "draft.md", "not kept yet\n");
    const r = await p().decide(t.space, made.id, { decision: "approve", by: by() });
    expect(r.outcome).toBe("changed");
    expect(r.proposal).toMatchObject({ state: "proposed", tipSha: made.tipSha, note: UNSAVED_NOTE });
    expect(UNSAVED_NOTE).not.toBe(STALE_NOTE);
    expect(heads(remote)).toBe("");
  });

  it("the owner's button makes a proposal whose card is its approval; the queue lists the card only", async () => {
    await withRemote();
    const { threadId } = await rootChat();
    const s = await t.db((d) => ensureCurrentSegment(d, threadId));
    await t.engine.sessions.commit(t.space, s.id, { message: "docs: root", by: by() });
    const asked = await t.engine.sessions.requestPr(t.space, s.id, { title: "Card", body: "", by: by() });
    const card = await t.engine.approvals.get(t.space, asked.approvalId);
    const proposalId = (card.binding as { proposalId: string }).proposalId;
    expect(await p().get(t.space, proposalId)).toMatchObject({ state: "proposed", title: "Card" });
    const queue = createReviewQueue([proposalSource(p(), t.engine.approvals)]);
    expect((await queue.list(t.space)).find((e) => e.sourceId === proposalId)).toBeUndefined();

    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", { userId: t.ownerId, via: "app" });
    await until(async () => (await p().get(t.space, proposalId))?.state === "open", "the publish");
    const messages = await t.db((d) => listSessionMessages(d, s.id));
    expect(messages.some((m) => m.text.startsWith("Opened a pull request for polvo/card"))).toBe(true);

    // Denying the next card rejects its proposal.
    await commit(threadId, "two.md", "two\n");
    const next = await t.engine.sessions.requestPr(t.space, s.id, { title: "Card", body: "", by: by() });
    await t.engine.approvals.decide(t.space, next.approvalId, "deny", { userId: t.ownerId, via: "app" });
    // An open proposal is not rejected by a denied update: it stays open with its commits unpushed.
    await t.settle();
    expect(await p().get(t.space, proposalId)).toMatchObject({ state: "open", unpushed: true });
  });

  async function stacked(o: { leadFile?: [string, string] } = {}): Promise<Family> {
    const [file, content] = o.leadFile ?? ["lead.md", "lead work\n"];
    const f = await family(t, { leadSteps: [{ writeFile: { path: file, content } }] });
    expect(f.child.kind).toBe("stacked");
    put(f.childDir, "child.md", "child work\n");
    return f;
  }

  it("a stacked child's proposal sits on its lead's and goes out after it, on its branch", async () => {
    const remote = await withRemote();
    const f = await stacked();
    const child = await p().propose(t.space, {
      sourceThreadId: f.child.childThreadId,
      title: "Child part",
      body: "",
      by: owner(),
    });
    const stack = await p().forThread(t.space, f.child.childThreadId);
    expect(stack.map((x) => x.id)).toEqual([child.parentId, child.id]);
    const lower = stack[0]!;
    expect(lower).toMatchObject({ leadThreadId: f.leadThreadId, baseKind: "folder", parentId: null });
    expect(child).toMatchObject({
      leadThreadId: f.leadThreadId,
      childId: f.child.id,
      baseKind: "stack",
      baseBranch: lower.remoteBranch,
      files: 1,
    });

    // The top first: approved, but it waits for the one under it.
    const top = await p().decide(t.space, child.id, { decision: "approve", by: by() });
    expect(top.outcome).toBe("waiting_parent");
    expect(heads(remote)).toBe("");
    await p().decide(t.space, lower.id, { decision: "approve", by: by() });
    await t.settle();
    expect(await p().get(t.space, lower.id)).toMatchObject({ state: "open" });
    expect(await p().get(t.space, child.id)).toMatchObject({ state: "open" });
    expect(opened.map((o) => [o.branch, o.base])).toEqual([
      [lower.remoteBranch, "main"],
      [child.remoteBranch, lower.remoteBranch],
    ]);
    expect(heads(remote).split("\n")).toHaveLength(2);
  });

  it("approve stack approves bottom-up, one approval per proposal", async () => {
    await withRemote();
    const f = await stacked();
    const child = await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "Top", body: "", by: owner() });
    const results = await p().approveStack(t.space, child.id, { by: by() });
    expect(results.map((r) => r.proposal.id)).toEqual([child.parentId, child.id]);
    expect(results[0]!.outcome).toBe("publishing");
    // The lower one may already be open by then: the upper goes out either way.
    expect(["waiting_parent", "publishing"]).toContain(results[1]!.outcome);
    await t.settle();
    expect((await p().forThread(t.space, f.leadThreadId)).map((x) => x.state)).toEqual(["open", "open"]);
    const approvals = (await t.db((d) => listAudit(d, { action: "proposal.approve" }))).filter(
      (a) => a.target === child.id || a.target === child.parentId,
    );
    expect(approvals).toHaveLength(2);
  });

  it("a lower proposal rejected blocks the upper; it cannot be approved, and may go on the folder base", async () => {
    await withRemote();
    const f = await stacked();
    const child = await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "Upper", body: "", by: owner() });
    await p().decide(t.space, child.parentId!, { decision: "reject", by: by() });
    const blocked = (await p().get(t.space, child.id))!;
    expect(blocked).toMatchObject({ state: "blocked" });
    const q = createReviewQueue([proposalSource(p())]);
    expect((await q.list(t.space)).find((e) => e.sourceId === child.id)).toMatchObject({
      actions: ["reject", "open"],
      state: "waiting",
    });
    await expect(
      p().decide(t.space, child.id, { decision: "approve", by: by() }),
    ).rejects.toMatchObject({ code: "conflict", detail: { reason: "blocked" } });
    // "Publish on the base branch": proposed again without the stack, it includes the lead's work.
    const flat = await p().propose(t.space, {
      sourceThreadId: f.child.childThreadId,
      stackOn: "none",
      by: owner(),
    });
    expect(flat).toMatchObject({ id: child.id, state: "proposed", baseKind: "folder", baseBranch: "main", parentId: null, files: 2 });
    expect(waitingCount(await q.list(t.space))).toBeGreaterThan(0);
    const gone = await p().withdraw(t.space, child.id, { by: owner() });
    expect(gone.state).toBe("withdrawn");
  });

  it("only the lead (or the owner) proposes for a child; a child's agent cannot", async () => {
    await withRemote();
    const f = await stacked();
    await expect(
      p().propose(t.space, {
        sourceThreadId: f.child.childThreadId,
        by: { kind: "agent", runId: crypto.randomUUID(), threadId: f.child.childThreadId, agentId: f.kid.id },
      }),
    ).rejects.toMatchObject({ detail: { reason: "not_allowed" } });
  });

  it("a stacked child with its own proposal is not merged into the lead too (has_proposal)", async () => {
    await withRemote();
    const f = await stacked();
    await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "Own", body: "", by: owner() });
    await expect(t.orch.merge(t.space, f.child.id, { by: by() })).rejects.toMatchObject({
      code: "conflict",
      detail: { reason: "has_proposal" },
    });
    await leadRun(t, f.lead, [toolStep("merge_child", { child: f.child.id })]);
    expect(refusalOf(lastResult(t, "merge_child", f.child.id)).reason).toBe("has_proposal");
  });

  it("the lead's CI change cannot ride out in a stacked child's push into the folder base", async () => {
    const remote = await withRemote();
    const f = await stacked({ leadFile: [".github/workflows/lead.yml", "on: push\n"] });
    // Into the folder base the lead's workflow is part of the diff: refused before anything.
    await expect(
      p().propose(t.space, { sourceThreadId: f.child.childThreadId, stackOn: "none", title: "X", body: "", by: owner() }),
    ).rejects.toMatchObject({ detail: { reason: "ci_paths" } });
    // The old "Push branch" card of the child's chat: the push itself is refused against main.
    const s = await t.db((d) => ensureCurrentSegment(d, f.child.childThreadId));
    await t.engine.sessions.commit(t.space, s.id, { message: "docs: child", by: by() });
    const asked = await t.engine.sessions.requestPr(t.space, s.id, { pushOnly: true, by: by() });
    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", { userId: t.ownerId, via: "app" });
    await until(
      async () =>
        (await t.db((d) => listSessionMessages(d, s.id))).find((m) =>
          m.text.startsWith("The push did not go through"),
        ),
      "the refusal",
    );
    expect(heads(remote)).toBe("");
  });

  it("a row left publishing by a crash becomes failed, and a retry publishes it", async () => {
    const remote = await withRemote();
    const { threadId } = await rootChat();
    const made = await p().propose(t.space, { sourceThreadId: threadId, title: "Crash", body: "", by: owner() });
    await t.db((d) => setProposalState(d, made.id, "approved", { from: ["proposed"], by: t.ownerId }));
    await t.db((d) => setProposalState(d, made.id, "publishing", { from: ["approved"] }));
    expect(await p().recover(t.space)).toMatchObject({ failed: 1 });
    const failed = (await p().get(t.space, made.id))!;
    expect(failed).toMatchObject({ state: "failed" });
    expect(failed.error).toContain("restart");
    const r = await p().decide(t.space, made.id, { decision: "retry", by: by() });
    expect(r.outcome).toBe("publishing");
    await p().idle();
    expect(await p().get(t.space, made.id)).toMatchObject({ state: "open", error: null });
    expect(heads(remote)).toContain("polvo/crash ");
  });
});
