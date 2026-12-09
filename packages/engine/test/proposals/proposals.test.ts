// Pull request proposals (pr-proposals design 2.3 to 2.5, 5): propose, pin, approve, publish; a
// moved tip is re-pinned and needs a fresh approval; stacks publish bottom-up on the lower branch;
// a lower proposal that will not land blocks the upper; the CI guard reads the pull request's real
// base; a row left publishing by a crash is recovered; text is made inert before it is stored.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  deleteAgent,
  ensureCurrentSegment,
  getProposal,
  listAudit,
  listSessionMessages,
  setProposalState,
  updateProposal,
  updateSession,
  updateWorkspace,
} from "@polvo/db";
import type { OpenPrInput } from "@polvo/workspaces";

import {
  BASE_MOVED_NOTE,
  DIVERGED_NOTE,
  REMOTE_MOVED_NOTE,
  STALE_NOTE,
  UNSAVED_NOTE,
  cleanBody,
  cleanTitle,
  createReviewQueue,
  createSecretRedactor,
  proposalSource,
  stackOrder,
  unaskedAllowed,
  unaskedOpenedNote,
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
  reply,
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
    // Raw HTML is escaped (shown as text on GitHub), never dropped.
    expect(b).toContain("What\n\n\\<img src=https://x.example/b.png>Hi here");
    expect(b).not.toMatch(/(^|[^\\])<img/);
    expect(b).not.toContain("evil.example");
    expect(b).not.toContain("Co-authored-by");
    expect(b).not.toContain("hunter2-token");
    expect(cleanBody("x".repeat(25_000), redactor).length).toBeLessThanOrEqual(20_000);
  });

  it("keeps words in angle brackets: escaped in the body, as written in the title", () => {
    expect(cleanBody('Now named "New chat with <agent name>".', redactor)).toBe(
      'Now named "New chat with \\<agent name>".',
    );
    expect(cleanTitle("Name the <agent name> button", redactor)).toBe("Name the <agent name> button");
  });

  it("strips invisible characters before redacting: a secret split by one is still caught", () => {
    const zw = ["​", "‌", "‍", "⁠", "﻿", "­"];
    for (const ch of zw) {
      const t = cleanTitle(`Ship it hunter2${ch}-token`, redactor);
      expect(t, JSON.stringify(ch)).not.toContain("hunter2-token");
      expect(t).toContain("[redacted]");
      const b = cleanBody(`Line one\nkey hunter2-${ch}token\n`, redactor);
      expect(b, JSON.stringify(ch)).not.toContain("hunter2-token");
      expect(b).toContain("Line one\n");
    }
    // With the real shapes: a GitHub token split by a zero-width joiner.
    const real = createSecretRedactor();
    const token = `ghp_${"a1".repeat(18)}`;
    const split = `${token.slice(0, 10)}‍${token.slice(10)}`;
    expect(cleanBody(`Use ${split} here`, real)).not.toContain(token);
    expect(cleanTitle(`Use ${split} here`, real)).not.toContain(token);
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

describe("a folder that opens pull requests without asking", () => {
  const agent = { kind: "agent" as const, runId: "r", threadId: "t", agentId: "a" };
  const owner = { kind: "owner" as const, userId: "u" };

  it("lets the owner's own button and a run that works without asking through, nothing else", () => {
    const on = { openPrsUnasked: true };
    expect(unaskedAllowed(on, owner)).toBe(true);
    expect(unaskedAllowed(on, { ...agent, autonomous: true })).toBe(true);
    // A run that asks (its agent's switch off, a read-only, untrusted or summary run, a run on
    // another sign-in, a server that cannot prove its walls): the owner approves it as before.
    expect(unaskedAllowed(on, agent)).toBe(false);
    expect(unaskedAllowed(on, { ...agent, autonomous: false })).toBe(false);
    // Off, or no folder: always the card.
    expect(unaskedAllowed({ openPrsUnasked: false }, owner)).toBe(false);
    expect(unaskedAllowed({ openPrsUnasked: false }, { ...agent, autonomous: true })).toBe(false);
    expect(unaskedAllowed(null, owner)).toBe(false);
  });

  it("says in the chat what went out, in the past tense", () => {
    expect(unaskedOpenedNote(12, "polvo/x")).toBe(
      "Opened pull request #12 without asking, as this folder's settings allow.",
    );
    expect(unaskedOpenedNote(null, "polvo/x")).toBe(
      "Opened a pull request for polvo/x without asking, as this folder's settings allow.",
    );
  });
});

describe.skipIf(!reachable)("pull request proposals", () => {
  let db: TestDb;
  let t: Crew;
  let opened: OpenPrInput[] = [];
  let restore: () => void;
  const p = (): Proposals => t.orch.proposals;
  const by = () => ({ userId: t.ownerId });
  /** What a card shows now: its commit and its text version. */
  const seenOf = (v: { tipSha: string; textVersion: string }) => ({ tipSha: v.tipSha, textVersion: v.textVersion });
  /** The owner approves the proposal as it is now (as the card in front of them shows it). */
  const approve = async (id: string, decision: "approve" | "retry" = "approve") =>
    p().decide(t.space, id, { decision, seen: seenOf((await p().get(t.space, id))!), by: by() });
  /** Every live card of the space, as the owner sees them now. */
  const seenAll = async () => new Map((await p().list(t.space)).map((v) => [v.id, seenOf(v)]));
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
    await updateWorkspace(t.space, t.ws.id, { remoteUrl: remote });
    return remote;
  }
  const heads = (remote: string) =>
    gitIn(remote, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads");
  const copyOf = async (threadId: string) =>
    (await ensureCurrentSegment(t.space, threadId)).checkoutPath!;
  const commit = async (threadId: string, file: string, content: string) => {
    put(await copyOf(threadId), file, content);
    const s = await ensureCurrentSegment(t.space, threadId);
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
      // The owner gave the title and the body: the text is theirs.
      textBy: "owner",
      unpushed: false,
    });
    expect(await p().waiting(t.space)).toContainEqual(expect.objectContaining({ id: first.id }));

    // The branch moves after it was proposed: approving is `changed`, re-pinned, nothing leaves.
    const moved = await commit(threadId, "more.md", "more\n");
    const stale = await approve(first.id);
    expect(stale.outcome).toBe("changed");
    expect(stale.proposal).toMatchObject({ state: "proposed", tipSha: moved, files: 2, note: STALE_NOTE });
    expect(heads(remote)).toBe("");

    // Approved as it is now: pushed at that commit, the pull request opened into main.
    const ok = await approve(first.id);
    expect(ok.outcome).toBe("publishing");
    await p().idle();
    const open = (await p().get(t.space, first.id))!;
    expect(open).toMatchObject({ state: "open", prNumber: 1, unpushed: false });
    expect(heads(remote)).toBe(`polvo/add-the-root-note ${moved}`);
    expect(opened.at(-1)).toMatchObject({ base: "main", branch: "polvo/add-the-root-note" });
    const row = await getProposal(t.space, first.id);
    expect(row!.pushedSha).toBe(moved);

    // New commits on an open proposal wait for the owner, then go to the same branch.
    const next = await commit(threadId, "next.md", "next\n");
    const again = await p().propose(t.space, { sourceThreadId: threadId, by: owner() });
    expect(again).toMatchObject({ id: first.id, state: "open", tipSha: next, unpushed: true });
    expect(await p().waiting(t.space)).toContainEqual(expect.objectContaining({ id: first.id }));
    await approve(first.id);
    await p().idle();
    expect(await p().get(t.space, first.id)).toMatchObject({ state: "open", unpushed: false });
    expect(heads(remote)).toBe(`polvo/add-the-root-note ${next}`);

    const actions = (await listAudit(t.space, { target: first.id })).map((a) => a.action);
    for (const a of ["proposal.propose", "proposal.stale", "proposal.approve", "proposal.publish", "proposal.update"])
      expect(actions).toContain(a);
  });

  it("the chat's target branch is where its pull request goes (workspace composer)", async () => {
    await withRemote();
    const src = t.ws.sourcePath!;
    execFileSync("git", ["branch", "-f", "release-x", "main"], { cwd: src, stdio: "pipe" });
    const lead = await t.lead();
    const ref = await t.engine.threads.open(t.space, lead.id);
    await updateSession(t.space, ref.sessionId, { baseBranch: "release-x" });
    await leadRun(t, lead, [{ writeFile: { path: "target.md", content: "target\n" } }]);
    const row = await p().propose(t.space, {
      sourceThreadId: ref.threadId,
      title: "Into the target",
      body: "Why.",
      by: owner(),
    });
    expect(row).toMatchObject({ state: "proposed", baseKind: "folder", baseBranch: "release-x" });
  });

  it("an approval holds for the commit and text the owner saw: a later refresh or edit is changed", async () => {
    const remote = await withRemote();
    const { lead, threadId } = await rootChat();
    const agent = { kind: "agent" as const, runId: crypto.randomUUID(), threadId, agentId: lead.id };
    const shown = await p().propose(t.space, { sourceThreadId: threadId, title: "Seen", body: "As seen.", by: owner() });

    // The agent re-pins a new commit after the owner's card was drawn: approving the card is
    // `changed`, and nothing leaves.
    const moved = await commit(threadId, "late.md", "late\n");
    expect((await p().update(t.space, shown.id, { refresh: true, by: agent })).tipSha).toBe(moved);
    const r1 = await p().decide(t.space, shown.id, { decision: "approve", seen: seenOf(shown), by: by() });
    expect(r1.outcome).toBe("changed");
    expect(r1.proposal).toMatchObject({ state: "proposed", tipSha: moved });
    expect(heads(remote)).toBe("");

    // The agent rewrites the text after the owner looked again: `changed` too.
    const looked = (await p().get(t.space, shown.id))!;
    await p().update(t.space, shown.id, { body: "Rewritten by the agent.", by: agent });
    const r2 = await p().decide(t.space, shown.id, { decision: "approve", seen: seenOf(looked), by: by() });
    expect(r2).toMatchObject({ outcome: "changed", proposal: { state: "proposed" } });
    expect(heads(remote)).toBe("");
    // Without what the card showed, nothing is approved.
    await expect(p().decide(t.space, shown.id, { decision: "approve", by: by() })).rejects.toMatchObject({
      code: "invalid",
    });
    expect(heads(remote)).toBe("");

    // The card as it is now: it goes out, with that text.
    const now = (await p().get(t.space, shown.id))!;
    expect((await p().decide(t.space, shown.id, { decision: "approve", seen: seenOf(now), by: by() })).outcome).toBe(
      "publishing",
    );
    await p().idle();
    expect(heads(remote)).toBe(`polvo/seen ${moved}`);
    expect(opened.at(-1)).toMatchObject({ body: "Rewritten by the agent." });

    // An open pull request: "Send the new commits" holds for the commit and text shown too.
    const next = await commit(threadId, "next.md", "next\n");
    const pending = await p().propose(t.space, { sourceThreadId: threadId, title: "Seen", body: "Rewritten by the agent.", by: owner() });
    expect(pending).toMatchObject({ state: "open", unpushed: true, tipSha: next });
    await p().update(t.space, shown.id, { title: "Seen, retitled", by: agent });
    const r3 = await p().decide(t.space, shown.id, { decision: "approve", seen: seenOf(pending), by: by() });
    expect(r3).toMatchObject({ outcome: "changed", proposal: { state: "open", unpushed: true } });
    expect(heads(remote)).toBe(`polvo/seen ${moved}`);
    await approve(shown.id);
    await p().idle();
    expect(heads(remote)).toBe(`polvo/seen ${next}`);
  });

  it("approve stack stops at a card that changed since the owner saw it, or one not shown", async () => {
    const remote = await withRemote();
    const f = await stacked();
    const child = await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "Top", body: "", by: owner() });
    const shown = await seenAll();
    const lead = { kind: "agent" as const, runId: crypto.randomUUID(), threadId: f.leadThreadId, agentId: f.lead.id };
    await p().update(t.space, child.parentId!, { title: "Lower, rewritten", by: lead });
    const r1 = await p().approveStack(t.space, child.id, { seen: shown, by: by() });
    expect(r1.map((x) => [x.proposal.id, x.outcome])).toEqual([[child.parentId, "changed"]]);
    await t.settle();
    expect(heads(remote)).toBe("");
    expect((await p().forThread(t.space, f.leadThreadId)).map((x) => x.state)).toEqual(["proposed", "proposed"]);

    // The top one was not on the owner's screen: the lower one goes, the top one is `changed`.
    const partial = await seenAll();
    partial.delete(child.id);
    const r2 = await p().approveStack(t.space, child.id, { seen: partial, by: by() });
    expect(r2.map((x) => x.outcome)).toEqual(["publishing", "changed"]);
    await t.settle();
    expect((await p().get(t.space, child.id))!.state).toBe("proposed");
    expect(heads(remote).split("\n")).toHaveLength(1);
  });

  it("the legacy card holds for its title and description: text changed since sends nothing", async () => {
    const remote = await withRemote();
    const { lead, threadId } = await rootChat();
    const s = await ensureCurrentSegment(t.space, threadId);
    await t.engine.sessions.commit(t.space, s.id, { message: "docs: root", by: by() });
    const asked = await t.engine.sessions.requestPr(t.space, s.id, { title: "Card text", body: "Shown.", by: by() });
    const card = await t.engine.approvals.get(t.space, asked.approvalId);
    const proposalId = (card.binding as { proposalId: string }).proposalId;
    const agent = { kind: "agent" as const, runId: crypto.randomUUID(), threadId, agentId: lead.id };
    await p().update(t.space, proposalId, { body: "Swapped after the card.", by: agent });
    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", { userId: t.ownerId, via: "app" });
    await until(
      async () =>
        (await listSessionMessages(t.space, s.id)).find((m) =>
          m.text.startsWith("Nothing was pushed: the branch or the pull request's text changed"),
        ),
      "the refusal",
    );
    expect(heads(remote)).toBe("");
    expect(await p().get(t.space, proposalId)).toMatchObject({ state: "proposed", body: "Swapped after the card." });
  });

  it("labels the text by who wrote it: an agent's until the owner wrote every part", async () => {
    await withRemote();
    const { threadId } = await rootChat();
    const made = await p().propose(t.space, { sourceThreadId: threadId, title: "Mine", body: "", by: owner() });
    expect(made).toMatchObject({ proposedBy: "owner", textBy: "owner" });
    // As if an agent had written it (a writeup): the owner's title alone leaves the body an agent's.
    await updateProposal(
      t.space,
      made.id,
      { body: "From a writeup.", textBy: "agent" },
      { states: ["proposed"] },
    );
    const titled = await p().update(t.space, made.id, { title: "Mine, renamed", by: owner() });
    expect(titled).toMatchObject({ textBy: "agent" });
    // Both parts now the owner's: no longer "Unverified".
    const both = await p().update(t.space, made.id, { body: "Mine too.", by: owner() });
    expect(both).toMatchObject({ textBy: "agent" });
    const all = await p().update(t.space, made.id, { title: "Mine, again", body: "All mine.", by: owner() });
    expect(all).toMatchObject({ textBy: "owner" });
  });

  it("view changes reads the pinned range, file by file, with secrets masked", async () => {
    await withRemote();
    const { threadId } = await rootChat();
    const token = `ghp_${"d1ff".repeat(9)}`;
    put(await copyOf(threadId), "config.md", `token ${token}\n`);
    const made = await p().propose(t.space, { sourceThreadId: threadId, title: "Diff", body: "", by: owner() });
    const r = (await p().diff(t.space, made.id))!;
    expect(r.proposal).toMatchObject({ id: made.id, tipSha: made.tipSha });
    expect(r.diff.stat.files.map((f) => f.path)).toEqual(expect.arrayContaining(["root.md", "config.md"]));
    expect(r.diff.patches.find((x) => x.path === "root.md")!.patch).toContain("+root");
    expect(JSON.stringify(r.diff)).not.toContain(token);
    // A commit made since is not in it: the range stays the pinned one until it is re-pinned.
    await commit(threadId, "later.md", "later\n");
    expect((await p().diff(t.space, made.id))!.diff.stat.files.map((f) => f.path)).not.toContain("later.md");
    expect(await p().diff(t.space, crypto.randomUUID())).toBeNull();
  });

  it("approving over unsaved changes sends nothing and says to keep or discard them", async () => {
    const remote = await withRemote();
    const { threadId } = await rootChat();
    const made = await p().propose(t.space, { sourceThreadId: threadId, title: "Unsaved", body: "", by: owner() });
    put(await copyOf(threadId), "draft.md", "not kept yet\n");
    const r = await approve(made.id);
    expect(r.outcome).toBe("changed");
    expect(r.proposal).toMatchObject({ state: "proposed", tipSha: made.tipSha, note: UNSAVED_NOTE });
    expect(UNSAVED_NOTE).not.toBe(STALE_NOTE);
    expect(heads(remote)).toBe("");
  });

  it("the owner's button makes a proposal whose card is its approval; the queue lists the card only", async () => {
    await withRemote();
    const { threadId } = await rootChat();
    const s = await ensureCurrentSegment(t.space, threadId);
    await t.engine.sessions.commit(t.space, s.id, { message: "docs: root", by: by() });
    const asked = await t.engine.sessions.requestPr(t.space, s.id, { title: "Card", body: "", by: by() });
    const card = await t.engine.approvals.get(t.space, asked.approvalId);
    const proposalId = (card.binding as { proposalId: string }).proposalId;
    expect(await p().get(t.space, proposalId)).toMatchObject({ state: "proposed", title: "Card" });
    const queue = createReviewQueue([proposalSource(p(), t.engine.approvals)]);
    expect((await queue.list(t.space)).find((e) => e.sourceId === proposalId)).toBeUndefined();

    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", { userId: t.ownerId, via: "app" });
    await until(async () => (await p().get(t.space, proposalId))?.state === "open", "the publish");
    const messages = await listSessionMessages(t.space, s.id);
    expect(messages.some((m) => m.text.startsWith("Opened a pull request for polvo/card"))).toBe(true);

    // Denying the next card rejects its proposal.
    await commit(threadId, "two.md", "two\n");
    const next = await t.engine.sessions.requestPr(t.space, s.id, { title: "Card", body: "", by: by() });
    await t.engine.approvals.decide(t.space, next.approvalId, "deny", { userId: t.ownerId, via: "app" });
    // An open proposal is not rejected by a denied update: it stays open with its commits unpushed.
    await t.settle();
    expect(await p().get(t.space, proposalId)).toMatchObject({ state: "open", unpushed: true });
  });

  it("denying the card of a proposal that waits rejects it; nothing is pushed", async () => {
    const remote = await withRemote();
    const { threadId } = await rootChat();
    const s = await ensureCurrentSegment(t.space, threadId);
    await t.engine.sessions.commit(t.space, s.id, { message: "docs: root", by: by() });
    const asked = await t.engine.sessions.requestPr(t.space, s.id, { title: "Denied", body: "", by: by() });
    const card = await t.engine.approvals.get(t.space, asked.approvalId);
    const proposalId = (card.binding as { proposalId: string }).proposalId;
    expect(await p().get(t.space, proposalId)).toMatchObject({ state: "proposed" });
    await t.engine.approvals.decide(t.space, asked.approvalId, "deny", { userId: t.ownerId, via: "app" });
    await until(async () => (await p().get(t.space, proposalId))?.state === "rejected", "the rejection");
    expect(heads(remote)).toBe("");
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
    const top = await approve(child.id);
    expect(top.outcome).toBe("waiting_parent");
    expect(heads(remote)).toBe("");
    await approve(lower.id);
    await t.settle();
    expect(await p().get(t.space, lower.id)).toMatchObject({ state: "open" });
    expect(await p().get(t.space, child.id)).toMatchObject({ state: "open" });
    expect(opened.map((o) => [o.branch, o.base])).toEqual([
      [lower.remoteBranch, "main"],
      [child.remoteBranch, lower.remoteBranch],
    ]);
    expect(heads(remote).split("\n")).toHaveLength(2);
  });

  it("a stacked child waits while its lead's open pull request has commits not sent; then its numbers are GitHub's", async () => {
    const remote = await withRemote();
    const { lead, threadId } = await rootChat();
    const own = await p().propose(t.space, { sourceThreadId: threadId, title: "Lead work", body: "", by: owner() });
    await approve(own.id);
    await t.settle();
    const pushed = (await p().get(t.space, own.id))!;
    expect(pushed.state).toBe("open");

    // The lead commits more (the spawn keeps it), cuts a child from it, and re-pins its own pull
    // request: that new commit waits for the owner.
    const f = await family(t, { lead, leadSteps: [{ writeFile: { path: "lead2.md", content: "more\n" } }] });
    expect(f.leadThreadId).toBe(threadId);
    const agent = { kind: "agent" as const, runId: crypto.randomUUID(), threadId, agentId: lead.id };
    expect(await p().update(t.space, own.id, { refresh: true, by: agent })).toMatchObject({
      state: "open",
      unpushed: true,
    });
    put(f.childDir, "child.md", "child work\n");
    const child = await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "On the new work", body: "", by: owner() });
    expect(child).toMatchObject({ baseKind: "stack", parentId: own.id, files: 1 });

    // Approved, it waits: pushing it now would carry the lead's unsent commit under its approval.
    expect((await approve(child.id)).outcome).toBe("waiting_parent");
    await t.settle();
    expect(heads(remote)).toBe(`${pushed.remoteBranch} ${pushed.tipSha}`);
    expect(await p().get(t.space, child.id)).toMatchObject({ state: "approved" });

    // The lead's commits go out with the owner's approval; then the child, showing its own file.
    await approve(own.id);
    await t.settle();
    expect(await p().get(t.space, child.id)).toMatchObject({ state: "open", files: 1 });
    expect(heads(remote).split("\n")).toHaveLength(2);
    expect(opened.at(-1)).toMatchObject({ branch: child.remoteBranch, base: pushed.remoteBranch });
  });

  /**
   * The lead's pull request open at L1, then L2 committed and re-pinned (waiting), a child cut
   * from L2 and approved: it waits on the lead.
   */
  async function childOnUnsentLead() {
    const remote = await withRemote();
    const { lead, threadId } = await rootChat();
    const own = await p().propose(t.space, { sourceThreadId: threadId, title: "Lead work", body: "", by: owner() });
    await approve(own.id);
    await t.settle();
    const pushed = (await p().get(t.space, own.id))!;
    const f = await family(t, { lead, leadSteps: [{ writeFile: { path: "lead2.md", content: "more\n" } }] });
    const agent = { kind: "agent" as const, runId: crypto.randomUUID(), threadId, agentId: lead.id };
    await p().update(t.space, own.id, { refresh: true, by: agent });
    put(f.childDir, "child.md", "child work\n");
    const child = await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "On L2", body: "", by: owner() });
    expect((await approve(child.id)).outcome).toBe("waiting_parent");
    await t.settle();
    return { remote, own, pushed, child, agent, leadDir: await copyOf(threadId) };
  }
  /**
   * Moves a chat's branch to `sha`, as a reset or an amend kept by the engine would: the branch in
   * the folder's mirror (what the engine reads as the tip), and the working copy with it.
   */
  const moveBranch = (dir: string, sha: string) => {
    const mirror = path.dirname(readFileSync(path.join(dir, ".git", "objects", "info", "alternates"), "utf8").trim());
    const branch = execFileSync("git", ["-C", dir, "symbolic-ref", "--short", "HEAD"]).toString().trim();
    execFileSync("git", ["--git-dir", mirror, "update-ref", `refs/heads/${branch}`, sha]);
    execFileSync("git", ["-C", dir, "reset", "-q", "--hard", sha]);
    return mirror;
  };

  it("a lead reset back to what it pushed does not let its child carry the dropped commit out", async () => {
    const { remote, own, pushed, child, agent, leadDir } = await childOnUnsentLead();
    // The lead drops L2 and re-pins: its tip is what it pushed, so its child looks ready.
    moveBranch(leadDir, pushed.tipSha);
    expect(await p().update(t.space, own.id, { refresh: true, by: agent })).toMatchObject({
      state: "open",
      unpushed: false,
      tipSha: pushed.tipSha,
    });
    // A restart (or anything) sends the approved child: its base moved, so nothing goes out.
    await p().recover(t.space);
    await p().idle();
    expect(heads(remote)).toBe(`${pushed.remoteBranch} ${pushed.tipSha}`);
    expect(opened.some((o) => o.branch === child.remoteBranch)).toBe(false);
    expect(await p().get(t.space, child.id)).toMatchObject({ state: "proposed", note: BASE_MOVED_NOTE });
    const audit = await listAudit(t.space, { target: child.id, action: "proposal.stale" });
    expect(audit.at(-1)!.detail).toMatchObject({ why: "base_moved", approvedBaseSha: child.baseSha });
  });

  it("a lead that amends its unsent commit does not let its child carry the old one out", async () => {
    const { remote, own, pushed, child, agent, leadDir } = await childOnUnsentLead();
    // L2 amended to L2': re-pinned, approved and sent by the owner. The child still holds L2.
    const head = execFileSync("git", ["-C", leadDir, "rev-parse", "HEAD"]).toString().trim();
    const mirror = moveBranch(leadDir, head);
    const amended = execFileSync(
      "git",
      ["--git-dir", mirror, "-c", "user.name=Lead", "-c", "user.email=lead@example.com", "commit-tree", `${head}^{tree}`, "-p", pushed.tipSha, "-m", "docs: lead2, amended"],
    )
      .toString()
      .trim();
    moveBranch(leadDir, amended);
    await p().update(t.space, own.id, { refresh: true, by: agent });
    await approve(own.id);
    await t.settle();
    await p().idle();
    expect(await p().get(t.space, own.id)).toMatchObject({ state: "open", unpushed: false, tipSha: amended });
    expect(heads(remote)).toBe(`${pushed.remoteBranch} ${amended}`);
    expect(opened.some((o) => o.branch === child.remoteBranch)).toBe(false);
    expect(await p().get(t.space, child.id)).toMatchObject({ state: "proposed", note: BASE_MOVED_NOTE });
  });

  it("approve stack approves bottom-up, one approval per proposal", async () => {
    await withRemote();
    const f = await stacked();
    const child = await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "Top", body: "", by: owner() });
    const results = await p().approveStack(t.space, child.id, { seen: await seenAll(), by: by() });
    expect(results.map((r) => r.proposal.id)).toEqual([child.parentId, child.id]);
    expect(results[0]!.outcome).toBe("publishing");
    // The lower one may already be open by then: the upper goes out either way.
    expect(["waiting_parent", "publishing"]).toContain(results[1]!.outcome);
    await t.settle();
    expect((await p().forThread(t.space, f.leadThreadId)).map((x) => x.state)).toEqual(["open", "open"]);
    const approvals = (await listAudit(t.space, { action: "proposal.approve" })).filter(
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
      approve(child.id),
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

  it("a refused stacked child leaves no lead proposal behind", async () => {
    await withRemote();
    // Its own CI change: refused before a lead proposal is made for it.
    const f = await stacked();
    put(f.childDir, ".github/workflows/child.yml", "on: push\n");
    await expect(
      p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "X", body: "", by: owner() }),
    ).rejects.toMatchObject({ detail: { reason: "ci_paths" } });
    expect(await p().list(t.space, { leadThreadId: f.leadThreadId })).toEqual([]);

    // Refused after the lead's was made (here: its measure against the lead's commit fails):
    // the lead's is taken back, withdrawn and audited as a rollback.
    const g = await stacked();
    const ws = t.engine.internals.deps.workspaces;
    const real = ws.rangeStat.bind(ws);
    ws.rangeStat = (i) =>
      /^[0-9a-f]{40}$/.test(i.base) ? Promise.reject(new Error("measure failed")) : real(i);
    try {
      await expect(
        p().propose(t.space, { sourceThreadId: g.child.childThreadId, title: "Y", body: "", by: owner() }),
      ).rejects.toThrow();
    } finally {
      ws.rangeStat = real;
    }
    expect(await p().list(t.space, { leadThreadId: g.leadThreadId })).toEqual([]);
    const gone = await p().list(t.space, { leadThreadId: g.leadThreadId, states: ["withdrawn"] });
    expect(gone.map((x) => x.source.threadId)).toEqual([g.leadThreadId]);
    const audit = await listAudit(t.space, { target: gone[0]!.id, action: "proposal.withdraw" });
    expect(audit[0]!.detail).toMatchObject({ rollback: true });
  });

  it("the lead's CI change cannot ride out in a stacked child's push into the folder base", async () => {
    const remote = await withRemote();
    const f = await stacked({ leadFile: [".github/workflows/lead.yml", "on: push\n"] });
    // Into the folder base the lead's workflow is part of the diff: refused before anything.
    await expect(
      p().propose(t.space, { sourceThreadId: f.child.childThreadId, stackOn: "none", title: "X", body: "", by: owner() }),
    ).rejects.toMatchObject({ detail: { reason: "ci_paths" } });
    // The old "Push branch" card of the child's chat: the push itself is refused against main.
    const s = await ensureCurrentSegment(t.space, f.child.childThreadId);
    await t.engine.sessions.commit(t.space, s.id, { message: "docs: child", by: by() });
    const asked = await t.engine.sessions.requestPr(t.space, s.id, { pushOnly: true, by: by() });
    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", { userId: t.ownerId, via: "app" });
    await until(
      async () =>
        (await listSessionMessages(t.space, s.id)).find((m) =>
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
    await setProposalState(t.space, made.id, "approved", { from: ["proposed"], by: t.ownerId });
    await setProposalState(t.space, made.id, "publishing", { from: ["approved"] });
    expect(await p().recover(t.space)).toMatchObject({ failed: 1 });
    const failed = (await p().get(t.space, made.id))!;
    expect(failed).toMatchObject({ state: "failed" });
    expect(failed.error).toContain("restart");
    const r = await approve(made.id, "retry");
    expect(r.outcome).toBe("publishing");
    await p().idle();
    expect(await p().get(t.space, made.id)).toMatchObject({ state: "open", error: null });
    expect(heads(remote)).toContain("polvo/crash ");
  });

  /**
   * #224: a proposal whose remote branch moved on on GitHub after the chat pushed there (a review
   * loop's fix landed on it, and maybe its pull request merged). Pushed under the chat's own
   * branch name, as an earlier pull request of the chat was; then a commit on top lands there.
   */
  async function movedOn(title: string) {
    const remote = await withRemote();
    const { lead, threadId } = await rootChat();
    const made = await p().propose(t.space, { sourceThreadId: threadId, title, body: "", by: owner() });
    const dir = await copyOf(threadId);
    const mirror = path.dirname(readFileSync(path.join(dir, ".git", "objects", "info", "alternates"), "utf8").trim());
    execFileSync("git", ["--git-dir", mirror, "-c", "protocol.file.allow=always", "push", "-q", remote, `${made.tipSha}:refs/heads/${made.branch}`]);
    const theirs = gitIn(remote, "-c", "user.name=Loop", "-c", "user.email=loop@example.com", "commit-tree", `${made.tipSha}^{tree}`, "-p", made.tipSha, "-m", "fix: review");
    gitIn(remote, "update-ref", `refs/heads/${made.branch}`, theirs);
    await updateProposal(t.space, made.id, { remoteBranch: made.branch }, { states: ["proposed"] });
    return { remote, lead, threadId, made, theirs };
  }

  it("a push refused as not a fast-forward says so, and Retry pushes to a fresh branch (#224)", async () => {
    const { remote, threadId, made, theirs } = await movedOn("Moved on");
    await approve(made.id);
    await p().idle();
    const failed = (await p().get(t.space, made.id))!;
    expect(failed).toMatchObject({ state: "failed", note: DIVERGED_NOTE, remoteBranch: "polvo/moved-on" });
    expect(failed.error).toContain(made.branch);
    expect(failed.error).toMatch(/^Not a fast-forward/);
    // Nothing was forced: the remote branch keeps what landed there.
    expect(gitIn(remote, "rev-parse", `refs/heads/${made.branch}`)).toBe(theirs);
    const s = await ensureCurrentSegment(t.space, threadId);
    const said = (await listSessionMessages(t.space, s.id)).map((m) => m.text);
    expect(said.some((x) => x.includes("Not a fast-forward") && x.includes("polvo/moved-on"))).toBe(true);

    // The review queue says what Retry does now: not the same push again.
    const entry = (await proposalSource(p()).entries(t.space)).find((e) => e.sourceId === made.id)!;
    expect(entry.actions).toEqual(["retry", "reject", "open"]);
    expect(entry.asks).toContain("new branch, polvo/moved-on");
    expect(entry.problem).toBe(failed.error);

    // Retry: the same commit goes to the fresh branch, and the pull request opens from there.
    expect((await approve(made.id, "retry")).outcome).toBe("publishing");
    await p().idle();
    expect(await p().get(t.space, made.id)).toMatchObject({ state: "open", error: null, note: null, remoteBranch: "polvo/moved-on" });
    expect(gitIn(remote, "rev-parse", "refs/heads/polvo/moved-on")).toBe(made.tipSha);
    expect(opened.at(-1)).toMatchObject({ branch: "polvo/moved-on" });
    expect(gitIn(remote, "rev-parse", `refs/heads/${made.branch}`)).toBe(theirs);
  });

  it("a refused push whose commit already landed in a merged pull request says so instead of failing (#224)", async () => {
    const ws = t.engine.internals.deps.workspaces;
    const real = ws.landedPr.bind(ws);
    const asked: { branch: string; sha: string; bases: readonly string[] | undefined }[] = [];
    ws.landedPr = (i) => {
      asked.push({ branch: i.branch, sha: i.sha, bases: i.bases });
      return Promise.resolve({ ok: true, value: { number: 189, url: "https://github.com/acme/repo/pull/189" } });
    };
    try {
      const { remote, threadId, made, theirs } = await movedOn("Landed");
      await approve(made.id);
      await p().idle();
      // Only a pull request merged into its base counts (not one into a lower branch of a stack).
      expect(asked).toEqual([{ branch: made.branch, sha: made.tipSha, bases: [made.baseBranch] }]);
      const landed = (await p().get(t.space, made.id))!;
      expect(landed).toMatchObject({
        state: "merged",
        prNumber: 189,
        prUrl: "https://github.com/acme/repo/pull/189",
        error: null,
      });
      expect(landed.note).toContain("Already landed in #189");
      expect(gitIn(remote, "rev-parse", `refs/heads/${made.branch}`)).toBe(theirs);
      expect(opened).toEqual([]);
      const s = await ensureCurrentSegment(t.space, threadId);
      const said = (await listSessionMessages(t.space, s.id)).map((m) => m.text);
      expect(said.some((x) => x.startsWith("Already landed in #189"))).toBe(true);
      expect(said.some((x) => x.startsWith("The push did not go through"))).toBe(false);
      // Nothing waits on the owner any more.
      expect((await proposalSource(p()).entries(t.space)).find((e) => e.sourceId === made.id)).toBeUndefined();
      expect(await listAudit(t.space, { target: made.id, action: "proposal.landed" })).toHaveLength(1);
    } finally {
      ws.landedPr = real;
    }
  });

  it("an update refused as not a fast-forward after the check stays open and says to sync first (#224)", async () => {
    const remote = await withRemote();
    const { threadId } = await rootChat();
    const made = await p().propose(t.space, { sourceThreadId: threadId, title: "Raced", body: "", by: owner() });
    await approve(made.id);
    await p().idle();
    const pushed = (await p().get(t.space, made.id))!;
    expect(pushed).toMatchObject({ state: "open", remoteBranch: "polvo/raced", error: null });
    const next = await commit(threadId, "raced.md", "raced\n");
    expect(await p().propose(t.space, { sourceThreadId: threadId, by: owner() })).toMatchObject({
      id: made.id,
      state: "open",
      unpushed: true,
      tipSha: next,
    });

    // A fix lands on the branch on GitHub after the check that it had not moved, just before the
    // push: the push itself is refused.
    const ws = t.engine.internals.deps.workspaces;
    const real = ws.push.bind(ws);
    let theirs = "";
    ws.push = (...args) => {
      theirs = gitIn(remote, "-c", "user.name=Loop", "-c", "user.email=loop@example.com", "commit-tree", `${pushed.tipSha}^{tree}`, "-p", pushed.tipSha, "-m", "fix: review");
      gitIn(remote, "update-ref", "refs/heads/polvo/raced", theirs);
      return real(...args);
    };
    try {
      await approve(made.id);
      await p().idle();
    } finally {
      ws.push = real;
    }
    expect(theirs).not.toBe("");
    const row = (await p().get(t.space, made.id))!;
    expect(row).toMatchObject({ state: "open", note: REMOTE_MOVED_NOTE, error: null, unpushed: true, remoteBranch: "polvo/raced" });
    expect((await getProposal(t.space, made.id))!.pushedSha).toBe(pushed.tipSha);
    // Nothing was forced: the remote branch keeps the fix.
    expect(gitIn(remote, "rev-parse", "refs/heads/polvo/raced")).toBe(theirs);
    const s = await ensureCurrentSegment(t.space, threadId);
    const said = (await listSessionMessages(t.space, s.id)).map((m) => m.text);
    expect(said).toContain(`Nothing was pushed: ${REMOTE_MOVED_NOTE}`);
    expect(said.some((x) => x.startsWith("The push did not go through"))).toBe(false);
    expect(await listAudit(t.space, { target: made.id, action: "proposal.remote_moved" })).toHaveLength(1);
    const publishes = await listAudit(t.space, { target: made.id, action: "proposal.publish" });
    expect(publishes.some((a) => (a.detail as { ok?: boolean }).ok === false)).toBe(false);
  });

  it("a failed proposal whose agent was deleted can still be dismissed from the queue (#224)", async () => {
    await withRemote();
    const { lead, threadId } = await rootChat();
    const agent = { kind: "agent" as const, runId: crypto.randomUUID(), threadId, agentId: lead.id };
    const made = await p().propose(t.space, { sourceThreadId: threadId, title: "Orphan", body: "", by: agent });
    await setProposalState(t.space, made.id, "approved", { from: ["proposed"], by: t.ownerId });
    await setProposalState(t.space, made.id, "publishing", { from: ["approved"] });
    await p().recover(t.space);
    await deleteAgent(t.space, lead.id);

    const view = (await p().get(t.space, made.id))!;
    expect(view).toMatchObject({ state: "failed" });
    const entry = (await proposalSource(p()).entries(t.space)).find((e) => e.sourceId === made.id)!;
    expect(entry.actions).toContain("reject");
    const r = await p().decide(t.space, made.id, { decision: "reject", by: by() });
    expect(r).toMatchObject({ outcome: "rejected", proposal: { state: "rejected" } });
    expect((await proposalSource(p()).entries(t.space)).find((e) => e.sourceId === made.id)).toBeUndefined();
  });

  /** Runs `fn` with the folder's "Open pull requests without asking" on, then off again. */
  const unasked = async (fn: () => Promise<void>) => {
    await updateWorkspace(t.space, t.ws.id, { openPrsUnasked: true });
    try {
      await fn();
    } finally {
      await updateWorkspace(t.space, t.ws.id, { openPrsUnasked: false });
    }
  };

  it("without asking: a run that works without asking opens its pull request at once, audited and told", () =>
    unasked(async () => {
      const remote = await withRemote();
      const { lead, threadId } = await rootChat();
      const agent = { kind: "agent" as const, runId: crypto.randomUUID(), threadId, agentId: lead.id };
      const made = await p().propose(t.space, { sourceThreadId: threadId, title: "Unasked", body: "", by: agent });
      expect(made.state).toBe("proposed");

      // A run that asks: nothing moves, it waits for the owner as before.
      expect(await p().openUnasked(t.space, made.id, { by: agent })).toBeNull();
      expect((await p().get(t.space, made.id))!.state).toBe("proposed");
      expect(heads(remote)).toBe("");

      // Works without asking: approved by the host and published before the call returns.
      const r = (await p().openUnasked(t.space, made.id, { by: { ...agent, autonomous: true } }))!;
      expect(r.outcome).toBe("publishing");
      expect(r.proposal).toMatchObject({
        state: "open",
        prUrl: expect.stringContaining("/pull/"),
        prNumber: expect.any(Number),
        remoteBranch: "polvo/unasked",
      });
      expect(heads(remote)).toContain("polvo/unasked ");

      // The chat: a note in the past tense, and no card to answer.
      const s = await ensureCurrentSegment(t.space, threadId);
      const texts = (await listSessionMessages(t.space, s.id)).map((m) => m.text);
      expect(texts).toContain(unaskedOpenedNote(r.proposal.prNumber, "polvo/unasked"));
      expect(texts).not.toContain("Opened a pull request for polvo/unasked.");
      const cards = await t.engine.approvals.list(t.space, { status: "pending" });
      expect(cards.filter((a) => a.sessionId === s.id)).toEqual([]);

      // The audit: approved by the host for the agent, published by the host, both marked.
      const audit = await listAudit(t.space, { target: made.id });
      expect(audit.find((a) => a.action === "proposal.approve")).toMatchObject({
        actorKind: "system",
        detail: { unasked: true, for: { kind: "agent", ref: lead.id } },
      });
      expect(audit.find((a) => a.action === "proposal.publish")).toMatchObject({
        actorKind: "system",
        detail: { ok: true, unasked: true },
      });
      const pr = await listAudit(t.space, { target: s.id, action: "session.pr" });
      expect(pr[0]).toMatchObject({ actorKind: "system", detail: { proposalId: made.id, unasked: true } });
    }));

  it("without asking: a failed push ends failed with its reason, and nothing retries it", () =>
    unasked(async () => {
      await withRemote();
      const { lead, threadId } = await rootChat();
      const agent = { kind: "agent" as const, runId: crypto.randomUUID(), threadId, agentId: lead.id };
      const made = await p().propose(t.space, { sourceThreadId: threadId, title: "Nowhere", body: "", by: agent });
      // The remote is gone by the time it goes out.
      await updateWorkspace(t.space, t.ws.id, { remoteUrl: path.join(t.dataDir, "remotes", "gone.git") });
      const r = (await p().openUnasked(t.space, made.id, { by: { ...agent, autonomous: true } }))!;
      expect(r.proposal.state).toBe("failed");
      // The reason in plain words, without the error's class name (#232).
      const reason = r.proposal.error!;
      expect(reason).toBeTruthy();
      expect(reason).not.toMatch(/^\w*Error: /);
      const s = await ensureCurrentSegment(t.space, threadId);
      const said = (await listSessionMessages(t.space, s.id)).map((m) => m.text);
      expect(said).toContain(`The push did not go through: ${reason}`);
      const audit = await listAudit(t.space, { target: made.id, action: "proposal.publish" });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actorKind: "system", detail: { ok: false, unasked: true, error: reason } });
      // No retry loop: it stays failed, for the owner to retry.
      await p().idle();
      expect((await p().get(t.space, made.id))!.state).toBe("failed");
      expect(await listAudit(t.space, { target: made.id, action: "proposal.publish" })).toHaveLength(1);
    }));

  it("without asking: only the rows the call made go out; an older lower one waiting for the owner stays theirs", () =>
    unasked(async () => {
      const remote = await withRemote();
      // The lead's own proposal, from a run that asks: it waits for the owner, with its card.
      const f = await stacked();
      const lead = { kind: "agent" as const, runId: crypto.randomUUID(), threadId: f.leadThreadId, agentId: f.lead.id };
      const lower = await p().propose(t.space, { sourceThreadId: f.leadThreadId, title: "Lead part", body: "", by: lead });
      expect(lower.state).toBe("proposed");
      // Later, a run that works without asking proposes the child on top of it.
      const child = await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "Child part", body: "", by: lead });
      expect(child.parentId).toBe(lower.id);
      const r = (await p().openUnasked(t.space, child.id, { by: { ...lead, autonomous: true }, made: [] }))!;
      expect(r.outcome).toBe("waiting_parent");
      expect(r.proposal.state).toBe("approved");
      await t.settle();
      // The lower one is still the owner's to decide, and nothing went out.
      expect((await p().get(t.space, lower.id))!.state).toBe("proposed");
      expect(await p().waiting(t.space)).toContainEqual(expect.objectContaining({ id: lower.id }));
      expect(heads(remote)).toBe("");
      await p().decide(t.space, lower.id, { decision: "reject", by: by() });

      // Both made by one call: both go out, bottom-up.
      const g = await stacked();
      const lead2 = { kind: "agent" as const, runId: crypto.randomUUID(), threadId: g.leadThreadId, agentId: g.lead.id };
      const both = await p().propose(t.space, { sourceThreadId: g.child.childThreadId, title: "Both", body: "", by: lead2 });
      expect(both.parentId).toBeTruthy();
      const r2 = (await p().openUnasked(t.space, both.id, { by: { ...lead2, autonomous: true }, made: [both.parentId!] }))!;
      // The lower one publishes first; the new one is approved and goes out once it is open.
      expect(["publishing", "waiting_parent"]).toContain(r2.outcome);
      expect((await p().get(t.space, both.id))!.state).not.toBe("proposed");
      await t.settle();
      expect((await p().get(t.space, both.parentId!))!.state).toBe("open");
      expect((await p().get(t.space, both.id))!.state).toBe("open");
      expect(heads(remote).split("\n")).toHaveLength(2);
    }));

  it("without asking: the owner's own button needs no second confirmation", () =>
    unasked(async () => {
      const remote = await withRemote();
      const { threadId } = await rootChat();
      const s = await ensureCurrentSegment(t.space, threadId);
      await t.engine.sessions.commit(t.space, s.id, { message: "docs: root", by: by() });
      const asked = await t.engine.sessions.requestPr(t.space, s.id, { title: "By the button", body: "", by: by() });
      // The card is answered at once in the owner's name: nothing waits on a second click.
      const card = await t.engine.approvals.get(t.space, asked.approvalId);
      expect(card).toMatchObject({ status: "approved", decidedBy: t.ownerId });
      const proposalId = (card.binding as { proposalId: string }).proposalId;
      await until(async () => (await p().get(t.space, proposalId))?.state === "open", "the pull request");
      expect(heads(remote)).toContain("polvo/by-the-button ");
      // Approved by the owner, as a card they approved: the usual words in the chat.
      const texts = (await listSessionMessages(t.space, s.id)).map((m) => m.text);
      expect(texts).toContain("Opened a pull request for polvo/by-the-button.");
      expect(
        (await listAudit(t.space, { target: proposalId, action: "proposal.approve" }))[0],
      ).toMatchObject({ actorKind: "owner", actorRef: t.ownerId });
    }));

  it("a writeup ask that left changes it could not put back: the owner's proposal is refused, an agent's goes out at its pinned commit", async () => {
    await withRemote();
    const { lead, threadId } = await rootChat();
    const tip = await commit(threadId, "kept.md", "kept\n");
    const dir = await copyOf(threadId);
    const caps = t.fake.capabilities as { fork?: boolean; unaskedWrites?: boolean };
    // A harness that cannot run read-only (Antigravity): its writeup ask leaves a nested repository,
    // which the folder guard cannot put back.
    const nested = () => {
      mkdirSync(path.join(dir, "sub"));
      execFileSync("git", ["init", "-q", path.join(dir, "sub")]);
      writeFileSync(path.join(dir, "sub/a.txt"), "a\n");
      return reply("{}");
    };
    caps.fork = false;
    caps.unaskedWrites = true;
    try {
      t.fake.script(nested);
      await expect(p().propose(t.space, { sourceThreadId: threadId, by: owner() })).rejects.toMatchObject({
        code: "refused",
        message: `${t.fake.name} changed files while writing the description and polvo could not put them back. Look at the changes before opening the pull request.`,
      });
      expect(await p().forThread(t.space, threadId)).toEqual([]);

      // The agent's own call: nothing the ask changed is committed, the commit pinned before it goes.
      rmSync(path.join(dir, "sub"), { recursive: true, force: true });
      t.fake.script(nested);
      const agent = { kind: "agent" as const, runId: crypto.randomUUID(), threadId, agentId: lead.id };
      const made = await p().propose(t.space, { sourceThreadId: threadId, by: agent });
      expect(made).toMatchObject({ state: "proposed", tipSha: tip });
      expect(execFileSync("git", ["-C", dir, "rev-parse", "HEAD"]).toString().trim()).toBe(tip);
      await p().withdraw(t.space, made.id, { by: owner() });
    } finally {
      caps.fork = true;
      caps.unaskedWrites = false;
      rmSync(path.join(dir, "sub"), { recursive: true, force: true });
    }
  });
});
