// The owner's review queue and merge button (design 12.3, 12.5, B4): approve merges (now, or when
// the lead is idle, also after a restart), reject and send back, only the owner decides, the
// owner's merge applies the same limits, and an independent child ends as a pull request.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeScripts } from "@polvo/kernel/testing";
import {
  ensureCurrentSegment,
  createProposal,
  getLiveReviewItem,
  getProposal,
  getReviewItem,
  listSessionMessages,
  updateProposal,
  updateWorkspace,
} from "@polvo/db";

import { EngineError } from "../../src/index.js";
import type { MergeChildOutput } from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { owner, until } from "../support/engine.js";
import {
  childRow,
  family,
  hangScript,
  gitIn,
  lastResult,
  leadRun,
  lines,
  outputOf,
  put,
  refusalOf,
  startCrew,
  toolStep,
} from "./support.js";
import type { Crew, Family } from "./support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const merge = (f: Family, more: Record<string, unknown> = {}) =>
  toolStep("merge_child", { child: f.child.id, ...more });

/** A family whose child's merge is in the review queue (1001 lines). */
async function inReview(t: Crew, o: Parameters<typeof family>[1] = {}) {
  const f = await family(t, o);
  put(f.childDir, "big.txt", lines(1001));
  await leadRun(t, f.lead, [merge(f)]);
  const item = await getLiveReviewItem(t.space, f.child.id);
  if (!item) throw new Error("no review item");
  return { f, item };
}

const by = (t: Crew) => ({ userId: t.ownerId });
const read = (dir: string, rel: string) => readFileSync(path.join(dir, rel), "utf8");

