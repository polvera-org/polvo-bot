import { execFileSync } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import {
  getSession,
  getSessionWorkspace,
  listSessionWorkspaces,
  setAgentWorkspaces,
  setWorkspaceStatus,
  updateAgent,
  updateSession,
  updateSessionWorkspace,
  updateWorkspace,
} from "@polvo/db";

import { owner, startEngine } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const gitOut = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** Multi-folder design: one checkout per extra folder, given to a harness that can take them. */
describe.skipIf(!reachable)("extra folders", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  let plain: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness({ capabilities: { extraDirs: true } });
    // A harness that cannot be given more folders (Cursor today).
    plain = createFakeHarness({ id: "plain", name: "Plain" });
    t = await startEngine({ space: await db.space(), harnesses: [fake, plain] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const by = () => ({ userId: t.ownerId });
  async function say(h: FakeHarness, threadId: string, text: string, script: FakeStep[]) {
    h.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error("not started");
    await t.done(sent.runId);
    return { ...sent, req: h.runs.find((r) => r.runId === sent.runId)! };
  }

  it("prepares a checkout per extra folder beside the default, and tells the agent", async () => {
    const api = await t.workspace("api");
    const web = await t.workspace("web");
    const docs = await t.workspace("docs");
    const agent = await t.agent({ name: "Builder", defaultWorkspaceId: api.id });
    await setAgentWorkspaces(t.space, agent.id, [api.id, web.id, docs.id], api.id);
    // A folder still being cloned is skipped, not fatal.
    await setWorkspaceStatus(t.space, docs.id, "cloning");
    const ref = await t.engine.threads.open(t.space, agent.id);
    const { req, runId } = await say(fake, ref.threadId, "look", fakeScripts.reply("looked"));

    expect(req.extraDirs).toHaveLength(1);
    const webDir = req.extraDirs![0]!;
    // A sibling of the default checkout under the space's own checkouts root.
    expect(path.dirname(webDir)).toBe(path.dirname(req.workdir));
    expect(path.basename(webDir)).toBe(`${ref.sessionId}--${web.id}`);
    expect(existsSync(path.join(webDir, "README.md"))).toBe(true);
    const row = (await getSessionWorkspace(t.space, ref.sessionId, web.id))!;
    expect(row).toMatchObject({ checkoutPath: webDir, changes: "none" });
    expect(row.branch).toMatch(/^agent\/[a-z0-9-]+$/);
    expect(gitOut(webDir, "rev-parse", "--abbrev-ref", "HEAD")).toBe(row.branch);

    expect(req.instructions).toContain("Folders you can use, by the names the owner knows them by");
    expect(req.instructions).toContain(
      `- "api": ${req.workdir} (the default and your current directory`,
    );
    expect(req.instructions).toContain(`- "web": ${webDir} (branch ${row.branch})`);
    expect(req.instructions).toContain("call it by its name, never by its path or id");
    expect(req.instructions).toContain("ask the owner");
    expect(req.instructions).not.toContain('"docs"');

    const notices = (await t.events(runId)).filter((e) => e.type === "notice");
    expect(notices.map((n) => (n as { message: string }).message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"docs" is still being cloned'),
        expect.stringContaining("Also reaches web."),
      ]),
    );

    // The next run reuses the same checkout.
    const again = await say(fake, ref.threadId, "again", fakeScripts.reply("ok"));
    expect(again.req.extraDirs).toEqual([webDir]);
  });

  it("acts on one folder at a time: diff, commit and discard by workspaceId", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    const agent = await t.agent({ name: "Fixer", defaultWorkspaceId: api.id });
    await setAgentWorkspaces(t.space, agent.id, [web.id], api.id);
    const ref = await t.engine.threads.open(t.space, agent.id);
    const { req } = await say(fake, ref.threadId, "fix", fakeScripts.reply("fixed"));
    const webDir = req.extraDirs![0]!;
    writeFileSync(path.join(webDir, "fix.md"), "in web\n");

    const inWeb = await t.engine.sessions.diff(t.space, ref.sessionId, { workspaceId: web.id });
    expect(inWeb.stat.files.map((f) => f.path)).toEqual(["fix.md"]);
    const inApi = await t.engine.sessions.diff(t.space, ref.sessionId);
    expect(inApi.stat.files).toEqual([]);
    expect(
      await t.engine.sessions.status(t.space, ref.sessionId, { workspaceId: web.id }),
    ).toMatchObject({ kind: "checkout", running: false, status: { clean: false } });

    const committed = await t.engine.sessions.commit(t.space, ref.sessionId, {
      message: "web fix",
      by: by(),
      workspaceId: web.id,
    });
    expect(committed.sha).toBeTruthy();
    expect(await getSessionWorkspace(t.space, ref.sessionId, web.id)).toMatchObject({
      changes: "committed",
      tipSha: committed.sha,
    });

    // A folder the session never checked out.
    const other = await t.workspace();
    await expect(
      t.engine.sessions.diff(t.space, ref.sessionId, { workspaceId: other.id }),
    ).rejects.toMatchObject({ code: "no_checkout" });

    const asked = await t.engine.sessions.discard(t.space, ref.sessionId, {
      by: by(),
      workspaceId: web.id,
    });
    expect(asked.needsConfirm).toBe(true);
    await t.engine.sessions.discard(t.space, ref.sessionId, {
      confirm: true,
      by: by(),
      workspaceId: web.id,
    });
    expect(existsSync(webDir)).toBe(false);
    expect(await getSessionWorkspace(t.space, ref.sessionId, web.id)).toMatchObject({
      checkoutPath: null,
      changes: "discarded",
    });
    // The default folder is untouched.
    expect(existsSync(req.workdir)).toBe(true);
  });

  it("carries the extra checkouts into the next segment", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    const agent = await t.agent({ name: "Carrier", defaultWorkspaceId: api.id });
    await setAgentWorkspaces(t.space, agent.id, [web.id], api.id);
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(fake, ref.threadId, "start", fakeScripts.reply("ok"));
    const webDir = first.req.extraDirs![0]!;
    writeFileSync(path.join(webDir, "wip.md"), "keep me\n");

    const next = await t.engine.threads.command(t.space, ref.threadId, { kind: "clear", by: by() });
    if (!next.ok) throw new Error(`refused: ${next.reason}`);
    expect(await listSessionWorkspaces(t.space, ref.sessionId)).toEqual([]);
    const second = await say(fake, ref.threadId, "go on", fakeScripts.reply("ok"));
    expect(second.req.extraDirs).toEqual([webDir]);
    expect(existsSync(path.join(webDir, "wip.md"))).toBe(true);
  });

  it("a session begun before the agent had folders reaches them all, its cwd unchanged", async () => {
    const api = await t.workspace("api-late");
    const web = await t.workspace("web-late");
    const agent = await t.agent({ name: "Latecomer" });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(fake, ref.threadId, "hi", fakeScripts.reply("hi"));
    expect(first.req.extraDirs ?? []).toHaveLength(0);

    await updateAgent(t.space, agent.id, { defaultWorkspaceId: api.id });
    await setAgentWorkspaces(t.space, agent.id, [api.id, web.id], api.id);
    const { req } = await say(fake, ref.threadId, "now?", fakeScripts.reply("yes"));
    expect(req.workdir).toBe(first.req.workdir);
    expect(req.extraDirs!.map((d) => path.basename(d)).sort()).toEqual(
      [`${ref.sessionId}--${api.id}`, `${ref.sessionId}--${web.id}`].sort(),
    );
    expect(req.instructions).toContain(`- "api-late": `);
    expect(req.instructions).toContain(`- "web-late": `);
  });

  it("/clear starts in the agent's default folder as it is now, scratch included", async () => {
    const api = await t.workspace("api-new");
    const agent = await t.agent({ name: "Mover" });
    await setAgentWorkspaces(t.space, agent.id, [api.id], null);
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(fake, ref.threadId, "hi", fakeScripts.reply("hi"));
    const apiDir = first.req.extraDirs![0]!;
    writeFileSync(path.join(apiDir, "wip.md"), "keep me\n");

    await updateAgent(t.space, agent.id, { defaultWorkspaceId: api.id });
    const moved = await t.engine.threads.command(t.space, ref.threadId, { kind: "clear", by: by() });
    if (!moved.ok) throw new Error(`refused: ${moved.reason}`);
    // The extra checkout, its work included, becomes the default one: the folder is there once.
    const now = (await getSession(t.space, moved.ref.sessionId))!;
    expect(now.workspaceId).toBe(api.id);
    expect(now.checkoutPath).toBe(apiDir);
    expect(await listSessionWorkspaces(t.space, moved.ref.sessionId)).toEqual([]);
    const second = await say(fake, ref.threadId, "go on", fakeScripts.reply("ok"));
    expect(second.req.workdir).toBe(apiDir);
    expect(second.req.extraDirs ?? []).toEqual([]);
    expect(existsSync(path.join(apiDir, "wip.md"))).toBe(true);
    const fresh = await t.engine.sessions.freshness(t.space, moved.ref.sessionId);
    expect(fresh.map((f) => f.workspaceId)).toEqual([api.id]);

    await updateAgent(t.space, agent.id, { defaultWorkspaceId: null });
    // Leaving a folder with unsaved work asks first, as any folder change does.
    const asked = await t.engine.threads.command(t.space, ref.threadId, { kind: "clear", by: by() });
    expect(asked).toMatchObject({ ok: false, reason: "unsaved_work" });
    const back = await t.engine.threads.command(t.space, ref.threadId, {
      kind: "clear",
      by: by(),
      decision: "discard",
    });
    if (!back.ok) throw new Error(`refused: ${back.reason}`);
    expect((await getSession(t.space, back.ref.sessionId))!.workspaceId).toBeNull();
  });

  it("says how far each folder is behind its base, and syncs a clean one", async () => {
    const api = await t.workspace("api-sync");
    const web = await t.workspace("web-sync");
    const agent = await t.agent({ name: "Syncer", defaultWorkspaceId: api.id });
    await setAgentWorkspaces(t.space, agent.id, [api.id, web.id], api.id);
    const ref = await t.engine.threads.open(t.space, agent.id);
    const { req } = await say(fake, ref.threadId, "look", fakeScripts.reply("looked"));
    const fresh = () => t.engine.sessions.freshness(t.space, ref.sessionId);
    expect((await fresh()).map((f) => [f.name, f.behind, f.ahead])).toEqual([
      ["api-sync", 0, 0],
      ["web-sync", 0, 0],
    ]);

    // Someone pushes to web's base.
    const source = web.sourcePath!;
    writeFileSync(path.join(source, "NEW.md"), "new\n");
    gitOut(source, "add", "-A");
    gitOut(source, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "new");
    const by = { userId: t.ownerId };
    // The minute-long cache is skipped by a sync, which always fetches.
    const synced = await t.engine.sessions.sync(t.space, ref.sessionId, { workspaceId: web.id, by });
    expect(synced).toEqual({ status: "synced", behind: 0 });
    const webDir = req.extraDirs![0]!;
    expect(existsSync(path.join(webDir, "NEW.md"))).toBe(true);
    expect((await fresh()).find((f) => f.name === "web-sync")?.behind).toBe(0);

    // Unsaved work in the default folder: nothing moves.
    writeFileSync(path.join(api.sourcePath!, "MORE.md"), "more\n");
    gitOut(api.sourcePath!, "add", "-A");
    gitOut(api.sourcePath!, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "more");
    writeFileSync(path.join(req.workdir, "draft.md"), "mine\n");
    const refused = await t.engine.sessions.sync(t.space, ref.sessionId, { by });
    expect(refused).toEqual({ status: "unsaved", behind: 1 });
    expect(existsSync(path.join(req.workdir, "MORE.md"))).toBe(false);
  });

  it("syncs kept work once its pull request landed, and says when the fetch failed", async () => {
    const api = await t.workspace("api-landed");
    const agent = await t.agent({ name: "Lander", defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const { req } = await say(fake, ref.threadId, "fix", fakeScripts.reply("fixed"));
    writeFileSync(path.join(req.workdir, "landed.md"), "landed\n");
    await t.engine.sessions.commit(t.space, ref.sessionId, { message: "add landed", by: by() });
    await updateSession(t.space, ref.sessionId, {
      prUrl: "https://github.com/acme/api/pull/1",
      changes: "pr_open",
    });
    const session = (await getSession(t.space, ref.sessionId))!;

    // The base moved on and the pull request is merged with a merge commit, as GitHub does.
    const source = api.sourcePath!;
    const git = (...a: string[]) => gitOut(source, "-c", "user.name=t", "-c", "user.email=t@t", ...a);
    writeFileSync(path.join(source, "OTHER.md"), "other\n");
    git("add", "-A");
    git("commit", "-q", "-m", "other");
    git("fetch", "-q", req.workdir, `+refs/heads/${session.branch}:refs/heads/pr`);
    git("merge", "-q", "--no-ff", "-m", "Merge pull request #1", "pr");
    const merged = gitOut(source, "rev-parse", "HEAD");

    // The fetch fails (the source moved): the sync says so and moves nothing it does not know of.
    // The mirror has no new base, so the kept work is already current against it.
    const away = `${source}-away`;
    renameSync(source, away);
    try {
      const failed = await t.engine.sessions.sync(t.space, ref.sessionId, { by: by() });
      expect(failed).toMatchObject({ status: "current", behind: 0 });
      expect(failed.fetchError).toEqual(expect.any(String));
      expect(failed.fetchError!.length).toBeLessThanOrEqual(160);
      // In plain words, without the error's class name (#232).
      expect(failed.fetchError).not.toMatch(/^\w*Error: /);
    } finally {
      renameSync(away, source);
    }

    expect(await t.engine.sessions.sync(t.space, ref.sessionId, { by: by() })).toEqual({
      status: "synced",
      behind: 0,
    });
    expect(existsSync(path.join(req.workdir, "OTHER.md"))).toBe(true);
    expect(await getSession(t.space, ref.sessionId)).toMatchObject({
      baseSha: merged,
      tipSha: merged,
      prUrl: null,
      changes: "none",
    });
  });

  it("merges the base into kept work that did not land, and refuses a merge that would conflict", async () => {
    const api = await t.workspace("api-kept");
    const agent = await t.agent({ name: "Keeper", defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const { req } = await say(fake, ref.threadId, "fix", fakeScripts.reply("fixed"));
    writeFileSync(path.join(req.workdir, "kept.md"), "kept\n");
    writeFileSync(path.join(req.workdir, "README.md"), "mine\n");
    await t.engine.sessions.commit(t.space, ref.sessionId, { message: "add kept", by: by() });
    const before = (await getSession(t.space, ref.sessionId))!;
    // A kept change is one commit the base does not have.
    expect((await t.engine.sessions.freshness(t.space, ref.sessionId))[0]).toMatchObject({
      behind: 0,
      ahead: 1,
    });

    const source = api.sourcePath!;
    const git = (...a: string[]) => gitOut(source, "-c", "user.name=t", "-c", "user.email=t@t", ...a);
    const baseCommit = (file: string, body: string) => {
      writeFileSync(path.join(source, file), body);
      git("add", "-A");
      git("commit", "-q", "-m", `change ${file}`);
    };

    // The base changed the same file: nothing moves, and the sync names the file.
    baseCommit("README.md", "theirs\n");
    expect(await t.engine.sessions.sync(t.space, ref.sessionId, { by: by() })).toEqual({
      status: "conflicts",
      behind: 1,
      conflicts: ["README.md"],
    });
    expect(await getSession(t.space, ref.sessionId)).toMatchObject({
      baseSha: before.baseSha,
      tipSha: before.tipSha,
    });
    expect(gitOut(req.workdir, "rev-parse", "HEAD")).toBe(before.tipSha);

    // The base takes the chat's README instead; the other change merges in.
    baseCommit("README.md", "mine\n");
    baseCommit("OTHER.md", "other\n");
    const next = gitOut(source, "rev-parse", "HEAD");
    expect(await t.engine.sessions.sync(t.space, ref.sessionId, { by: by() })).toEqual({
      status: "synced",
      behind: 0,
      merged: true,
    });
    expect(existsSync(path.join(req.workdir, "OTHER.md"))).toBe(true);
    const after = (await getSession(t.space, ref.sessionId))!;
    expect(after).toMatchObject({ baseSha: next, changes: "committed" });
    expect(gitOut(req.workdir, "rev-parse", "HEAD")).toBe(after.tipSha);
    expect(gitOut(req.workdir, "log", "-1", "--format=%P", after.tipSha!)).toBe(`${before.tipSha} ${next}`);
    // Only the chat's own change is left against the new base.
    const st = await t.engine.sessions.status(t.space, ref.sessionId);
    expect(st.status).toMatchObject({ clean: true, baseSha: next, tipSha: after.tipSha });
    // Level with the base again, and ahead of it by the kept change and the merge the sync made.
    expect((await t.engine.sessions.freshness(t.space, ref.sessionId))[0]).toMatchObject({
      behind: 0,
      ahead: 2,
    });
  });

  it("measures, syncs and opens pull requests against the base each checkout was cut from (I7)", async () => {
    const api = await t.workspace("api-target");
    const web = await t.workspace("web-target");
    const agent = await t.agent({ name: "Targeter", defaultWorkspaceId: api.id });
    await setAgentWorkspaces(t.space, agent.id, [api.id, web.id], api.id);
    const ref = await t.engine.threads.open(t.space, agent.id);
    const { req } = await say(fake, ref.threadId, "look", fakeScripts.reply("looked"));
    const webDir = req.extraDirs![0]!;

    // Each folder has a release branch level with the default one, and the chat targets it.
    for (const ws of [api, web]) {
      const git = (...a: string[]) => gitOut(ws.sourcePath!, "-c", "user.name=t", "-c", "user.email=t@t", ...a);
      git("branch", "release/1.2");
      git("checkout", "-q", "release/1.2");
      writeFileSync(path.join(ws.sourcePath!, "RELEASE.md"), "release\n");
      git("add", "-A");
      git("commit", "-q", "-m", "release only");
      git("checkout", "-q", "-");
    }
    await updateSession(t.space, ref.sessionId, { baseBranch: "release/1.2" });
    await updateSessionWorkspace(t.space, ref.sessionId, web.id, { baseBranch: "release/1.2" });

    // A sync forces the fetch; then both folders read as one behind the release branch, by name.
    const by = { userId: t.ownerId };
    expect(await t.engine.sessions.sync(t.space, ref.sessionId, { by })).toEqual({
      status: "synced",
      behind: 0,
    });
    expect(existsSync(path.join(req.workdir, "RELEASE.md"))).toBe(true);
    const fresh = await t.engine.sessions.freshness(t.space, ref.sessionId);
    expect(fresh.map((f) => [f.name, f.baseBranch, f.behind])).toEqual([
      ["api-target", "release/1.2", 0],
      ["web-target", "release/1.2", 1],
    ]);
    expect(
      await t.engine.sessions.sync(t.space, ref.sessionId, { workspaceId: web.id, by }),
    ).toEqual({ status: "synced", behind: 0 });
    expect(existsSync(path.join(webDir, "RELEASE.md"))).toBe(true);

    // The pull request of the extra folder goes into its target, not the folder's default.
    await updateWorkspace(t.space, web.id, { remoteUrl: "https://example.com/acme/web.git" });
    writeFileSync(path.join(webDir, "fix.md"), "fix\n");
    await t.engine.sessions.commit(t.space, ref.sessionId, {
      workspaceId: web.id,
      message: "fix",
      by,
    });
    const asked = await t.engine.sessions.requestPr(t.space, ref.sessionId, {
      workspaceId: web.id,
      title: "Fix",
      body: "",
      by,
    });
    const card = await t.engine.approvals.get(t.space, asked.approvalId);
    expect(card.binding).toMatchObject({ kind: "pr", base: "release/1.2" });
    expect(card.summary).toContain("into release/1.2");

    // No target recorded: the folder's default, as before.
    await updateSessionWorkspace(t.space, ref.sessionId, web.id, { baseBranch: null });
    expect(
      (await t.engine.sessions.freshness(t.space, ref.sessionId)).find((f) => f.name === "web-target")
        ?.baseBranch,
    ).toBe(web.baseBranch);
  });

  it("gives a harness without extraDirs the default folder only", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    const agent = await t.agent({ name: "Solo", harness: "plain", defaultWorkspaceId: api.id });
    await setAgentWorkspaces(t.space, agent.id, [web.id], api.id);
    const ref = await t.engine.threads.open(t.space, agent.id);
    const { req } = await say(plain, ref.threadId, "look", fakeScripts.reply("ok"));
    expect(req.extraDirs).toBeUndefined();
    expect(req.instructions).not.toContain("Folders you can use");
    expect(await listSessionWorkspaces(t.space, ref.sessionId)).toEqual([]);
  });

  it("says in the run's notice which picked folders a one-folder program does not get (plan 3.2)", async () => {
    const api = await t.workspace("solo-api");
    const web = await t.workspace("solo-web");
    const docs = await t.workspace("solo-docs");
    const agent = await t.agent({ name: "SoloPick", harness: "plain", defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const picked = await t.engine.threads.applyPick(
      t.space,
      ref.threadId,
      {
        folders: [
          { workspaceId: api.id, baseBranch: null },
          { workspaceId: web.id, baseBranch: null },
          { workspaceId: docs.id, baseBranch: null },
        ],
      },
      { by: by() },
    );
    expect(picked).toMatchObject({ ok: true });
    const { req, runId } = await say(plain, ref.threadId, "look", fakeScripts.reply("ok"));
    expect(req.extraDirs).toBeUndefined();
    const notices = (await t.events(runId))
      .filter((e) => e.type === "notice" && (e as { code?: string }).code === "workspace")
      .map((n) => (n as { message: string }).message);
    // The skipped folders are said as the run is prepared; the first run's "Working in" notice
    // follows, and reaches no extra folder.
    const session = (await getSession(t.space, ref.sessionId))!;
    expect(notices).toEqual([
      'The folder "solo-web" is not available to this program, so it is not in this run.',
      'The folder "solo-docs" is not available to this program, so it is not in this run.',
      `Working in solo-api on branch ${session.branch}.`,
    ]);
    // The pick stays: nothing is cut for the folders the program cannot take.
    expect(await listSessionWorkspaces(t.space, ref.sessionId)).toEqual([]);
  });

  it("says why an extra folder could not be prepared: a base branch the remote lacks (#227)", async () => {
    const api = await t.workspace("why-api");
    const web = await t.workspace("why-web");
    const gone = await t.workspace("why-gone");
    // Set to `dev` on a repository that only has `main`, as the lead's folder was.
    await updateWorkspace(t.space, web.id, { baseBranch: "dev" });
    await updateWorkspace(t.space, gone.id, { baseBranch: "dev" });
    const agent = await t.agent({ name: "Why", defaultWorkspaceId: api.id });
    await setAgentWorkspaces(t.space, agent.id, [api.id, web.id, gone.id], api.id);
    // This one's source is gone too, so the fetch fails before the branch is looked for.
    const away = `${gone.sourcePath!}-away`;
    renameSync(gone.sourcePath!, away);
    try {
      const ref = await t.engine.threads.open(t.space, agent.id);
      const { req, runId } = await say(fake, ref.threadId, "look", fakeScripts.reply("ok"));
      expect(req.extraDirs ?? []).toEqual([]);
      const notices = (await t.events(runId))
        .filter((e) => e.type === "notice" && (e as { code?: string }).code === "workspace")
        .map((n) => (n as { message: string }).message);
      expect(notices).toEqual(
        expect.arrayContaining([
          'The folder "why-web" could not be prepared: its base branch "dev" does not exist on the remote. It is not available in this run.',
          `The folder "why-gone" could not be prepared: the repository was not found, and its base branch "dev" is not in polvo's copy. It is not available in this run.`,
        ]),
      );
    } finally {
      renameSync(away, gone.sourcePath!);
    }
  });

  it("fails a run whose folder's base branch the remote lacks, and names the branch (#227)", async () => {
    const api = await t.workspace("why-default");
    await updateWorkspace(t.space, api.id, { baseBranch: "dev" });
    const agent = await t.agent({ name: "WhyDefault", defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    fake.script(fakeScripts.reply("never"));
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: "look",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("not started");
    expect(await t.done(sent.runId)).toMatchObject({ state: "failed" });
    const status = (await t.events(sent.runId)).at(-1);
    expect(status?.type === "run.status" && status.error).toContain(
      'Could not prepare a folder in "why-default": its base branch "dev" does not exist on the remote.',
    );
  });

  it("keeps the network off when any folder the run gets has it off", async () => {
    const api = await t.workspace();
    const web = await t.workspace();
    await updateWorkspace(t.space, api.id, { network: "on" });
    const agent = await t.agent({ name: "Net", defaultWorkspaceId: api.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const alone = await say(fake, ref.threadId, "one", fakeScripts.reply("ok"));
    expect(alone.req.network).toBe(true);
    await setAgentWorkspaces(t.space, agent.id, [web.id], api.id);
    const both = await say(fake, ref.threadId, "two", fakeScripts.reply("ok"));
    expect(both.req.extraDirs).toHaveLength(1);
    expect(both.req.network).toBe(false);
  });
});
