import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Sessions } from "@polvo/kernel";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import {
  createAutomation,
  getMainAgent,
  getSession,
  getSpaceSettings,
  getUser,
  listAudit,
  listSessionMessages,
  updateSpaceSettings,
  updateWorkspace,
} from "@polvo/db";

import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const gitOut = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

describe.skipIf(!reachable)("sessions", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({ space: await db.space(), harnesses: [fake] });
  });
  afterAll(async () => {
    await t?.dispose();
    await db?.cleanup();
  });

  const by = () => ({ userId: t.ownerId });
  async function say(threadId: string, text: string, script: FakeStep[]) {
    fake.script(script);
    const sent = await t.engine.threads.send(t.space, threadId, { text, origin: owner(t.ownerId) });
    if (sent.kind !== "started") throw new Error("not started");
    await t.done(sent.runId);
    return { ...sent, req: fake.runs.find((r) => r.runId === sent.runId)! };
  }
  /** A workspace whose remote is a bare repository on disk. */
  async function withRemote() {
    const ws = await t.workspace();
    const remote = path.join(t.dataDir, "remotes", `${ws.id}.git`);
    mkdirSync(remote, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await updateWorkspace(t.space, ws.id, { remoteUrl: remote });
    return { ws, remote };
  }
  const remoteBranches = (remote: string) =>
    gitOut(remote, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads");

  it("gives a chat its own checkout on its own branch, with the agent's memory linked in", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "Builder", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    expect(await t.engine.sessions.status(t.space, ref.sessionId)).toMatchObject({
      kind: "none",
      running: false,
    });
    await expect(t.engine.sessions.diff(t.space, ref.sessionId)).rejects.toMatchObject({
      code: "no_checkout",
    });

    // The agent writes one file and commits another by itself.
    fake.script([
      { writeFile: { path: "committed.md", content: "by the agent\n" } },
      { gitCommit: "agent commit" },
      { writeFile: { path: "loose.md", content: "left behind\n" } },
      { sleepMs: 150 },
      ...fakeScripts.reply("made two files"),
    ]);
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: "build",
      origin: owner(t.ownerId),
    });
    if (sent.kind !== "started") throw new Error("not started");
    const req = await until(() => fake.runs.find((r) => r.runId === sent.runId), "the run");
    const dir = req.workdir;
    expect(dir.startsWith(path.join(t.dataDir, "checkouts"))).toBe(true);
    // While the run holds the folder the owner can look but not touch.
    await until(() => existsSync(path.join(dir, "loose.md")), "the file");
    expect(await t.engine.sessions.status(t.space, ref.sessionId)).toMatchObject({
      kind: "checkout",
      running: true,
    });
    await expect(
      t.engine.sessions.commit(t.space, ref.sessionId, { message: "too early", by: by() }),
    ).rejects.toMatchObject({ code: "busy" });
    await expect(
      t.engine.sessions.discard(t.space, ref.sessionId, { confirm: true, by: by() }),
    ).rejects.toMatchObject({ code: "busy" });
    await t.done(sent.runId);

    const session = (await getSession(t.space, ref.sessionId))!;
    expect(session.branch).toMatch(/^agent\/builder-[0-9a-f]+$/);
    expect(gitOut(dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe(session.branch);
    // Memory: a link to the agent's own directory, outside the checkout.
    const memory = path.join(dir, ".polvo", "memory", agent.slug);
    expect(lstatSync(memory).isSymbolicLink()).toBe(true);
    expect(req.instructions).toContain(`.polvo/memory/${agent.slug}`);
    // The harness gets the link's real target, the agent's own folder only, and so does the
    // agent: a sandbox that confines it to the checkout checks the target, not the link.
    const real = realpathSync(memory);
    expect(req.memoryDir).toBe(real);
    expect(real.startsWith(path.join(realpathSync(t.dataDir), "memory") + path.sep)).toBe(true);
    expect(path.basename(real)).toBe(agent.slug);
    expect(req.instructions).toContain(`${real}/`);
    // The space's shared folder: linked in beside it, given to the harness by its real path.
    const shared = path.join(dir, ".polvo", "memory", "_shared");
    expect(lstatSync(shared).isSymbolicLink()).toBe(true);
    expect(req.knowledgeDir).toBe(realpathSync(shared));
    expect(path.dirname(req.knowledgeDir!)).toBe(path.dirname(real));
    expect(req.instructions).toContain(`The shared folder of this space is ${req.knowledgeDir}/`);

    // The agent's commit was folded: everything it did is the owner's to commit.
    expect(gitOut(dir, "log", "--format=%s")).toBe("init");
    const status = await t.engine.sessions.status(t.space, ref.sessionId);
    expect(status).toMatchObject({ kind: "checkout", running: false, branch: session.branch });
    expect(status.status).toMatchObject({ clean: false, appCommits: 0 });
    expect(status.status!.stat.files.map((f) => f.path).sort()).toEqual([
      "committed.md",
      "loose.md",
    ]);
    const diff = await t.engine.sessions.diff(t.space, ref.sessionId);
    expect(JSON.stringify(diff)).toContain("by the agent");
    const patch = await t.engine.sessions.diffFile(t.space, ref.sessionId, "loose.md");
    expect(JSON.stringify(patch)).toContain("left behind");
    // The run's report carries the same file list.
    const report = (await t.events(sent.runId)).find((e) => e.type === "report");
    expect(report?.type === "report" && report.report.files.map((f) => f.path).sort()).toEqual([
      "committed.md",
      "loose.md",
    ]);

    const committed = await t.engine.sessions.commit(t.space, ref.sessionId, {
      message: "Add two files",
      by: by(),
    });
    expect(committed.sha).toMatch(/^[0-9a-f]{40}$/);
    // Committed as the owner, not as the agent.
    const user = await getUser(t.ownerId);
    expect(gitOut(dir, "log", "-1", "--format=%s|%an|%ae")).toBe(
      `Add two files|${user!.name}|${user!.email}`,
    );
    expect((await t.engine.sessions.status(t.space, ref.sessionId)).status).toMatchObject({
      clean: true,
      appCommits: 1,
    });
    expect(await getSession(t.space, ref.sessionId)).toMatchObject({
      tipSha: committed.sha,
      changes: "committed",
    });
    const audit = await listAudit(t.space, { target: ref.sessionId });
    expect(audit.map((a) => a.action)).toContain("session.commit");
  });

  it("pushes only what the owner approved, exactly as it was when they approved it", async () => {
    const { ws, remote } = await withRemote();
    const agent = await t.agent({ name: "Pusher", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(ref.threadId, "write", [
      { writeFile: { path: "feature.md", content: "v1\n" } },
      ...fakeScripts.reply("written"),
    ]);
    const dir = first.req.workdir;
    const branch = (await getSession(t.space, ref.sessionId))!.branch!;

    // Nothing leaves with uncommitted changes, or with nothing to push.
    await expect(
      t.engine.sessions.requestPr(t.space, ref.sessionId, { by: by() }),
    ).rejects.toMatchObject({
      code: "unsaved_work",
    });
    const c1 = await t.engine.sessions.commit(t.space, ref.sessionId, { message: "v1", by: by() });

    const asked = await t.engine.sessions.requestPr(t.space, ref.sessionId, {
      pushOnly: true,
      by: by(),
    });
    const card = await t.engine.approvals.get(t.space, asked.approvalId);
    expect(card).toMatchObject({
      status: "pending",
      action: "Push branch",
      origin: { kind: "session_action", sessionId: ref.sessionId, action: "pr" },
      binding: { kind: "push", branch, tipSha: c1.sha, remoteUrl: remote, base: "main" },
    });
    // Without a title the agent is asked; its answer here ("done") fails, so the chat's title names it.
    expect(card.summary).toContain("polvo/pusher");
    expect(card.binding).toMatchObject({ remoteBranch: "polvo/pusher" });
    expect(
      (await t.engine.approvals.list(t.space, { status: "pending", threadId: ref.threadId })).map(
        (a) => a.id,
      ),
    ).toEqual([asked.approvalId]);
    // Asking is not pushing.
    expect(remoteBranches(remote)).toBe("");

    // The branch moves on after the card was shown: approving the old card pushes nothing.
    await say(ref.threadId, "more", [
      { writeFile: { path: "feature.md", content: "v2\n" } },
      ...fakeScripts.reply("more"),
    ]);
    const c2 = await t.engine.sessions.commit(t.space, ref.sessionId, { message: "v2", by: by() });
    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", {
      userId: t.ownerId,
      via: "app",
    });
    const messages = () => listSessionMessages(t.space, ref.sessionId);
    await until(
      async () => (await messages()).some((m) => m.text.startsWith("Nothing was pushed")),
      "the refusal",
    );
    expect(remoteBranches(remote)).toBe("");

    // Denied: nothing either.
    const second = await t.engine.sessions.requestPr(t.space, ref.sessionId, {
      pushOnly: true,
      by: by(),
    });
    await t.engine.approvals.decide(t.space, second.approvalId, "deny", {
      userId: t.ownerId,
      via: "app",
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(remoteBranches(remote)).toBe("");

    // Approved as shown: the branch arrives at that commit.
    const third = await t.engine.sessions.requestPr(t.space, ref.sessionId, {
      title: "Add the feature",
      by: by(),
    });
    expect(await t.engine.approvals.get(t.space, third.approvalId)).toMatchObject({
      action: "Open pull request",
      binding: { kind: "pr", tipSha: c2.sha, title: "Add the feature" },
    });
    await t.engine.approvals.decide(t.space, third.approvalId, "approve", {
      userId: t.ownerId,
      via: "app",
    });
    // It lands on a readable name (office plan, decision 13); the local branch stays agent/*.
    await until(
      async () => (await messages()).some((m) => m.text.startsWith("Pushed polvo/add-the-feature")),
      "the push",
    );
    expect(remoteBranches(remote)).toBe(`polvo/add-the-feature ${c2.sha}`);
    expect((await t.engine.approvals.get(t.space, third.approvalId)).consumedAt).toBeTruthy();
    // The chat hears it before the proposal is moved and audited: wait for the audit row.
    const audit = await until(async () => {
      const rows = await listAudit(t.space, { target: ref.sessionId });
      return rows.some((a) => a.action === "session.pr") ? rows : null;
    }, "the audit");
    expect(audit.filter((a) => a.action === "session.pr")).toHaveLength(1);
    expect(audit.find((a) => a.action === "session.pr")).toMatchObject({
      actorKind: "owner",
      actorRef: t.ownerId,
    });
    expect(readFileSync(path.join(dir, "feature.md"), "utf8")).toBe("v2\n");
  });

  it("a failed approved push says its reason in plain words, without the error's class name", async () => {
    const { ws, remote } = await withRemote();
    const agent = await t.agent({ name: "Lost", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(ref.threadId, "write", [
      { writeFile: { path: "lost.md", content: "x\n" } },
      ...fakeScripts.reply("x"),
    ]);
    await t.engine.sessions.commit(t.space, ref.sessionId, { message: "x", by: by() });
    const asked = await t.engine.sessions.requestPr(t.space, ref.sessionId, {
      pushOnly: true,
      by: by(),
    });
    // The remote is gone by the time the owner approves.
    renameSync(remote, `${remote}-gone`);
    try {
      await t.engine.approvals.decide(t.space, asked.approvalId, "approve", {
        userId: t.ownerId,
        via: "app",
      });
      const said = await until(async () => {
        const texts = (await listSessionMessages(t.space, ref.sessionId)).map((m) => m.text);
        return texts.find((x) => x.startsWith("The push did not go through: ")) ?? null;
      }, "the failure");
      const reason = said.slice("The push did not go through: ".length);
      expect(reason).toBeTruthy();
      expect(reason).not.toMatch(/^\w*Error: /);
      const audit = await until(async () => {
        const rows = await listAudit(t.space, { target: ref.sessionId, action: "session.push" });
        return rows[0] ?? null;
      }, "the audit");
      expect(audit).toMatchObject({ detail: { ok: false, error: reason } });
    } finally {
      renameSync(`${remote}-gone`, remote);
    }
  });

  it("refuses to push without a remote, and discards only when the owner confirms", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "Local", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(ref.threadId, "write", [
      { writeFile: { path: "x.md", content: "x\n" } },
      ...fakeScripts.reply("x"),
    ]);
    await t.engine.sessions.commit(t.space, ref.sessionId, { message: "x", by: by() });
    await expect(
      t.engine.sessions.requestPr(t.space, ref.sessionId, { by: by() }),
    ).rejects.toMatchObject({
      code: "refused",
    });

    expect(await t.engine.sessions.discard(t.space, ref.sessionId, { by: by() })).toEqual({
      needsConfirm: true,
    });
    expect(existsSync(first.req.workdir)).toBe(true);
    expect(
      await t.engine.sessions.discard(t.space, ref.sessionId, { confirm: true, by: by() }),
    ).toEqual({
      needsConfirm: false,
    });
    expect(existsSync(first.req.workdir)).toBe(false);
    expect(await getSession(t.space, ref.sessionId)).toMatchObject({
      checkoutPath: null,
      changes: "discarded",
    });
    expect(await t.engine.sessions.status(t.space, ref.sessionId)).toMatchObject({ kind: "none" });
    // The chat goes on in a new folder from the base branch.
    const next = await say(ref.threadId, "again", fakeScripts.reply("again"));
    expect(existsSync(path.join(next.req.workdir, "README.md"))).toBe(true);
    expect(existsSync(path.join(next.req.workdir, "x.md"))).toBe(false);
  });

  it("answers what a routine step needs to know about a thread, and null for none", async () => {
    const sessions = t.kernel.services.get(Sessions);
    const agent = await t.agent({ name: "Poster" });
    const main = await sessions.agentThread(t.space, agent.id);
    const other = await t.engine.threads.create(t.space, agent.id, { title: "Work loop" });
    const child = await t.engine.threads.create(t.space, agent.id, {
      origin: "child",
      parentThreadId: main.threadId,
    });
    const routine = await sessions.routineThread(
      t.space,
      (await createAutomation(t.space, { name: "Brief" })).id,
    );

    expect(await sessions.thread(t.space, main.threadId)).toEqual({
      threadId: main.threadId,
      kind: "agent",
      agentId: agent.id,
      archived: false,
      child: false,
    });
    expect(await sessions.thread(t.space, other.threadId)).toMatchObject({
      agentId: agent.id,
      archived: false,
      child: false,
    });
    expect(await sessions.thread(t.space, child.threadId)).toMatchObject({ child: true });
    expect(await sessions.thread(t.space, routine.threadId)).toMatchObject({
      kind: "routine",
      agentId: null,
    });

    await t.engine.threads.archive(t.space, other.threadId);
    expect(await sessions.thread(t.space, other.threadId)).toMatchObject({ archived: true });
    await t.engine.threads.delete(t.space, other.threadId, { by: by() });
    expect(await sessions.thread(t.space, other.threadId)).toBeNull();
    expect(await sessions.thread(t.space, "not-a-thread")).toBeNull();
  });

  it("answers the space's main agent as getMainAgent reads it, on every call", async () => {
    const sessions = t.kernel.services.get(Sessions);
    const before = (await getSpaceSettings(t.space)).defaultAgentId;
    try {
      const chief = await t.agent({ name: "Chief", directChat: true });
      await updateSpaceSettings(t.space, { defaultAgentId: chief.id });
      expect(await sessions.mainAgent(t.space)).toEqual({ id: chief.id });
      const next = await t.agent({ name: "Next", directChat: true });
      await updateSpaceSettings(t.space, { defaultAgentId: next.id });
      expect(await sessions.mainAgent(t.space)).toEqual({ id: next.id });
      await updateSpaceSettings(t.space, { defaultAgentId: null });
      const fallback = await getMainAgent(t.space);
      expect(await sessions.mainAgent(t.space)).toEqual(fallback ? { id: fallback.id } : null);
    } finally {
      await updateSpaceSettings(t.space, { defaultAgentId: before });
    }
  });

  it("gives a chat without a workspace a scratch folder, and stores an image for the run to read", async () => {
    const agent = await t.agent({ name: "Scratch" });
    const ref = await t.kernel.services.get(Sessions).agentThread(t.space, agent.id);
    const id = "11111111-1111-4111-8111-111111111111";
    const placed = await t.engine.sessions.saveAttachment(t.space, ref.sessionId, {
      id,
      name: "dot.png",
      bytes: PNG.length,
      open: () => Promise.resolve(Readable.from([PNG])),
    });
    expect(placed).toEqual({ path: `.polvo/attachments/${id}/dot.png` });
    const saved = { path: placed.path, mime: "image/png" };

    fake.script(fakeScripts.reply("seen"));
    const sent = await t.engine.threads.send(t.space, ref.threadId, {
      text: "look at this",
      origin: owner(t.ownerId),
      // The host's own fields stay in the message; the harness gets the path and the type.
      attachments: [{ ...saved, id, name: "dot.png", bytes: PNG.length }],
    });
    if (sent.kind !== "started") throw new Error("not started");
    await t.done(sent.runId);
    const req = fake.runs.find((r) => r.runId === sent.runId)!;
    expect(req.workdir.startsWith(path.join(t.dataDir, "scratch"))).toBe(true);
    expect(req.attachments).toStrictEqual([saved]);
    expect(readFileSync(path.join(req.workdir, saved.path))).toEqual(PNG);
    const stored = (await listSessionMessages(t.space, ref.sessionId)).find(
      (m) => m.runId === sent.runId,
    );
    expect(stored?.attachments).toEqual([{ ...saved, id, name: "dot.png", bytes: PNG.length }]);
    // No repository of its own, no network by default, memory still linked.
    expect(existsSync(path.join(req.workdir, ".git"))).toBe(false);
    expect(req.network).toBe(false);
    // b-fix3: the space's harness state folder (Cursor's chats), beside its HOME, not in it; in
    // development the host's alone.
    expect(req.stateDir).toBe(
      path.join(t.dataDir, "harness-state", t.space.schemaName.slice("space_".length)),
    );
    expect(statSync(req.stateDir!).mode & 0o7777).toBe(0o700);
    expect(lstatSync(path.join(req.workdir, ".polvo", "memory", agent.slug)).isSymbolicLink()).toBe(
      true,
    );
    expect(req.memoryDir).toBe(
      realpathSync(path.join(req.workdir, ".polvo", "memory", agent.slug)),
    );
    expect(await t.engine.sessions.status(t.space, ref.sessionId)).toMatchObject({
      kind: "scratch",
    });
    await expect(
      t.engine.sessions.requestPr(t.space, ref.sessionId, { by: by() }),
    ).rejects.toMatchObject({
      code: "no_checkout",
    });

    // The kernel's `post`: a system line in the thread, with secrets masked by the engine.
    const posted = await t.kernel.services.get(Sessions).post(t.space, ref.sessionId, {
      author: { kind: "system" },
      text: "Routine finished.",
      idempotencyKey: "post-1",
    });
    const again = await t.kernel.services.get(Sessions).post(t.space, ref.sessionId, {
      author: { kind: "system" },
      text: "Routine finished.",
      idempotencyKey: "post-1",
    });
    expect(again).toEqual(posted);
  });

  it("runs without a stateDir, with one warning, when the harness state folder cannot be made", async () => {
    // A file where the root should be: ensureHarnessState fails (ENOTDIR) and the runner leaves
    // the field out instead of failing the run (b-fix3).
    const root = path.join(t.dataDir, "harness-state");
    const aside = `${root}-aside`;
    if (existsSync(root)) renameSync(root, aside);
    writeFileSync(root, "not a folder");
    const before = t.log.entries.length;
    try {
      const agent = await t.agent({ name: "Stateless" });
      const ref = await t.kernel.services.get(Sessions).agentThread(t.space, agent.id);
      const { req } = await say(ref.threadId, "hello", fakeScripts.reply("hi"));
      expect(req.stateDir).toBeUndefined();
      const warned = t.log.entries
        .slice(before)
        .filter((e) => e.msg === "the space's harness state folder could not be made");
      expect(warned).toHaveLength(1);
      expect(warned[0]).toMatchObject({ level: "warn", data: { runId: req.runId } });
    } finally {
      rmSync(root, { force: true });
      if (existsSync(aside)) renameSync(aside, root);
    }
  });
});