describe.skipIf(!reachable)("the review queue", () => {
  let db: TestDb;
  let t: Crew;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), orchestration: { reportBatchMs: 50 } });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("lists open items with their reasons, and approving merges while the lead is idle", async () => {
    const { f, item } = await inReview(t);
    const listed = await t.orch.review.list(t.space);
    const view = listed.find((v) => v.id === item.id)!;
    expect(view).toMatchObject({
      kind: "child_merge",
      state: "open",
      reasons: ["lines"],
      lines: 1001,
      child: { id: f.child.id, title: f.child.title, kind: "stacked", state: "in_review" },
      lead: { threadId: f.leadThreadId, agentId: f.lead.id },
    });
    expect(view.child.branch).toBe(f.childBranch);
    expect(await t.orch.review.count(t.space)).toBeGreaterThanOrEqual(1);

    const r = await t.orch.review.decide(t.space, item.id, { decision: "approve", by: by(t) });
    expect(r.outcome).toBe("merged");
    expect(r.item.state).toBe("done");
    expect(read(f.leadDir, "big.txt")).toBe(lines(1001));
    const row = (await childRow(t, f.child.id))!;
    expect(row.state).toBe("merged");
    expect(row.closedAt).not.toBeNull();
    await t.settle();
    expect((await childRow(t, f.child.id))!.report).toContain(
      "It is merged into your branch, and your folder has it.",
    );
    expect((await t.orch.review.list(t.space)).some((v) => v.id === item.id)).toBe(false);
  });

  it("lists a finished stacked child with changes as ready, until it is merged", async () => {
    const quiet = await family(t);
    expect((await t.orch.review.ready(t.space)).some((v) => v.id === quiet.child.id)).toBe(false);

    const f = await family(t);
    put(f.childDir, "small.txt", lines(3));
    const ready = await t.orch.review.ready(t.space);
    const view = ready.find((v) => v.id === f.child.id)!;
    expect(view).toMatchObject({
      leadThreadId: f.leadThreadId,
      kind: "stacked",
      state: "reported",
      closed: false,
      reviewItemId: null,
    });
    expect(view.files).toBeGreaterThan(0);
    // No review item: the ready child is not in the item list.
    expect((await t.orch.review.list(t.space)).some((v) => v.child.id === f.child.id)).toBe(false);

    const r = await t.orch.merge(t.space, f.child.id, { by: by(t) });
    expect(r.outcome).toBe("merged");
    expect((await t.orch.review.ready(t.space)).some((v) => v.id === f.child.id)).toBe(false);
  });

  it("a second decision on one item is not_open; the wrong decision for the kind is wrong_kind", async () => {
    const { item } = await inReview(t);
    await expect(
      t.orch.review.decide(t.space, item.id, { decision: "done", by: by(t) }),
    ).rejects.toMatchObject({ code: "wrong_kind" });
    await t.orch.review.decide(t.space, item.id, { decision: "reject", by: by(t) });
    await expect(
      t.orch.review.decide(t.space, item.id, { decision: "approve", by: by(t) }),
    ).rejects.toMatchObject({ code: "not_open" });
    await expect(
      t.orch.review.decide(t.space, "00000000-0000-4000-8000-000000000000", {
        decision: "approve",
        by: by(t),
      }),
    ).rejects.toBeInstanceOf(EngineError);
  });

  it("reject closes the child, keeps its branch and tells the lead with the owner's note", async () => {
    const { f, item } = await inReview(t);
    const r = await t.orch.review.decide(t.space, item.id, {
      decision: "reject",
      note: "Too much at once.",
      by: by(t),
    });
    expect(r.outcome).toBeNull();
    expect(r.item).toMatchObject({ state: "rejected", note: "Too much at once." });
    const row = (await childRow(t, f.child.id))!;
    expect(row.state).toBe("rejected");
    expect(row.closedAt).not.toBeNull();
    expect(existsSync(f.childDir)).toBe(false);
    expect(gitIn(f.mirror, "rev-parse", `refs/heads/${f.childBranch}`)).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(path.join(f.leadDir, "big.txt"))).toBe(false);
    expect(row.report).toContain(`The owner rejected the merge of ${f.child.title}.`);
    expect(row.report).toContain("Too much at once.");
  });

  it("send back delivers the owner's note to the child, which works and reports again", async () => {
    const { f, item } = await inReview(t);
    t.script(f.kid, fakeScripts.reply("fixed it"));
    const r = await t.orch.review.decide(t.space, item.id, {
      decision: "send_back",
      note: "Split big.txt in two.",
      by: by(t),
    });
    expect(r.item.state).toBe("sent_back");
    await t.settle();
    const msgs = await listSessionMessages(
      t.space,
      (await ensureCurrentSegment(t.space, f.child.childThreadId)).id,
    );
    const note = msgs.find((m) => m.text.includes("Split big.txt in two."))!;
    expect(note.text).toContain("The owner sent your work back with this note:");
    expect(note.text).toContain("Fix it and report again.");
    const row = await until(async () => {
      const c = await childRow(t, f.child.id);
      return c?.state === "reported" && c.report?.includes("fixed it") ? c : null;
    }, "the child to report again");
    expect(row.closedAt).toBeNull();
    // The item is decided: a new merge_child makes a new one.
    expect(await getLiveReviewItem(t.space, f.child.id)).toBeNull();
  });

  it("no tool decides an item: the lead's tools are the eight of orchestration", () => {
    expect(t.orch.extension.hostTools!.map((h) => h.name).sort()).toEqual(
      [
        "children",
        "merge_child",
        "message_child",
        "run_checks",
        "spawn",
        "stop_child",
        "sync_child",
        "work_status",
      ].sort(),
    );
  });

  it("spawn names the task's first line whole: the run log redacts the summary, then cuts it", () => {
    // An obviously fake key across the old 80-character cut stays whole for the redactor.
    const task = `${"x".repeat(70)} sk-fake-not-a-real-key-0000\nmore`;
    const spawn = t.orch.extension.hostTools!.find((h) => h.name === "spawn")!;
    expect(spawn.summarize!({ task })).toBe(`Spawning: ${"x".repeat(70)} sk-fake-not-a-real-key-0000`);
  });

  it("approve while the lead runs is queued, and merges when the lead goes idle", async () => {
    const { f, item } = await inReview(t);
    const h = hangScript();
    t.script(f.lead, h.script);
    const busy = await t.ask(f.lead);
    await h.playing;
    const r = await t.orch.review.decide(t.space, item.id, { decision: "approve", by: by(t) });
    expect(r.outcome).toBe("queued");
    expect(r.item.state).toBe("approved");
    expect(existsSync(path.join(f.leadDir, "big.txt"))).toBe(false);

    await t.engine.runs.stop(t.space, busy.runId, by(t));
    await t.done(busy.runId);
    await until(async () => (await childRow(t, f.child.id))?.state === "merged", "the merge");
    await t.settle();
    expect(read(f.leadDir, "big.txt")).toBe(lines(1001));
    expect((await getReviewItem(t.space, item.id))!.state).toBe("done");
  });

  it("the owner writing to a child in review withdraws its item", async () => {
    const { f, item } = await inReview(t);
    t.script(f.kid, fakeScripts.reply("more work"));
    await t.engine.threads.send(t.space, f.child.childThreadId, {
      text: "also do this",
      origin: owner(t.ownerId),
    });
    await t.settle();
    const after = (await getReviewItem(t.space, item.id))!;
    expect(after).toMatchObject({ state: "done", note: "The child changed after the request." });
    const row = (await childRow(t, f.child.id))!;
    expect(row.state).toBe("reported");
    await expect(
      t.orch.review.decide(t.space, item.id, { decision: "approve", by: by(t) }),
    ).rejects.toMatchObject({ code: "not_open" });
  });

  it("approve after the child changed is changed: nothing is merged", async () => {
    const { f, item } = await inReview(t);
    put(f.childDir, "later.txt", "after the request\n");
    const r = await t.orch.review.decide(t.space, item.id, { decision: "approve", by: by(t) });
    expect(r.outcome).toBe("changed");
    expect(r.item).toMatchObject({ state: "done", note: "The child changed after the request." });
    expect((await childRow(t, f.child.id))!.state).toBe("reported");
    expect(existsSync(path.join(f.leadDir, "big.txt"))).toBe(false);
  });
});

