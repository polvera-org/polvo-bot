// An independent child that opened its pull request itself (issue 193): the work watcher records
// it in `session_work`, and `linkPull` moves the child as `onPublished` does for one Polvo opened:
// its `pr_url`, the state `pr_open`, closed by itself once merged. The owner's queue has no entry
// for it before or after (#517), the lead hears it once, and nobody is asked to tick anything off.
// One Polvo opened ends the same way: merged closes it, closed gives it back to its lead (#499).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createChild,
  createReviewItem,
  ensureCurrentSegment,
  getLiveReviewItem,
  getReviewItem,
  setChildState,
  updateWorkspace,
  upsertSessionWork,
} from "@polvo/db";
import type { Message, WorkPrState } from "@polvo/db";

import { createReviewQueue, proposalSource, reviewItemSource } from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { childRow, family, gitIn, put, startCrew } from "./support.js";
import type { Crew, Family } from "./support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const notesIn = (messages: Message[], title: string) =>
  messages.filter(
    (m) =>
      m.authorKind === "system" &&
      (m.card as { kind?: string } | null)?.kind === "child_note" &&
      (m.text ?? "").includes(`pull request for ${title}`),
  );

describe.skipIf(!reachable)("a pull request a child opened itself", () => {
  let db: TestDb;
  let t: Crew;
  let n = 0;

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), orchestration: { reportBatchMs: 50 } });
    // Somewhere to push: an independent child can open a pull request.
    const remote = path.join(t.dataDir, "remotes", "origin.git");
    mkdirSync(remote, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await updateWorkspace(t.space, t.ws.id, { remoteUrl: remote });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  /** An independent child that reported with work in its copy. */
  async function independent(o: { autonomy?: boolean } = {}): Promise<Family> {
    const kid = await t.member("Kid", o.autonomy ? { autonomy: true } : {});
    const lead = await t.lead();
    await t.line(lead, kid);
    const f = await family(t, { base: "branch", lead, kid });
    expect(f.child.kind).toBe("independent");
    put(f.childDir, "feature.txt", "independent work\n");
    return f;
  }

  /** What the watcher writes when GitHub has the child's pull request. */
  async function pullOf(f: Family, state: WorkPrState | null) {
    const s = await ensureCurrentSegment(t.space, f.child.childThreadId);
    n += 1;
    const url = `https://github.com/acme/repo/pull/${n}`;
    await upsertSessionWork(t.space, s.id, s.workspaceId!, {
      remoteBranch: `polvo/${n}`,
      prNumber: state ? n : null,
      prUrl: state ? url : null,
      prState: state,
    });
    return { sessionId: s.id, url };
  }

  /** The child's entry in the owner's queue, from the lead's children's sources. */
  const entryOf = async (childId: string) =>
    (
      await createReviewQueue([
        reviewItemSource(t.orch.review),
        proposalSource(t.orch.proposals, t.engine.approvals),
      ]).list(t.space)
    ).find((e) => e.sourceId === childId);
  const notes = async (f: Family) => notesIn(await t.messages(f.leadThreadId), f.child.title);

  it("an open pull request moves a reported child to pr_open with its link, and no entry shows", async () => {
    const f = await independent();
    expect(await entryOf(f.child.id)).toBeUndefined();
    const { sessionId, url } = await pullOf(f, "open");

    await t.orch.linkPull(t.space, sessionId);
    const row = (await childRow(t, f.child.id))!;
    expect(row).toMatchObject({ state: "pr_open", prUrl: url, closedAt: null });
    expect(await entryOf(f.child.id)).toBeUndefined();
    // Nobody was asked: nothing to tick off.
    expect(await getLiveReviewItem(t.space, f.child.id, "pull_request")).toBeNull();
    await t.settle();
    const told = await notes(f);
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toContain(`The pull request for ${f.child.title} is open: ${url}`);

    // Again: nothing changes, and the lead hears nothing more.
    await t.orch.linkPull(t.space, sessionId);
    await t.settle();
    expect(await childRow(t, f.child.id)).toMatchObject({ state: "pr_open", prUrl: url });
    expect(await notes(f)).toHaveLength(1);
  });

  it("asks the owner nothing for a child with no pull request on GitHub, whether it works without asking or not (#517)", async () => {
    for (const autonomy of [false, true]) {
      const f = await independent({ autonomy });
      const { sessionId } = await pullOf(f, null);
      await t.orch.linkPull(t.space, sessionId);
      expect(await childRow(t, f.child.id)).toMatchObject({ state: "reported", prUrl: null });
      expect(await entryOf(f.child.id)).toBeUndefined();
      expect(await getLiveReviewItem(t.space, f.child.id)).toBeNull();
    }
  });

  it("a merged pull request closes the child: its copy goes, its branch stays", async () => {
    const f = await independent();
    const { sessionId, url } = await pullOf(f, "merged");
    await t.orch.linkPull(t.space, sessionId);
    const row = (await childRow(t, f.child.id))!;
    expect(row).toMatchObject({ state: "pr_open", prUrl: url });
    expect(row.closedAt).not.toBeNull();
    expect(existsSync(f.childDir)).toBe(false);
    expect(gitIn(f.mirror, "rev-parse", "--verify", `refs/heads/${f.childBranch}`)).toMatch(
      /^[0-9a-f]{40}$/,
    );
    expect(await entryOf(f.child.id)).toBeUndefined();
    expect(await getLiveReviewItem(t.space, f.child.id, "pull_request")).toBeNull();
    await t.settle();
    const told = (await t.messages(f.leadThreadId))
      .filter((m) => (m.card as { kind?: string } | null)?.kind === "child_note")
      .map((m) => m.text ?? "")
      .join("\n");
    expect(told).toContain(`The pull request for ${f.child.title} is merged: ${url}`);
    expect(told).toContain(`${f.child.title} is closed: its pull request is merged.`);

    // Closed: a repeat does nothing.
    await t.orch.linkPull(t.space, sessionId);
    expect((await childRow(t, f.child.id))!.closedAt).toEqual(row.closedAt);
  });

  it("an open pull request that is later merged closes the child then", async () => {
    const f = await independent();
    const { sessionId } = await pullOf(f, "open");
    await t.orch.linkPull(t.space, sessionId);
    expect((await childRow(t, f.child.id))!.closedAt).toBeNull();
    await pullOf(f, "merged");
    await t.orch.linkPull(t.space, sessionId);
    expect((await childRow(t, f.child.id))!.closedAt).not.toBeNull();
  });

  it("closes a child whose pull request Polvo opened once it is merged, and resolves its item (#499)", async () => {
    const f = await independent();
    const { sessionId, url } = await pullOf(f, "merged");
    // What `onPublished` leaves: pr_open, the link, a pull request item to tick off.
    await setChildState(t.space, f.child.id, "pr_open", { patch: { prUrl: url } });
    const item = await createReviewItem(t.space, {
      kind: "pull_request",
      childId: f.child.id,
      reasons: ["pull_request"],
      files: 0,
      lines: 0,
      childSha: null,
      leadSha: null,
    });
    await t.orch.linkPull(t.space, sessionId, { was: "open" });
    const row = (await childRow(t, f.child.id))!;
    expect(row).toMatchObject({ state: "pr_open", prUrl: url });
    expect(row.closedAt).not.toBeNull();
    expect(existsSync(f.childDir)).toBe(false);
    // Nothing is left to tick off: the item is done, and no entry waits on the owner.
    expect(await getLiveReviewItem(t.space, f.child.id, "pull_request")).toBeNull();
    expect(await getReviewItem(t.space, item.id)).toMatchObject({ state: "done" });
    expect(await entryOf(f.child.id)).toBeUndefined();
    await t.settle();
    const told = (await t.messages(f.leadThreadId))
      .filter((m) => (m.card as { kind?: string } | null)?.kind === "child_note")
      .map((m) => m.text ?? "")
      .join("\n");
    expect(told).toContain(`${f.child.title} is closed: its pull request is merged.`);
  });

  it("puts its item back when the child cannot be closed, and the next read closes it (#499)", async () => {
    const f = await independent();
    const { sessionId, url } = await pullOf(f, "merged");
    await polvoOpened(f, url);
    const item = (await getLiveReviewItem(t.space, f.child.id, "pull_request"))!;
    const ws = t.engine.internals.deps.workspaces;
    const real = ws.removeChild.bind(ws);
    ws.removeChild = () => Promise.reject(new Error("disk went away"));
    try {
      await t.orch.linkPull(t.space, sessionId, { was: "open" });
    } finally {
      ws.removeChild = real;
    }
    // Not closed: the item waits as before, never resolved against an open child.
    expect(await childRow(t, f.child.id)).toMatchObject({ state: "pr_open", closedAt: null });
    expect(await getReviewItem(t.space, item.id)).toMatchObject({ state: "open" });
    await t.orch.linkPull(t.space, sessionId, { was: "open" });
    expect((await childRow(t, f.child.id))!.closedAt).not.toBeNull();
    expect(await getReviewItem(t.space, item.id)).toMatchObject({ state: "done" });
  });

  it("resolves a pull request item left live on a closed child once its pull request ended (#499)", async () => {
    const f = await independent();
    const { sessionId, url } = await pullOf(f, "merged");
    await polvoOpened(f, url);
    // What a close before #499 (or a crash between two writes) left: closed, its item live.
    await setChildState(t.space, f.child.id, "pr_open", { patch: { closedAt: new Date() } });
    const item = (await getLiveReviewItem(t.space, f.child.id, "pull_request"))!;
    await t.orch.linkPull(t.space, sessionId, { was: "merged" });
    expect(await getReviewItem(t.space, item.id)).toMatchObject({ state: "done" });
    expect(await entryOf(f.child.id)).toBeUndefined();
  });

  /** What `onPublished` leaves for a pull request Polvo opened: pr_open, its link, an item. */
  async function polvoOpened(f: Family, url: string) {
    await setChildState(t.space, f.child.id, "pr_open", { patch: { prUrl: url } });
    await createReviewItem(t.space, {
      kind: "pull_request",
      childId: f.child.id,
      reasons: ["pull_request"],
      files: 0,
      lines: 0,
      childSha: null,
      leadSha: null,
    });
  }

  it("does not tell the lead again that a pull request Polvo opened is open on the watcher's first read", async () => {
    const f = await independent();
    const { sessionId, url } = await pullOf(f, "open");
    await polvoOpened(f, url);
    // The watcher's first read of it: no state before.
    await t.orch.linkPull(t.space, sessionId, { was: null });
    await t.settle();
    expect(await notes(f)).toHaveLength(0);
    expect(await childRow(t, f.child.id)).toMatchObject({ state: "pr_open", prUrl: url });

    // Its link as `onPublished` had it differs from the watcher's: the link moves, no note.
    const g = await independent();
    const other = await pullOf(g, "open");
    await polvoOpened(g, `${other.url}/`);
    await t.orch.linkPull(t.space, other.sessionId, { was: null });
    await t.settle();
    expect(await notes(g)).toHaveLength(0);
    expect(await childRow(t, g.child.id)).toMatchObject({ state: "pr_open", prUrl: other.url });
  });

  it("a pull request Polvo opened closed without merging gives the child back to its lead and resolves its item (#499)", async () => {
    const f = await independent();
    const { sessionId, url } = await pullOf(f, "open");
    await polvoOpened(f, url);
    const item = (await getLiveReviewItem(t.space, f.child.id, "pull_request"))!;
    await t.orch.linkPull(t.space, sessionId, { was: null });
    const s = await ensureCurrentSegment(t.space, f.child.childThreadId);
    await upsertSessionWork(t.space, s.id, s.workspaceId!, { prState: "closed" });
    await t.orch.linkPull(t.space, sessionId, { was: "open" });
    expect(await childRow(t, f.child.id)).toMatchObject({
      state: "reported",
      prUrl: url,
      closedAt: null,
    });
    expect(existsSync(f.childDir)).toBe(true);
    expect(await getReviewItem(t.space, item.id)).toMatchObject({ state: "done" });
    expect(await entryOf(f.child.id)).toBeUndefined();
    await t.settle();
    const told = await notes(f);
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toContain(`closed without being merged: ${url}`);

    // The next read of the same closed pull request does not move it back to pr_open.
    await t.orch.linkPull(t.space, sessionId, { was: "closed" });
    expect(await childRow(t, f.child.id)).toMatchObject({ state: "reported", closedAt: null });
  });

  it("a first read of an open pull request on a child that already has it tells the lead nothing more", async () => {
    const f = await independent();
    const { sessionId } = await pullOf(f, "open");
    await t.orch.linkPull(t.space, sessionId);
    await t.settle();
    expect(await notes(f)).toHaveLength(1);
    // A restarted watcher reads it again with no state before.
    await t.orch.linkPull(t.space, sessionId, { was: null });
    await t.settle();
    expect(await notes(f)).toHaveLength(1);
  });

  it("a pull request closed without merging leaves an ended child as it is, with its link and no entry", async () => {
    const f = await independent();
    const { sessionId, url } = await pullOf(f, "closed");
    await t.orch.linkPull(t.space, sessionId);
    expect(await childRow(t, f.child.id)).toMatchObject({
      state: "reported",
      prUrl: url,
      closedAt: null,
    });
    expect(existsSync(f.childDir)).toBe(true);
    expect(await entryOf(f.child.id)).toBeUndefined();
    await t.settle();
    const told = await notes(f);
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toContain(
      `The pull request for ${f.child.title} was closed without being merged: ${url}`,
    );
  });

  it("tells the lead when the watcher sees an open pull request closed without merging", async () => {
    const f = await independent();
    const { sessionId, url } = await pullOf(f, "open");
    await t.orch.linkPull(t.space, sessionId);
    await t.settle();
    expect(await notes(f)).toHaveLength(1);
    const s = await ensureCurrentSegment(t.space, f.child.childThreadId);
    await upsertSessionWork(t.space, s.id, s.workspaceId!, { prState: "closed" });
    await t.orch.linkPull(t.space, sessionId, { was: "open" });
    await t.settle();
    const told = await notes(f);
    expect(told).toHaveLength(2);
    expect(told[1]!.text).toContain(`closed without being merged: ${url}`);
    // Its pull request no longer open: the child is its lead's again.
    expect(await childRow(t, f.child.id)).toMatchObject({ state: "reported", closedAt: null });
    // The same read again (no change of state): no note.
    await t.orch.linkPull(t.space, sessionId, { was: "closed" });
    await t.settle();
    expect(await notes(f)).toHaveLength(2);
  });

  it("does not move a stacked, a scratch, a closed or a running child; the running one gets the link only", async () => {
    // Stacked.
    const stacked = await family(t);
    expect(stacked.child.kind).toBe("stacked");
    const s1 = await pullOf(stacked, "merged");
    await t.orch.linkPull(t.space, s1.sessionId);
    expect(await childRow(t, stacked.child.id)).toMatchObject({
      state: "reported",
      prUrl: null,
      closedAt: null,
    });

    // Closed.
    const closed = await independent();
    await setChildState(t.space, closed.child.id, "stopped", { patch: { closedAt: new Date() } });
    const s2 = await pullOf(closed, "open");
    await t.orch.linkPull(t.space, s2.sessionId);
    expect(await childRow(t, closed.child.id)).toMatchObject({ state: "stopped", prUrl: null });

    // Running: the link only, its own run decides its state.
    const running = await independent();
    await setChildState(t.space, running.child.id, "running");
    const s3 = await pullOf(running, "merged");
    await t.orch.linkPull(t.space, s3.sessionId);
    expect(await childRow(t, running.child.id)).toMatchObject({
      state: "running",
      prUrl: s3.url,
      closedAt: null,
    });
    await setChildState(t.space, running.child.id, "reported");

    // Scratch: a row on a chat that has the folder's pull request.
    const lead = await t.lead();
    const kid = await t.member("Scratch kid");
    const leadRef = await t.engine.threads.open(t.space, lead.id);
    const thread = await t.engine.threads.create(t.space, kid.id, {
      origin: "child",
      parentThreadId: leadRef.threadId,
      title: "scratch",
    });
    const scratch = await createChild(t.space, {
      parentThreadId: leadRef.threadId,
      childThreadId: thread.threadId,
      kind: "scratch",
      title: "scratch",
      task: "think",
      baseSha: null,
      grants: { tools: [], credentials: [] },
      spawnedByRunId: null,
    });
    await setChildState(t.space, scratch.id, "reported");
    const seg = await ensureCurrentSegment(t.space, thread.threadId);
    await upsertSessionWork(t.space, seg.id, t.ws.id, {
      prNumber: 999,
      prUrl: "https://github.com/acme/repo/pull/999",
      prState: "merged",
    });
    await t.orch.linkPull(t.space, seg.id);
    expect(await childRow(t, scratch.id)).toMatchObject({
      state: "reported",
      prUrl: null,
      closedAt: null,
    });
  });

  it("start-up links and closes a reported child whose pull request is already merged", async () => {
    const f = await independent();
    const { url } = await pullOf(f, "merged");
    // What the API's start-up does: every extension's `spaceOpened`.
    await t.engine.openSpace(t.space);
    await t.settle();
    const row = (await childRow(t, f.child.id))!;
    expect(row).toMatchObject({ state: "pr_open", prUrl: url });
    expect(row.closedAt).not.toBeNull();
    expect(await entryOf(f.child.id)).toBeUndefined();
  });
});
