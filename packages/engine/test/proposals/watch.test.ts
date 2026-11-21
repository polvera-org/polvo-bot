// The pull request watcher (pr-proposals design 2.5, 5): open pull requests are read on GitHub; a
// merged lower one is settled and the proposals on it move onto its base (the open ones' pull
// requests retargeted, audited, the lead chat told); a squash merge marks the upper "needs sync"
// and pushes nothing; a closed one blocks the upper. No token: nothing is read. A refused token
// puts the row off with its reason; a rate limit stops the round. GitHub here is a stand-in.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ensureCurrentSegment,
  getProposal,
  listAudit,
  listSessionMessages,
  setProposalState,
  updateWorkspace,
} from "@polvo/db";
import type { GithubResult, PrRef, PrState, UpdatePrInput } from "@polvo/workspaces";

import {
  MERGED_UNKNOWN_NOTE,
  NEEDS_SYNC_NOTE,
  REMOTE_MOVED_NOTE,
  WATCH_AUTH_ERROR,
  createProposalWatcher,
} from "../../src/index.js";
import type { ProposalWatcher, Proposals } from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";
import { family, gitIn, leadRun, put, startCrew } from "../orchestration/support.js";
import type { Crew, Family } from "../orchestration/support.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const sha = (c: string) => c.repeat(40);