describe.skipIf(!reachable)("the owner's merge button", () => {
  let db: TestDb;
  let t: Crew;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), orchestration: { reportBatchMs: 50 } });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  it("merges a child within the limits", async () => {
    const f = await family(t);
    put(f.childDir, "small.txt", "small\n");
    const r = await t.orch.merge(t.space, f.child.id, { by: by(t) });
    expect(r.outcome).toBe("merged");
    expect(r.child).toMatchObject({ state: "merged", closed: true });
    expect(read(f.leadDir, "small.txt")).toBe("small\n");
  });

  it("over a limit it opens a review item with the reasons and owner, and merges nothing (B4)", async () => {
    const f = await family(t);
    put(f.childDir, ".github/workflows/ci.yml", "on: push\n");
    const seen: string[] = [];
    const off = t.kernel.events.on("review.requested", (e) => void seen.push(e.reviewItemId));
    const r = await t.orch.merge(t.space, f.child.id, { by: by(t) });
    void off.dispose();
    expect(r.outcome).toBe("in_review");
    expect(r.child.state).toBe("in_review");
    const item = (await getLiveReviewItem(t.space, f.child.id))!;
    expect(item.state).toBe("open");
    expect(item.reasons).toContain("ci");
    expect(item.reasons.at(-1)).toBe("owner");
    expect(r.child.reviewItemId).toBe(item.id);
    expect(seen).toEqual([item.id]);
    expect(existsSync(path.join(f.leadDir, ".github"))).toBe(false);

    // Pressing merge again answers the open item, as approving it on the review screen does.
    const again = await t.orch.merge(t.space, f.child.id, { by: by(t) });
    expect(again.outcome).toBe("merged");
    expect(read(f.leadDir, ".github/workflows/ci.yml")).toBe("on: push\n");
  });

  it("waits for a running lead (queued), refuses a busy child and a closed one", async () => {
    const f = await family(t);
    put(f.childDir, "q.txt", "q\n");
    const h = hangScript();
    t.script(f.lead, h.script);
    const busy = await t.ask(f.lead);
    await h.playing;
    const r = await t.orch.merge(t.space, f.child.id, { by: by(t) });
    expect(r.outcome).toBe("queued");
    await t.engine.runs.stop(t.space, busy.runId, by(t));
    await t.done(busy.runId);
    await until(async () => (await childRow(t, f.child.id))?.state === "merged", "the merge");
    await expect(t.orch.merge(t.space, f.child.id, { by: by(t) })).rejects.toMatchObject({
      code: "closed",
    });

    const g = await family(t);
    t.script(g.kid, fakeScripts.hang());
    await t.engine.threads.send(t.space, g.child.childThreadId, {
      text: "keep going",
      origin: owner(t.ownerId),
    });
    await until(
      async () => (await childRow(t, g.child.id))?.state === "running",
      "the child to run",
    );
    await expect(t.orch.merge(t.space, g.child.id, { by: by(t) })).rejects.toMatchObject({
      code: "child_busy",
    });
    await t.orch.stop(t.space, g.child.id, { discard: true, by: by(t) });
    await t.settle();
  });
});

