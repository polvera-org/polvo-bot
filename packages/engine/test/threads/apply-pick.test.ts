// The composer's pick (workspace-composer plan S4): what the chat thinks with and the folders it
// works in, each with its target branch, applied in one go by `applyPick` (the PATCH and a message
// both call it). Invariants I2, I4, I5, I6 of the plan are named where they are checked.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import {
  getRun,
  getSession,
  getSessionWorkspace,
  listSessionFolders,
  listThreadSegments,
} from "@polvo/db";
import type { Workspace } from "@polvo/db";

import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: "pipe",
  })
    .toString()
    .trim();

/** A branch in the folder's source with one file of its own, back on main after. */
function branchWith(ws: Workspace, branch: string, file: string) {
  const src = ws.sourcePath!;
  git(src, "checkout", "-q", "-b", branch);
  writeFileSync(path.join(src, file), `${branch}\n`);
  git(src, "add", "-A");
  git(src, "commit", "-q", "-m", branch);
  git(src, "checkout", "-q", "main");
}

const writes = (file: string, content: string): FakeStep[] => [
  { writeFile: { path: file, content } },
  ...fakeScripts.reply("written"),
];

describe.skipIf(!reachable)("the composer's pick", () => {
  let db: TestDb;
  let t: TestEngine;
  let claude: FakeHarness;
  let codex: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    claude = createFakeHarness({
      id: "claude-ish",
      name: "Claude-ish",
      capabilities: { extraDirs: true },
    });
    codex = createFakeHarness({ id: "codex-ish", name: "Codex-ish", capabilities: { extraDirs: true } });
    t = await startEngine({
      space: await db.space(),
      harnesses: [claude, codex],
      config: { handOverAskMs: 2000 },
    });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const by = () => ({ userId: t.ownerId });
  async function say(h: FakeHarness, threadId: string, text: string, script: FakeStep[]) {
    h.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error(`"${text}" was ${sent.kind}`);
    await t.done(sent.runId);
    return h.runs.find((r) => r.runId === sent.runId)!;
  }
  const pick = (threadId: string, p: Parameters<TestEngine["engine"]["threads"]["applyPick"]>[2], o = {}) =>
    t.engine.threads.applyPick(t.space, threadId, p, { by: by(), ...o });
  const segments = (threadId: string) => listThreadSegments(t.space, threadId);

  it("before the first run: folders, targets, harness and model land on the segment; again is a no-op (I6)", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    branchWith(api, "dev", "DEV.md");
    branchWith(web, "release/1.2", "RELEASE.md");
    const agent = await t.agent({ name: "Fresh", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const p = {
      harness: claude.id,
      model: "fake-deep",
      folders: [
        { workspaceId: api.id, baseBranch: "dev" },
        { workspaceId: web.id, baseBranch: "release/1.2" },
      ],
    };
    expect(await pick(ref.threadId, p)).toMatchObject({ ok: true, ref: { segmentIndex: 0 } });
    const s = (await getSession(t.space, ref.sessionId))!;
    expect(s).toMatchObject({ workspaceId: api.id, baseBranch: "dev", harness: claude.id, model: "fake-deep" });
    expect(s.foldersPickedAt).not.toBeNull();
    expect((await listSessionFolders(t.space, s.id)).map((f) => [f.workspaceId, f.baseBranch])).toEqual([
      [web.id, "release/1.2"],
    ]);
    expect(await pick(ref.threadId, p)).toMatchObject({ ok: true, ref: { segmentIndex: 0 } });

    const req = await say(claude, ref.threadId, "look", fakeScripts.reply("ok"));
    expect(req.model).toBe("fake-deep");
    expect(existsSync(path.join(req.workdir, "DEV.md"))).toBe(true);
    expect(existsSync(path.join(req.extraDirs![0]!, "RELEASE.md"))).toBe(true);
    // Same pick after a run: still nothing to do, no new segment.
    expect(await pick(ref.threadId, p)).toMatchObject({ ok: true, ref: { segmentIndex: 0 } });
    expect(await segments(ref.threadId)).toHaveLength(1);
  });

  it("a harness with no model is Auto, and stays Auto", async () => {
    const agent = await t.agent({ name: "Auto", harness: claude.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    expect(await pick(ref.threadId, { harness: codex.id })).toMatchObject({ ok: true });
    expect(await getSession(t.space, ref.sessionId)).toMatchObject({ harness: codex.id, model: null });
  });

  it("refuses a bad pick and changes nothing (I3, I4)", async () => {
    const api = await t.workspace();
    const agent = await t.agent({ name: "Bad", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const before = (await getSession(t.space, ref.sessionId))!;
    await expect(
      pick(ref.threadId, { folders: [{ workspaceId: api.id, baseBranch: "agent/other" }] }),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      pick(ref.threadId, { folders: [{ workspaceId: api.id, baseBranch: "a..b" }] }),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      pick(ref.threadId, {
        folders: [{ workspaceId: "00000000-0000-4000-8000-000000000000", baseBranch: null }],
      }),
    ).rejects.toMatchObject({ code: "workspace_unavailable" });
    // A bad model refuses the folders that came with it too.
    await expect(
      pick(ref.threadId, {
        harness: claude.id,
        model: "nope",
        folders: [{ workspaceId: api.id, baseBranch: "main" }],
      }),
    ).rejects.toMatchObject({ code: "harness_unavailable" });
    const after = (await getSession(t.space, ref.sessionId))!;
    expect(after).toMatchObject({ baseBranch: before.baseBranch, foldersPickedAt: null, model: before.model });
  });

  it("refuses a branch the folder does not have; nothing saved", async () => {
    const api = await t.workspace();
    branchWith(api, "dev", "DEV.md");
    const agent = await t.agent({ name: "NoBranch", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    for (const b of ["nope", "HEAD", "refs/heads/main", "origin/main", "de"])
      await expect(
        pick(ref.threadId, { folders: [{ workspaceId: api.id, baseBranch: b }] }),
      ).rejects.toMatchObject({ code: "invalid", details: { reason: "branch_not_found" } });
    expect(await getSession(t.space, ref.sessionId)).toMatchObject({ baseBranch: null, foldersPickedAt: null });
    // A branch made in the folder after it was added is fetched, then found.
    expect(await pick(ref.threadId, { folders: [{ workspaceId: api.id, baseBranch: "dev" }] })).toMatchObject({
      ok: true,
    });
  });

  it("a new target over an extra folder's unsaved work refuses commit up front; nothing thrown away", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    branchWith(api, "next", "NEXT.md");
    branchWith(web, "next", "NEXT.md");
    const agent = await t.agent({ name: "Both", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await pick(ref.threadId, {
      folders: [
        { workspaceId: api.id, baseBranch: null },
        { workspaceId: web.id, baseBranch: null },
      ],
    });
    const run = await say(claude, ref.threadId, "one", writes("a.md", "a\n"));
    const webDir = run.extraDirs![0]!;
    writeFileSync(path.join(webDir, "w.md"), "w\n");
    const p = {
      folders: [
        { workspaceId: api.id, baseBranch: "next" },
        { workspaceId: web.id, baseBranch: "next" },
      ],
    };
    await expect(pick(ref.threadId, p, { decision: "commit", commitMessage: "Keep" })).rejects.toMatchObject({
      code: "invalid",
      details: { reason: "extra_unsaved_work" },
    });
    expect(await segments(ref.threadId)).toHaveLength(1);
    expect(existsSync(path.join(run.workdir, "a.md"))).toBe(true);
    expect(existsSync(path.join(webDir, "w.md"))).toBe(true);
    expect(await getSession(t.space, ref.sessionId)).toMatchObject({ baseBranch: null });
  });

  it("I5: a change while a run is going is refused busy; the same pick is not", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    const agent = await t.agent({ name: "Busy", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await pick(ref.threadId, { folders: [{ workspaceId: api.id, baseBranch: null }] });
    claude.script(fakeScripts.slow(1500));
    const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "slow", origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error("not started");
    expect(
      await pick(ref.threadId, { folders: [{ workspaceId: api.id, baseBranch: null }, { workspaceId: web.id, baseBranch: null }] }),
    ).toMatchObject({ ok: false, reason: "busy" });
    expect(await pick(ref.threadId, { folders: [{ workspaceId: api.id, baseBranch: null }] })).toMatchObject({
      ok: true,
    });
    await t.done(sent.runId);
    expect(await listSessionFolders(t.space, ref.sessionId)).toEqual([]);
  });

  it("a new target for a used folder with nothing kept recuts it in the same segment", async () => {
    const api = await t.workspace();
    branchWith(api, "next", "NEXT.md");
    const agent = await t.agent({ name: "Recut", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(claude, ref.threadId, "one", fakeScripts.reply("ok"));
    expect(existsSync(path.join(first.workdir, "NEXT.md"))).toBe(false);
    expect(
      await pick(ref.threadId, { folders: [{ workspaceId: api.id, baseBranch: "next" }] }),
    ).toMatchObject({ ok: true, ref: { segmentIndex: 0 } });
    const second = await say(claude, ref.threadId, "two", fakeScripts.reply("ok"));
    expect(existsSync(path.join(second.workdir, "NEXT.md"))).toBe(true);
    expect(await getSession(t.space, ref.sessionId)).toMatchObject({ baseBranch: "next" });
  });

  it("I2/I4: a new target over unsaved work asks first and changes nothing; discard recuts", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    branchWith(api, "next", "NEXT.md");
    const agent = await t.agent({ name: "Ask", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(claude, ref.threadId, "write", writes("a.md", "a\n"));
    const p = {
      folders: [
        { workspaceId: api.id, baseBranch: "next" },
        { workspaceId: web.id, baseBranch: null },
      ],
    };
    expect(await pick(ref.threadId, p)).toMatchObject({
      ok: false,
      reason: "unsaved_work",
      files: 1,
      options: ["commit", "discard"],
    });
    const same = (await getSession(t.space, ref.sessionId))!;
    expect(same).toMatchObject({ baseBranch: null, foldersPickedAt: null });
    expect(existsSync(path.join(first.workdir, "a.md"))).toBe(true);

    expect(await pick(ref.threadId, p, { decision: "discard" })).toMatchObject({
      ok: true,
      ref: { segmentIndex: 0 },
    });
    const second = await say(claude, ref.threadId, "again", fakeScripts.reply("ok"));
    expect(existsSync(path.join(second.workdir, "NEXT.md"))).toBe(true);
    expect(existsSync(path.join(second.workdir, "a.md"))).toBe(false);
    expect(second.extraDirs).toHaveLength(1);
  });

  it("I2: a new target over unsaved work with an answer it did not offer (carry) asks again; nothing changes", async () => {
    const api = await t.workspace();
    branchWith(api, "next", "NEXT.md");
    const agent = await t.agent({ name: "Carried", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(claude, ref.threadId, "write", writes("a.md", "a\n"));
    const p = { folders: [{ workspaceId: api.id, baseBranch: "next" }] };
    expect(await pick(ref.threadId, p, { decision: "carry" })).toMatchObject({
      ok: false,
      reason: "unsaved_work",
      files: 1,
      options: ["commit", "discard"],
    });
    expect(await segments(ref.threadId)).toHaveLength(1);
    expect(await getSession(t.space, ref.sessionId)).toMatchObject({ baseBranch: null });
    expect(existsSync(path.join(first.workdir, "a.md"))).toBe(true);
  });

  it("I2: commit keeps the work on the old segment's branch and the new target opens a segment", async () => {
    const api = await t.workspace();
    branchWith(api, "next", "NEXT.md");
    const agent = await t.agent({ name: "Keep", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(claude, ref.threadId, "write", writes("a.md", "a\n"));
    const done = await pick(
      ref.threadId,
      { folders: [{ workspaceId: api.id, baseBranch: "next" }] },
      { decision: "commit", commitMessage: "Keep a" },
    );
    if (!done.ok) throw new Error(`refused: ${done.reason}`);
    expect(done.ref.segmentIndex).toBe(1);
    const [s0, s1] = await segments(ref.threadId);
    expect(s0!.branch).toBeTruthy();
    expect(git(api.sourcePath!, "--git-dir", path.join(first.workdir, ".git"), "log", "-1", "--format=%s")).toBe(
      "Keep a",
    );
    expect(s1).toMatchObject({ baseBranch: "next", workspaceId: api.id });
    const second = await say(claude, ref.threadId, "on next", fakeScripts.reply("ok"));
    expect(second.workdir).not.toBe(first.workdir);
    expect(existsSync(path.join(second.workdir, "NEXT.md"))).toBe(true);
  });

  it("a new start folder opens one segment with a hand-over note, and the harness switch folds into it", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    const agent = await t.agent({ name: "Mover", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(claude, ref.threadId, "work", fakeScripts.reply("Did the api part."));
    claude.script(fakeScripts.reply("NOTE: the api part is done."));
    const done = await pick(ref.threadId, {
      harness: codex.id,
      folders: [
        { workspaceId: web.id, baseBranch: null },
        { workspaceId: api.id, baseBranch: null },
      ],
    });
    if (!done.ok) throw new Error(`refused: ${done.reason}`);
    expect(done.ref.segmentIndex).toBe(1);
    const all = await segments(ref.threadId);
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({
      startedReason: "workspace_changed",
      workspaceId: web.id,
      harness: codex.id,
      model: null,
      summary: "NOTE: the api part is done.",
    });
    expect((await listSessionFolders(t.space, all[1]!.id)).map((f) => f.workspaceId)).toEqual([api.id]);
    const next = await say(codex, ref.threadId, "go on", fakeScripts.reply("ok"));
    expect(next.context).toContain("NOTE: the api part is done.");
    expect(next.context).toContain("<handover-note-");
  });

  it("a new start folder alone keeps what the chat thinks with", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    const agent = await t.agent({ name: "Keeps", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await pick(ref.threadId, { harness: codex.id, model: "fake-deep" });
    await say(codex, ref.threadId, "work", fakeScripts.reply("ok"));
    codex.script(fakeScripts.reply("NOTE"));
    const done = await pick(ref.threadId, { folders: [{ workspaceId: web.id, baseBranch: null }] });
    if (!done.ok) throw new Error(`refused: ${done.reason}`);
    expect(await getSession(t.space, done.ref.sessionId)).toMatchObject({
      startedReason: "workspace_changed",
      workspaceId: web.id,
      harness: codex.id,
      model: "fake-deep",
    });
  });

  it("a note not yet read goes on to the next segment: a switch, then a new start folder at once", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    const agent = await t.agent({ name: "Twice", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(claude, ref.threadId, "work", writes("a.md", "a\n"));
    claude.script(fakeScripts.reply("NOTE: a.md is written."));
    const one = await pick(ref.threadId, { harness: codex.id }, { decision: "commit" });
    if (!one.ok) throw new Error(`refused: ${one.reason}`);
    const two = await pick(ref.threadId, { folders: [{ workspaceId: web.id, baseBranch: null }] });
    if (!two.ok) throw new Error(`refused: ${two.reason}`);
    expect(await getSession(t.space, two.ref.sessionId)).toMatchObject({
      workspaceId: web.id,
      harness: codex.id,
      summary: "NOTE: a.md is written.",
    });
  });

  it("a harness switch carries the folder pick and targets into the next segment", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    branchWith(api, "dev", "DEV.md");
    branchWith(web, "dev", "DEV.md");
    const agent = await t.agent({ name: "Carry", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await pick(ref.threadId, {
      folders: [
        { workspaceId: api.id, baseBranch: "dev" },
        { workspaceId: web.id, baseBranch: "dev" },
      ],
    });
    await say(claude, ref.threadId, "one", fakeScripts.reply("ok"));
    claude.script(fakeScripts.reply("NOTE"));
    const done = await pick(ref.threadId, { harness: codex.id });
    if (!done.ok) throw new Error(`refused: ${done.reason}`);
    const s1 = (await getSession(t.space, done.ref.sessionId))!;
    expect(s1).toMatchObject({ startedReason: "new", baseBranch: "dev", harness: codex.id });
    expect(s1.foldersPickedAt).not.toBeNull();
    expect((await listSessionFolders(t.space, s1.id)).map((f) => [f.workspaceId, f.baseBranch])).toEqual([
      [web.id, "dev"],
    ]);
    const req = await say(codex, ref.threadId, "two", fakeScripts.reply("ok"));
    expect(existsSync(path.join(req.workdir, "DEV.md"))).toBe(true);
    expect(await getSessionWorkspace(t.space, s1.id, web.id)).toMatchObject({ baseBranch: "dev" });
  });

  it("removing an extra keeps its checkout and branch (I2)", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    const agent = await t.agent({ name: "Drop", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await pick(ref.threadId, {
      folders: [
        { workspaceId: api.id, baseBranch: null },
        { workspaceId: web.id, baseBranch: null },
      ],
    });
    const run = await say(claude, ref.threadId, "one", fakeScripts.reply("ok"));
    const webDir = run.extraDirs![0]!;
    expect(await pick(ref.threadId, { folders: [{ workspaceId: api.id, baseBranch: null }] })).toMatchObject({
      ok: true,
      ref: { segmentIndex: 0 },
    });
    expect(existsSync(webDir)).toBe(true);
    expect(await getSessionWorkspace(t.space, ref.sessionId, web.id)).toMatchObject({ checkoutPath: webDir });
    const next = await say(claude, ref.threadId, "two", fakeScripts.reply("ok"));
    expect(next.extraDirs ?? []).toEqual([]);
  });

  it("the folder menu's start-folder change hands over a note too", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    const agent = await t.agent({ name: "Menu", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(claude, ref.threadId, "work", fakeScripts.reply("ok"));
    claude.script(fakeScripts.reply("NOTE: moved."));
    const done = await t.engine.threads.changeWorkspace(t.space, ref.threadId, web.id, { by: by() });
    if (!done.ok) throw new Error(`refused: ${done.reason}`);
    expect(await getSession(t.space, done.ref.sessionId)).toMatchObject({
      startedReason: "workspace_changed",
      summary: "NOTE: moved.",
    });
  });

  it("the strip's view: each folder with its target, branch and how far behind it is", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    branchWith(web, "dev", "DEV.md");
    const agent = await t.agent({ name: "View", harness: claude.id, defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const empty = await t.engine.threads.workspace(t.space, ref.threadId);
    expect(empty).toMatchObject({ agentDefaults: [api.id], extraDirs: true });
    expect(empty.folders.map((f) => [f.workspace.id, f.primary, f.branch])).toEqual([[api.id, true, null]]);

    // The pick fetches to check "dev", and a folder is fetched at most once a minute: that fetch is
    // dated a minute back, so the strip's read below fetches again. The clock goes back, never
    // ahead: the database's app clock never runs backward, so a clock set ahead would date every
    // later row of this worker (isolate: false) in the future, and recovery's reap would then
    // refuse a harness as older than its run (gaps.test.ts, gap 10).
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(Date.now() - 61_000);
    await pick(ref.threadId, {
      harness: claude.id,
      folders: [
        { workspaceId: api.id, baseBranch: null },
        { workspaceId: web.id, baseBranch: "dev" },
      ],
    }).finally(() => vi.useRealTimers());
    await say(claude, ref.threadId, "look", fakeScripts.reply("ok"));
    // The target gains a commit the chat's copy does not have.
    const src = web.sourcePath!;
    git(src, "checkout", "-q", "dev");
    writeFileSync(path.join(src, "LATER.md"), "later\n");
    git(src, "add", "-A");
    git(src, "commit", "-q", "-m", "later");
    git(src, "checkout", "-q", "main");
    const view = await t.engine.threads.workspace(t.space, ref.threadId);
    expect(view).toMatchObject({ harness: claude.id, model: null });
    expect(view.folders.map((f) => [f.workspace.id, f.primary, f.baseBranch])).toEqual([
      [api.id, true, "main"],
      [web.id, false, "dev"],
    ]);
    expect(view.folders[0]!.branch).toMatch(/^agent\//);
    expect(view.folders[0]).toMatchObject({ behind: 0, ahead: 0, changes: "none" });
    expect(view.folders[1]).toMatchObject({ behind: 1 });

    // The clock was never set ahead: a row written now is not dated past reap's slack of 3 s.
    const after = await say(claude, ref.threadId, "after", fakeScripts.reply("ok"));
    expect((await getRun(t.space, after.runId))!.createdAt.getTime()).toBeLessThan(Date.now() + 3000);
  });
});