describe.skipIf(!reachable)("pull request watcher", () => {
  let db: TestDb;
  let t: Crew;
  let restore: () => void;
  let credentialId: string;
  const p = (): Proposals => t.engine.internals.actions.proposals;
  const by = () => ({ userId: t.ownerId });
  /** What a card shows now: its commit and its text version. */
  const seenOf = (v: { tipSha: string; textVersion: string }) => ({ tipSha: v.tipSha, textVersion: v.textVersion });
  /** The owner approves the proposal as it is now (as the card in front of them shows it). */
  const approve = async (id: string, decision: "approve" | "retry" = "approve") =>
    p().decide(t.space, id, { decision, seen: seenOf((await p().get(t.space, id))!), by: by() });
  /** Every live card of the space, as the owner sees them now. */
  const seenAll = async () => new Map((await p().list(t.space)).map((v) => [v.id, seenOf(v)]));
  const owner = () => ({ kind: "owner" as const, userId: t.ownerId });

  /** GitHub's side: the pull requests by number, and every call. */
  const prs = new Map<number, PrState>();
  let reads: number[] = [];
  let patches: UpdatePrInput[] = [];
  let failRead: Map<number, GithubResult<PrState>> = new Map();
  let failPatch: Map<number, GithubResult<PrState>> = new Map();
  let opened = 0;

  const github = {
    getPr(i: PrRef): Promise<GithubResult<PrState>> {
      reads.push(i.number);
      const fail = failRead.get(i.number);
      if (fail) return Promise.resolve(fail);
      const pr = prs.get(i.number);
      return Promise.resolve(
        pr ? { ok: true, value: { ...pr } } : { ok: false, reason: "not_found", status: 404, retryAt: null },
      );
    },
    updatePr(i: UpdatePrInput): Promise<GithubResult<PrState>> {
      patches.push(i);
      const fail = failPatch.get(i.number);
      if (fail) return Promise.resolve(fail);
      const pr = prs.get(i.number);
      if (!pr) return Promise.resolve({ ok: false, reason: "not_found", status: 404, retryAt: null });
      if (i.base) pr.base = i.base;
      if (i.title !== undefined) pr.title = i.title;
      if (i.body !== undefined) pr.body = i.body;
      return Promise.resolve({ ok: true, value: { ...pr } });
    },
  };

  let watcher: ProposalWatcher;
  const makeWatcher = () =>
    createProposalWatcher({
      proposals: p(),
      workspaces: github,
      credentials: t.credentials,
      redactor: t.engine.internals.deps.redactor,
      log: t.engine.internals.deps.log,
      spaces: () => [t.space],
    });

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), orchestration: { reportBatchMs: 50 } });
    const ws = t.engine.internals.deps.workspaces;
    const realOpen = ws.openPr.bind(ws);
    const realUpdate = ws.updatePr.bind(ws);
    // Opening registers the pull request with the stand-in; the service's own PATCH goes to it too.
    ws.openPr = (i) => {
      // As GitHub: one open pull request per head branch; opening it again finds that one.
      const known = [...prs.values()].find((x) => x.state === "open" && x.headRef === i.branch);
      if (known)
        return Promise.resolve({ url: `https://github.com/acme/repo/pull/${known.number}`, compareUrl: null, number: known.number });
      opened += 1;
      prs.set(opened, {
        number: opened,
        state: "open",
        merged: false,
        base: i.base,
        headRef: i.branch,
        headSha: sha(String(opened % 10)),
        title: i.title,
        body: i.body,
        mergeCommitSha: null,
        mergeParents: null,
      });
      return Promise.resolve({ url: `https://github.com/acme/repo/pull/${opened}`, compareUrl: null, number: opened });
    };
    ws.updatePr = (i) => github.updatePr(i);
    restore = () => {
      ws.openPr = realOpen;
      ws.updatePr = realUpdate;
    };
    const cred = await t.credentials.create(t.space, {
      label: "github",
      secret: { type: "token", value: "ghp_watchertest0123456789" },
    });
    credentialId = cred.id;
  });
  afterAll(async () => {
    await watcher?.stop();
    restore?.();
    await t?.dispose();
    await db?.cleanup();
  });
  beforeEach(() => {
    reads = [];
    patches = [];
    failRead = new Map();
    failPatch = new Map();
    watcher = makeWatcher();
  });

  async function withRemote(o: { token?: boolean } = {}): Promise<string> {
    const remote = path.join(t.dataDir, "remotes", `${Math.random().toString(36).slice(2)}.git`);
    mkdirSync(remote, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await t.db((d) =>
      updateWorkspace(d, t.ws.id, {
        remoteUrl: remote,
        pushCredentialId: o.token === false ? null : credentialId,
      }),
    );
    return remote;
  }
  const heads = (remote: string) =>
    gitIn(remote, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads");
  const leadMessages = async (threadId: string) =>
    t.db(async (d) => listSessionMessages(d, (await ensureCurrentSegment(d, threadId)).id));

  /** A lead proposal (lower) and its stacked child's (upper), both open. */
  async function openStack(): Promise<{ f: Family; lowerId: string; upperId: string }> {
    const f = await family(t, { leadSteps: [{ writeFile: { path: "lead.md", content: "lead\n" } }] });
    put(f.childDir, "child.md", "child\n");
    const upper = await p().propose(t.space, {
      sourceThreadId: f.child.childThreadId,
      title: "Upper",
      body: "",
      by: owner(),
    });
    await p().approveStack(t.space, upper.id, { seen: await seenAll(), by: by() });
    await t.settle();
    const [lower, up] = await Promise.all([p().get(t.space, upper.parentId!), p().get(t.space, upper.id)]);
    expect([lower!.state, up!.state]).toEqual(["open", "open"]);
    return { f, lowerId: lower!.id, upperId: up!.id };
  }

  /** GitHub merges the lower pull request: a merge commit, or a squash. */
  function merge(number: number, how: "merge" | "squash") {
    const pr = prs.get(number)!;
    pr.state = "closed";
    pr.merged = true;
    pr.mergeCommitSha = sha("f");
    pr.mergeParents = how === "merge" ? [sha("e"), pr.headSha] : [sha("e")];
  }

  it("a merged lower pull request: settled, the upper retargeted onto main, audited, the lead told", async () => {
    await withRemote();
    const { f, lowerId, upperId } = await openStack();
    const lower = (await p().get(t.space, lowerId))!;
    const upper = (await p().get(t.space, upperId))!;
    expect(prs.get(upper.prNumber!)!.base).toBe(lower.remoteBranch);
    merge(lower.prNumber!, "merge");

    const r = await watcher.tick(t.space, { all: true });
    expect(r).toMatchObject({ merged: 1, retargeted: 1, failed: 0 });
    expect(await p().get(t.space, lowerId)).toMatchObject({ state: "merged" });
    expect(await p().get(t.space, upperId)).toMatchObject({
      state: "open",
      baseKind: "folder",
      parentId: null,
      baseBranch: "main",
    });
    expect((await p().get(t.space, upperId))!.note).not.toBe(NEEDS_SYNC_NOTE);
    expect(patches).toEqual([expect.objectContaining({ number: upper.prNumber, base: "main" })]);
    expect(prs.get(upper.prNumber!)!.base).toBe("main");
    const audit = await t.db((d) => listAudit(d, { target: upperId, action: "proposal.retarget" }));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.detail).toMatchObject({ from: lower.remoteBranch, to: "main", needsSync: false, prMoved: true });
    const based = await t.db((d) => listAudit(d, { target: upperId, action: "proposal.pr_base" }));
    expect(based.map((a) => a.detail)).toEqual([
      expect.objectContaining({ from: lower.remoteBranch, to: "main", ok: true, lowerId, prNumber: upper.prNumber }),
    ]);
    const said = (await leadMessages(f.leadThreadId)).map((m) => m.text);
    expect(said.some((x) => x.startsWith(`Pull request #${upper.prNumber} ("Upper") now goes into main`))).toBe(true);

    // The next round reads only what is still open, and not before a minute has passed.
    reads = [];
    expect(await watcher.tick(t.space)).toMatchObject({ read: 0 });
    expect(reads).toEqual([]);
  });

  it("a squash merge marks the upper needs sync and pushes nothing; its next approved update clears it", async () => {
    const remote = await withRemote();
    const { f, lowerId, upperId } = await openStack();
    const lower = (await p().get(t.space, lowerId))!;
    const before = heads(remote);
    merge(lower.prNumber!, "squash");
    expect(await watcher.tick(t.space, { all: true })).toMatchObject({ merged: 1, retargeted: 1 });
    const upper = (await p().get(t.space, upperId))!;
    expect(upper).toMatchObject({ state: "open", baseBranch: "main", note: NEEDS_SYNC_NOTE });
    expect(heads(remote)).toBe(before);
    const said = (await leadMessages(f.leadThreadId)).map((m) => m.text);
    expect(said.some((x) => x.includes("was squashed or rebased"))).toBe(true);

    // The owner syncs (here: a new commit) and approves the update: it goes out with its new
    // title, sent with a PATCH, and the note is gone.
    put(f.childDir, "synced.md", "synced\n");
    await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "Upper, synced", body: "Now on main.", by: owner() });
    patches = [];
    await approve(upperId);
    await t.settle();
    const after = (await p().get(t.space, upperId))!;
    expect(after).toMatchObject({ state: "open", unpushed: false, note: null });
    expect(patches).toEqual([
      expect.objectContaining({ number: upper.prNumber, title: "Upper, synced", body: "Now on main." }),
    ]);
    expect(prs.get(upper.prNumber!)!.title).toBe("Upper, synced");
  });

  it("a retarget GitHub refused is tried again next round", async () => {
    await withRemote();
    const { lowerId, upperId } = await openStack();
    const lower = (await p().get(t.space, lowerId))!;
    const upper = (await p().get(t.space, upperId))!;
    merge(lower.prNumber!, "merge");
    failPatch.set(upper.prNumber!, { ok: false, reason: "failed", status: 502, retryAt: null });
    const first = await watcher.tick(t.space, { all: true });
    expect(first).toMatchObject({ merged: 1, retargeted: 0 });
    expect(first.failed).toBeGreaterThan(0);
    expect(await p().get(t.space, upperId)).toMatchObject({ parentId: lowerId, baseKind: "stack" });
    // Each refused PATCH is on record too, one row per call made.
    const refused = await t.db((d) => listAudit(d, { target: upperId, action: "proposal.pr_base" }));
    expect(refused).toHaveLength(patches.length);
    for (const a of refused)
      expect(a.detail).toMatchObject({ to: "main", ok: false, reason: "failed", status: 502 });
    const tried = patches.length;

    failPatch = new Map();
    expect(await watcher.tick(t.space, { all: true })).toMatchObject({ retargeted: 1 });
    expect(await p().get(t.space, upperId)).toMatchObject({ parentId: null, baseBranch: "main" });
    const all = await t.db((d) => listAudit(d, { target: upperId, action: "proposal.pr_base" }));
    expect(all).toHaveLength(patches.length);
    expect(all.filter((a) => (a.detail as { ok: boolean }).ok)).toHaveLength(patches.length - tried);
  });

  it("a base PATCH that throws mid-call (stopped, timed out) is still on record", async () => {
    await withRemote();
    const { lowerId, upperId } = await openStack();
    const lower = (await p().get(t.space, lowerId))!;
    merge(lower.prNumber!, "merge");
    const real = github.updatePr.bind(github);
    github.updatePr = () => Promise.reject(new Error("socket hang up ghp_shouldnotleak0123456789"));
    try {
      const r = await watcher.tick(t.space, { all: true });
      expect(r.failed).toBeGreaterThan(0);
    } finally {
      github.updatePr = real;
    }
    const rows = await t.db((d) => listAudit(d, { target: upperId, action: "proposal.pr_base" }));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]!.detail).toMatchObject({ to: "main", ok: false, reason: "unknown", status: null });
    expect(JSON.stringify(rows)).not.toContain("ghp_");
    // Not moved in the app: the next round tries again.
    expect(await p().get(t.space, upperId)).toMatchObject({ parentId: lowerId });
  });

  it("a lower pull request closed unmerged blocks a waiting upper", async () => {
    await withRemote();
    const f = await family(t, { leadSteps: [{ writeFile: { path: "lead.md", content: "lead\n" } }] });
    put(f.childDir, "child.md", "child\n");
    const upper = await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "Up", body: "", by: owner() });
    await approve(upper.parentId!);
    await t.settle();
    const lower = (await p().get(t.space, upper.parentId!))!;
    expect(lower.state).toBe("open");
    prs.get(lower.prNumber!)!.state = "closed";
    expect(await watcher.tick(t.space, { all: true })).toMatchObject({ closed: 1 });
    expect(await p().get(t.space, lower.id)).toMatchObject({ state: "closed" });
    expect(await p().get(t.space, upper.id)).toMatchObject({ state: "blocked" });
  });

  it("an upper not out yet moves onto main in the app only", async () => {
    await withRemote();
    const f = await family(t, { leadSteps: [{ writeFile: { path: "lead.md", content: "lead\n" } }] });
    put(f.childDir, "child.md", "child\n");
    const upper = await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "Later", body: "", by: owner() });
    await approve(upper.parentId!);
    await t.settle();
    const lower = (await p().get(t.space, upper.parentId!))!;
    merge(lower.prNumber!, "merge");
    expect(await watcher.tick(t.space, { all: true })).toMatchObject({ merged: 1, retargeted: 1 });
    expect(await p().get(t.space, upper.id)).toMatchObject({ state: "proposed", baseKind: "folder", baseBranch: "main", parentId: null });
    expect(patches).toEqual([]);
  });

  /** A lower one merged and settled by a round that stopped before it moved the upper. */
  async function strandedUpper() {
    await withRemote();
    const f = await family(t, { leadSteps: [{ writeFile: { path: "lead.md", content: "lead\n" } }] });
    put(f.childDir, "child.md", "child\n");
    const upper = await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "Stranded", body: "", by: owner() });
    await approve(upper.parentId!);
    await t.settle();
    const lower = (await p().get(t.space, upper.parentId!))!;
    merge(lower.prNumber!, "merge");
    await p().settle(t.space, lower.id, { merged: true });
    expect(await p().get(t.space, upper.id)).toMatchObject({ state: "proposed", parentId: lower.id });
    return { f, lower, upper };
  }

  it("an upper left on a merged lower one by an interrupted round moves on the next round", async () => {
    const { lower, upper } = await strandedUpper();
    reads = [];
    expect(await watcher.tick(t.space, { all: true })).toMatchObject({ retargeted: 1 });
    expect(reads).toContain(lower.prNumber);
    expect(await p().get(t.space, upper.id)).toMatchObject({
      state: "proposed",
      baseKind: "folder",
      parentId: null,
      baseBranch: "main",
    });
    // Nothing left stranded: the next round has nothing to do.
    reads = [];
    expect(await watcher.tick(t.space, { all: true })).toMatchObject({ retargeted: 0 });
    expect(reads).not.toContain(lower.prNumber);
  });

  it("approving an upper still on a merged lower one moves it first and asks the owner to look again", async () => {
    const { upper } = await strandedUpper();
    const first = await approve(upper.id);
    expect(first.outcome).toBe("changed");
    expect(await p().get(t.space, upper.id)).toMatchObject({
      state: "proposed",
      baseKind: "folder",
      baseBranch: "main",
      parentId: null,
      note: MERGED_UNKNOWN_NOTE,
    });
    const audit = await t.db((d) => listAudit(d, { target: upper.id, action: "proposal.retarget" }));
    expect(audit[0]!.detail).toMatchObject({ known: false, needsSync: true, prMoved: false });
    // The owner looked again and approves: it goes out into main, and the note is gone.
    await approve(upper.id);
    await t.settle();
    expect(await p().get(t.space, upper.id)).toMatchObject({ state: "open", baseBranch: "main", note: null });
  });

  it("recovery moves an approved upper still on a merged lower one instead of leaving it waiting", async () => {
    const { upper } = await strandedUpper();
    // As if the owner had approved it before the round stopped.
    await t.db((d) => setProposalState(d, upper.id, "approved", { from: ["proposed"], by: t.ownerId }));
    await p().recover(t.space);
    expect(await p().get(t.space, upper.id)).toMatchObject({
      state: "proposed",
      parentId: null,
      baseBranch: "main",
      note: MERGED_UNKNOWN_NOTE,
    });
  });

  it("no token: nothing is read; a refused token is shown and put off; a good read clears it", async () => {
    await withRemote({ token: false });
    const lead = await t.lead();
    await leadRun(t, lead, [{ writeFile: { path: "solo.md", content: "solo\n" } }]);
    const { threadId } = await t.engine.threads.open(t.space, lead.id);
    const made = await p().propose(t.space, { sourceThreadId: threadId, title: "Solo", body: "", by: owner() });
    await approve(made.id);
    await t.settle();
    const row = (await p().get(t.space, made.id))!;
    expect(row.state).toBe("open");
    const r = await watcher.tick(t.space, { all: true });
    expect(r.read).toBe(0);
    expect(r.skipped).toBeGreaterThan(0);
    expect(reads).not.toContain(row.prNumber);

    await t.db((d) => updateWorkspace(d, t.ws.id, { pushCredentialId: credentialId }));
    failRead.set(row.prNumber!, { ok: false, reason: "auth", status: 401, retryAt: null });
    await watcher.tick(t.space, { all: true });
    expect(await p().get(t.space, made.id)).toMatchObject({ state: "open", error: WATCH_AUTH_ERROR });
    const checked = (await t.db((d) => getProposal(d, made.id)))!.checkedAt!;
    expect(checked.getTime()).toBeGreaterThan(Date.now() + 30 * 60_000);
    reads = [];
    await watcher.tick(t.space);
    expect(reads).not.toContain(row.prNumber);

    failRead = new Map();
    await watcher.tick(t.space, { all: true });
    expect(await p().get(t.space, made.id)).toMatchObject({ state: "open", error: null });
  });

  /** A commit lands on `branch` of the remote from elsewhere (GitHub merging a fix into it). */
  function landOn(remote: string, branch: string): string {
    const dir = mkdtempSync(path.join(tmpdir(), "landed-"));
    try {
      const git = (...a: string[]) =>
        execFileSync("git", ["-c", "protocol.file.allow=always", "-c", "user.name=Fixer", "-c", "user.email=fixer@example.com", ...a], { cwd: dir, stdio: "pipe" })
          .toString()
          .trim();
      git("clone", "-q", "-b", branch, remote, "w");
      writeFileSync(path.join(dir, "w", "fix.md"), "fixed on GitHub\n");
      const w = (...a: string[]) => git("-C", path.join(dir, "w"), ...a);
      w("add", "-A");
      w("commit", "-q", "-m", "A fix landed");
      w("push", "-q", "origin", branch);
      return w("rev-parse", "HEAD");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("a commit landed on the branch on GitHub: the chat is told, the update waits for Sync with GitHub, then goes out", async () => {
    const remote = await withRemote();
    const { f, upperId } = await openStack();
    const upper = (await p().get(t.space, upperId))!;
    const landed = landOn(remote, upper.remoteBranch!);
    prs.get(upper.prNumber!)!.headSha = landed;
    const childMessages = () => leadMessages(f.child.childThreadId);

    // The watcher sees a head Polvo did not push, checks the branch itself, and says so once.
    await watcher.tick(t.space, { all: true });
    expect(await p().get(t.space, upperId)).toMatchObject({ state: "open", note: REMOTE_MOVED_NOTE, remoteAhead: true });
    const told = (await childMessages()).filter((m) => m.text.startsWith(`New commits landed on ${upper.remoteBranch}`));
    expect(told).toHaveLength(1);
    await watcher.tick(t.space, { all: true });
    expect((await childMessages()).filter((m) => m.text.startsWith("New commits landed on"))).toHaveLength(1);
    const audit = await t.db((d) => listAudit(d, { target: upperId, action: "proposal.remote_moved" }));
    expect(audit).toHaveLength(1);

    // An update approved before the sync is not a refused push: nothing goes out, the chat hears why.
    put(f.childDir, "later.md", "later\n");
    await p().propose(t.space, { sourceThreadId: f.child.childThreadId, title: "Upper", body: "", by: owner() });
    await approve(upperId);
    await t.settle();
    expect(await p().get(t.space, upperId)).toMatchObject({ state: "open", unpushed: true, note: REMOTE_MOVED_NOTE, error: null });
    expect(gitIn(remote, "rev-parse", `refs/heads/${upper.remoteBranch}`)).toBe(landed);
    expect((await childMessages()).some((m) => m.text === `Nothing was pushed: ${REMOTE_MOVED_NOTE}`)).toBe(true);

    // Sync with GitHub: what landed is merged into the chat's branch; the note is gone.
    const synced = await p().syncRemote(t.space, upperId, { by: by() });
    expect(synced).toMatchObject({ state: "open", unpushed: true, remoteAhead: false, note: null });
    expect(gitIn(f.mirror, "merge-base", "--is-ancestor", landed, synced.tipSha)).toBe("");
    expect(await t.db((d) => listAudit(d, { target: upperId, action: "proposal.sync" }))).toEqual([
      expect.objectContaining({ detail: expect.objectContaining({ remoteSha: landed, merged: true }) }),
    ]);

    // The next update is a fast-forward of the branch on GitHub, not a refused push.
    await approve(upperId);
    await t.settle();
    expect(await p().get(t.space, upperId)).toMatchObject({ state: "open", unpushed: false, error: null, note: null });
    expect(gitIn(remote, "rev-parse", `refs/heads/${upper.remoteBranch}`)).toBe(synced.tipSha);
    expect((await childMessages()).some((m) => m.text.startsWith("The push did not go through"))).toBe(false);
  });

  it("a rate limit stops the round and says when to come back; stop ends the watcher", async () => {
    await withRemote();
    const open = (await p().list(t.space)).filter((x) => x.state === "open" && x.prNumber);
    expect(open.length).toBeGreaterThan(1);
    const until = Date.now() + 10 * 60_000;
    for (const x of open) failRead.set(x.prNumber!, { ok: false, reason: "rate_limited", status: 403, retryAt: until });
    const r = await watcher.tick(t.space, { all: true });
    expect(r.limitedUntil).toBe(until);
    expect(reads).toHaveLength(1);

    watcher.start();
    await watcher.stop();
    reads = [];
    expect(await watcher.tick(t.space, { all: true })).toMatchObject({ read: 0 });
    expect(reads).toEqual([]);
  });
});