describe.skipIf(!reachable)("an independent child", () => {
  let db: TestDb;
  let t: Crew;
  let restoreOpenPr: () => void;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), orchestration: { reportBatchMs: 50 } });
    // A fake GitHub: the push goes to a bare repository on disk, the pull request is "opened".
    const ws = t.engine.internals.deps.workspaces;
    const real = ws.openPr.bind(ws);
    ws.openPr = (i) =>
      Promise.resolve({
        url: `https://github.com/acme/repo/pull/${i.branch.length}`,
        compareUrl: null,
        number: i.branch.length,
      });
    restoreOpenPr = () => {
      ws.openPr = real;
    };
  });
  afterAll(async () => {
    restoreOpenPr?.();
    await t?.dispose();
    await db?.cleanup();
  });

  async function independent() {
    const remote = path.join(t.dataDir, "remotes", `${Math.random().toString(36).slice(2)}.git`);
    mkdirSync(remote, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await updateWorkspace(t.space, t.ws.id, { remoteUrl: remote });
    const f = await family(t, { base: "branch" });
    expect(f.child.kind).toBe("independent");
    put(f.childDir, "feature.txt", "independent work\n");
    await leadRun(t, f.lead, [merge(f)]);
    return { f, remote };
  }
  const proposals = () => t.orch.proposals;
  /** The child's pull request proposal, on its lead's chat. */
  const proposalOf = async (f: Family) =>
    (await proposals().forThread(t.space, f.leadThreadId)).find(
      (p) => p.source.threadId === f.child.childThreadId,
    );

  it("asks for a pull request, is pr_open once approved, and closes when ticked off", async () => {
    const { f, remote } = await independent();
    const out = outputOf<MergeChildOutput>(lastResult(t, "merge_child", f.child.id));
    expect(out).toMatchObject({
      state: "in_review",
      message: "The owner was asked to approve the pull request.",
    });
    await leadRun(t, f.lead, [merge(f)]);
    expect(refusalOf(lastResult(t, "merge_child", f.child.id)).reason).toBe("in_review");

    // A proposal on the lead's chat, not a card in the child's: nothing waits in the child's chat.
    expect(
      await t.engine.approvals.list(t.space, { status: "pending", threadId: f.child.childThreadId }),
    ).toEqual([]);
    const proposal = await proposalOf(f);
    expect(proposal).toMatchObject({
      state: "proposed",
      leadThreadId: f.leadThreadId,
      childId: f.child.id,
      baseKind: "folder",
      baseBranch: "main",
      proposedBy: "agent",
      textBy: "agent",
    });
    const decided = await proposals().decide(t.space, proposal!.id, {
      decision: "approve",
      seen: { tipSha: proposal!.tipSha, textVersion: proposal!.textVersion },
      by: by(t),
    });
    expect(decided.outcome).toBe("publishing");
    const row = await until(async () => {
      const c = await childRow(t, f.child.id);
      return c?.state === "pr_open" ? c : null;
    }, "the pull request");
    expect(row.prUrl).toMatch(/^https:\/\/github\.com\/acme\/repo\/pull\//);
    // The child's branch lands as polvo/<slug of its title>; agent/* stays local (office plan, 13).
    expect(gitIn(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads")).toMatch(
      /^polvo\/[a-z0-9-]+$/,
    );
    const item = await until(
      () => getLiveReviewItem(t.space, f.child.id, "pull_request"),
      "the pull request item",
    );
    expect(item).toMatchObject({ state: "open", reasons: ["pull_request"] });
    await t.settle();
    expect((await childRow(t, f.child.id))!.report).toContain("The pull request for");

    await expect(
      t.orch.review.decide(t.space, item.id, { decision: "approve", by: by(t) }),
    ).rejects.toMatchObject({ code: "wrong_kind" });
    const done = await t.orch.review.decide(t.space, item.id, { decision: "done", by: by(t) });
    expect(done.item.state).toBe("done");
    const closed = (await childRow(t, f.child.id))!;
    expect(closed).toMatchObject({ state: "pr_open" });
    expect(closed.closedAt).not.toBeNull();
    expect(existsSync(f.childDir)).toBe(false);
  });

  /** A child whose pull request Polvo opened: the proposal approved, pr_open, an item to tick. */
  async function polvoOpenedPull() {
    const { f } = await independent();
    const proposal = (await proposalOf(f))!;
    await proposals().decide(t.space, proposal.id, {
      decision: "approve",
      seen: { tipSha: proposal.tipSha, textVersion: proposal.textVersion },
      by: by(t),
    });
    await until(async () => {
      const c = await childRow(t, f.child.id);
      return c?.state === "pr_open" ? c : null;
    }, "the pull request");
    const item = await until(
      () => getLiveReviewItem(t.space, f.child.id, "pull_request"),
      "the pull request item",
    );
    await until(
      async () => ((await proposals().get(t.space, proposal.id))?.state === "open" ? true : null),
      "the open proposal",
    );
    await t.settle();
    return { f, proposal, item };
  }

  it("closes the child and resolves its item once its pull request is merged on GitHub, with no tick (#499)", async () => {
    const { f, proposal, item } = await polvoOpenedPull();
    await proposals().settle(t.space, proposal.id, { merged: true });
    // The item is resolved before the child closes: wait on the item, then on the close.
    await until(async () => {
      const i = await getReviewItem(t.space, item.id);
      return i?.state === "done" ? i : null;
    }, "the resolved item");
    const row = await until(async () => {
      const c = await childRow(t, f.child.id);
      return c?.closedAt ? c : null;
    }, "the close");
    expect(row.state).toBe("pr_open");
    expect(existsSync(f.childDir)).toBe(false);
    expect(await getLiveReviewItem(t.space, f.child.id)).toBeNull();
    await t.settle();
    expect((await childRow(t, f.child.id))!.report).toContain(
      `${f.child.title} is closed: its pull request is merged.`,
    );
  });

  it("a merged pull request leaves a child alone when another proposal of it came in meanwhile (#499)", async () => {
    const { f, proposal, item } = await polvoOpenedPull();
    // One live proposal per chat and folder (`pr_proposals_live_uq`): a second one can only come
    // in once the first is merged, before the child is ended in the background. This listener
    // proposes again at that moment, before the orchestration's task reads the child.
    const raw = (await getProposal(t.space, proposal.id))!;
    let second: string | null = null;
    const race = proposals().onChanged(async (space, change) => {
      if (change.proposal.id !== proposal.id || change.to !== "merged") return;
      const row = await createProposal(space, {
        leadThreadId: raw.leadThreadId,
        sourceThreadId: raw.sourceThreadId,
        sessionId: raw.sessionId,
        workspaceId: raw.workspaceId,
        childId: raw.childId,
        parentId: null,
        branch: raw.branch,
        remoteBranch: null,
        baseKind: raw.baseKind as "stack" | "folder",
        baseBranch: raw.baseBranch,
        tipSha: raw.tipSha,
        baseSha: raw.baseSha,
        title: "Second go",
        body: "More.",
        files: 1,
        lines: 1,
        reasons: [],
        proposedBy: "agent",
        runId: null,
      });
      second = row.id;
    });
    try {
      await proposals().settle(t.space, proposal.id, { merged: true });
      await t.settle();
    } finally {
      void race.dispose();
    }
    expect(second).not.toBeNull();
    expect(await childRow(t, f.child.id)).toMatchObject({ closedAt: null });
    expect(existsSync(f.childDir)).toBe(true);
    expect(await getReviewItem(t.space, item.id)).toMatchObject({ state: "open" });
    expect((await getProposal(t.space, second!))!.state).toBe("proposed");
  });

  it("gives the child back to its lead and resolves its item when its pull request is closed unmerged (#499)", async () => {
    const { f, proposal, item } = await polvoOpenedPull();
    await proposals().settle(t.space, proposal.id, { merged: false });
    const row = await until(async () => {
      const c = await childRow(t, f.child.id);
      return c?.state === "reported" ? c : null;
    }, "the end of its pull request");
    expect(row.closedAt).toBeNull();
    expect(existsSync(f.childDir)).toBe(true);
    await until(async () => {
      const i = await getReviewItem(t.space, item.id);
      return i?.state === "done" ? i : null;
    }, "the resolved item");
    await t.settle();
    expect((await childRow(t, f.child.id))!.report).toContain("closed without being merged");
  });

  it("goes back to reported when the owner rejects the pull request", async () => {
    const { f } = await independent();
    const proposal = await proposalOf(f);
    await proposals().decide(t.space, proposal!.id, {
      decision: "reject",
      note: "Not this one.",
      by: by(t),
    });
    const row = await until(async () => {
      const c = await childRow(t, f.child.id);
      return c?.state === "reported" ? c : null;
    }, "the rejection");
    await t.settle();
    const report = (await childRow(t, f.child.id))!.report;
    expect(report).toContain("the owner rejected it");
    expect(report).toContain("Not this one.");
    expect(row.closedAt).toBeNull();
    expect((await proposals().get(t.space, proposal!.id))!.state).toBe("rejected");
  });

  it("a refused push whose commit already landed opens nothing: no pull request item, nothing says it is open (#224)", async () => {
    const ws = t.engine.internals.deps.workspaces;
    const real = ws.landedPr.bind(ws);
    ws.landedPr = () =>
      Promise.resolve({ ok: true, value: { number: 189, url: "https://github.com/acme/repo/pull/189" } });
    try {
      const { f, remote } = await independent();
      const proposal = (await proposalOf(f))!;
      // Its branch on GitHub holds a commit the child does not have: the push is refused.
      const theirs = gitIn(
        remote,
        "-c",
        "user.name=Loop",
        "-c",
        "user.email=loop@example.com",
        "commit-tree",
        "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
        "-m",
        "elsewhere",
      );
      gitIn(remote, "update-ref", `refs/heads/${proposal.branch}`, theirs);
      await updateProposal(t.space, proposal.id, { remoteBranch: proposal.branch }, { states: ["proposed"] });
      await proposals().decide(t.space, proposal.id, {
        decision: "approve",
        seen: { tipSha: proposal.tipSha, textVersion: proposal.textVersion },
        by: by(t),
      });
      await proposals().idle();
      await t.settle();
      expect(await proposals().get(t.space, proposal.id)).toMatchObject({ state: "merged", prNumber: 189 });
      expect(gitIn(remote, "rev-parse", `refs/heads/${proposal.branch}`)).toBe(theirs);
      // The pull request is merged already: the child is closed (#499), nothing waits on the
      // owner, and the lead is not told that a pull request is open.
      const child = await until(async () => {
        const c = await childRow(t, f.child.id);
        return c?.closedAt ? c : null;
      }, "the close");
      expect(await getLiveReviewItem(t.space, f.child.id, "pull_request")).toBeNull();
      expect(child.report ?? "").not.toContain("is open");
    } finally {
      ws.landedPr = real;
    }
  });

  it("tells the owner whether a pull request can be opened, and whether the child changed anything", async () => {
    // `independent()` committed the child's file when it asked for the pull request.
    const { f } = await independent();
    const viewOf = async (fam: Family) =>
      (await t.orch.children(t.space, fam.leadThreadId)).find((v) => v.id === fam.child.id)!;
    expect(await viewOf(f)).toMatchObject({ files: 0, canOpenPr: true });
    expect((await viewOf(f)).commits).toBeGreaterThan(0);
    // A child that wrote nothing: no files, no commits, nothing to merge.
    const idle = await family(t, { base: "branch" });
    expect(await viewOf(idle)).toMatchObject({ files: 0, commits: 0, canOpenPr: true });
    // Without a remote there is no pull request to offer.
    await updateWorkspace(t.space, t.ws.id, { remoteUrl: null });
    expect(await viewOf(idle)).toMatchObject({ canOpenPr: false });
  });
});

describe.skipIf(!reachable)("an approved merge across a restart", () => {
  let db: TestDb;
  let before: Crew;
  let t: Crew;

  beforeAll(async () => {
    db = await openTestDb();
  });
  afterAll(async () => {
    await t?.dispose();
    await before?.dispose();
    await db?.cleanup();
  });

  it("merges after the restart when the lead was running at approval time", async () => {
    const space = await db.space();
    before = await startCrew({ space, orchestration: { reportBatchMs: 50 } });
    const { f, item } = await inReview(before);
    const h = hangScript();
    before.script(f.lead, h.script);
    await before.ask(f.lead);
    await h.playing;
    const r = await before.orch.review.decide(before.space, item.id, {
      decision: "approve",
      by: { userId: before.ownerId },
    });
    expect(r.outcome).toBe("queued");
    before.orch.dispose();
    before.crash();

    t = await startCrew({
      space,
      dataDir: before.dataDir,
      ws: before.ws,
      orchestration: { reportBatchMs: 50 },
    });
    await until(
      async () => (await childRow(t, f.child.id))?.state === "merged",
      "the merge after the restart",
    );
    await t.settle();
    expect(read(f.leadDir, "big.txt")).toBe(lines(1001));
    expect((await getReviewItem(t.space, item.id))!.state).toBe("done");
  });
});
