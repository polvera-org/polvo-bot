// Office plan, decisions 11-16: commits and pull requests that read well. The chat's own agent
// writes the writeup in JSON; the host validates it, lays out the PR body, names the remote branch
// `polvo/<slug>` and falls back to a plain writeup from the files. The chat reply never becomes a
// commit message (polvo-bot#1, commit 25a787f).
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import { listSessionMessages, updateWorkspace } from "@polvo/db";

import {
  commitMessageOf,
  composePrBody,
  fallbackWriteup,
  looksLikeReply,
  parseWriteup,
  writeupPrompt,
} from "../../src/sessions/writeup.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

/** The reply polvo-bot#1 was committed with. */
const INCIDENT =
  "Quill's part is done, but Scout's part was refused. The system won't let me hand work to Scout, so I did the research part myself.";

const GOOD = {
  commit: { subject: "feat(chat): add a greeting card", body: "The first message of a chat now\nshows who answers." },
  branch: "add-greeting-card",
  prTitle: "Add a greeting card to new chats",
  summary:
    "New chats open with a card naming the agent that answers. Owners asked who they were talking to before the first reply.",
  context: "The card is rendered by ChatIntro and reads the agent from the thread. No API change.",
  testsRun: ["pnpm --filter @polvo/web test -- chat", "pnpm --filter @polvo/web typecheck"],
};

describe("writeup parsing", () => {
  it("never takes a chat reply as a commit message", () => {
    expect(looksLikeReply(INCIDENT)).toBe(true);
    expect(parseWriteup(INCIDENT)).toBeNull();
    // Reply-like text inside the JSON is refused too, even in the conventional shape.
    expect(parseWriteup(JSON.stringify({ ...GOOD, commit: { subject: INCIDENT } }))).toBeNull();
    expect(
      parseWriteup(JSON.stringify({ ...GOOD, commit: { subject: "fix: I fixed the thing you asked for" } })),
    ).toBeNull();
    expect(parseWriteup(JSON.stringify({ ...GOOD, prTitle: "Done! Here's your PR" }))).toBeNull();
    expect(parseWriteup(JSON.stringify({ ...GOOD, summary: "I changed the card as you asked." }))).toBeNull();
  });

  it("refuses bad JSON, a missing field, and a subject that is not a Conventional Commit", () => {
    expect(parseWriteup("{ commit: nope")).toBeNull();
    expect(parseWriteup(null)).toBeNull();
    expect(parseWriteup(JSON.stringify({ ...GOOD, summary: undefined }))).toBeNull();
    for (const subject of [
      "Add a greeting card",
      "feature: add a greeting card",
      "feat:add",
      `feat: ${"x".repeat(80)}`,
    ])
      expect(parseWriteup(JSON.stringify({ ...GOOD, commit: { subject } }))).toBeNull();
  });

  it("takes a good answer, in a code fence, cleaned and capped", () => {
    const w = parseWriteup(
      "```json\n" +
        JSON.stringify({
          ...GOOD,
          branch: "polvo/Add Greeting\u0007 Card!!",
          context: `${GOOD.context}\u001b[31m`,
          testsRun: [...GOOD.testsRun, ...Array.from({ length: 10 }, (_, i) => `cmd ${i}`)],
        }) +
        "\n```",
    );
    expect(w).toMatchObject({
      commit: { subject: GOOD.commit.subject, body: GOOD.commit.body },
      branch: "add-greeting-card",
      prTitle: GOOD.prTitle,
      fromAgent: true,
    });
    expect([...w!.context].every((ch) => ch === "\n" || ch.charCodeAt(0) >= 0x20)).toBe(true);
    expect(w!.testsRun).toHaveLength(8);
    expect(commitMessageOf(w!)).toBe(`${GOOD.commit.subject}\n\n${GOOD.commit.body}`);
  });

  it("falls back to the changed files, never guessing why", () => {
    const one = fallbackWriteup({ files: ["apps/web/src/a.ts"], chatTitle: "", agentName: "Quill" });
    expect(one.commit.subject).toBe("chore: update apps/web/src/a.ts");
    const many = fallbackWriteup({
      files: ["apps/web/src/a.ts", "apps/web/src/b.ts", "apps/web/test/c.ts"],
      chatTitle: "Make the greeting nicer",
      agentName: "Quill",
    });
    expect(many).toMatchObject({
      commit: { subject: "chore: update 3 files in apps/web" },
      branch: "make-the-greeting-nicer",
      prTitle: "Update 3 files in apps/web",
      testsRun: [],
      fromAgent: false,
    });
    expect(many.commit.body).toContain("- apps/web/test/c.ts");
    const long = fallbackWriteup({ files: [`a/${"b".repeat(90)}.ts`], chatTitle: "", agentName: "" });
    expect(long.commit.subject.length).toBeLessThanOrEqual(72);
  });

  it("the prompt tells the agent who reads it", () => {
    const p = writeupPrompt({ kind: "pr", files: ["a.ts"], baseBranch: "dev", chatTitle: "x", agentName: "Quill" });
    expect(p).toMatch(/reviewers/);
    expect(p).toMatch(/do not reply to the owner/);
    expect(p).toContain("into dev");
  });

  it("lays out the PR body in four parts, the agent's account labelled as its own", () => {
    const w = parseWriteup(JSON.stringify(GOOD))!;
    const tip = "a".repeat(40);
    const body = composePrBody(w, {
      checks: { result: "passed", sha: tip, detail: "Exit code 0." },
      tipSha: tip,
      chatTitle: "Greet new chats",
      agentName: "Quill",
    });
    expect(body).toBe(
      [
        "## What and why",
        "",
        GOOD.summary,
        "",
        "## Checks done",
        "",
        `- Folder check: passed on this commit (${tip.slice(0, 12)}). Exit code 0.`,
        "- The agent reports running (its own account, not checked by polvo):",
        "  - `pnpm --filter @polvo/web test -- chat`",
        "  - `pnpm --filter @polvo/web typecheck`",
        "",
        "## Technical context",
        "",
        GOOD.context,
        "",
        "---",
        'Opened by polvo from the chat "Greet new chats" with Quill.',
      ].join("\n"),
    );
    const stale = composePrBody(w, {
      checks: { result: "failed", sha: "b".repeat(40), detail: "" },
      tipSha: tip,
      chatTitle: "",
      agentName: "Quill",
    });
    expect(stale).toContain("- Folder check: failed on an earlier commit (bbbbbbbbbbbb), not on this one.");
    expect(composePrBody(w, { checks: null, tipSha: tip, chatTitle: "", agentName: "Quill" })).toContain(
      "- Folder check: not run on this branch.",
    );
  });
});

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const gitOut = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

describe.skipIf(!reachable)("writeups in the engine", () => {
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
  const lastAsk = () => fake.calls.at(-1)!;

  it("Keep commits the agent's writeup, and never its reply", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "Quill", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(ref.threadId, "greet people", [
      { writeFile: { path: "src/greeting.ts", content: "export const hi = 1;\n" } },
      ...fakeScripts.reply(INCIDENT),
    ]);
    const dir = first.req.workdir;

    // The agent answers the writeup ask with a reply again: the plain writeup is used.
    fake.script(fakeScripts.reply(INCIDENT));
    const kept = await t.engine.sessions.commit(t.space, ref.sessionId, { by: by() });
    expect(lastAsk()).toMatchObject({ mode: "resume", req: { purpose: "summary", permission: "read" } });
    expect(lastAsk().req.prompt).toMatch(/reviewers/);
    expect(kept.message).toBe("chore: update src/greeting.ts\n\nFiles:\n- src/greeting.ts");
    expect(gitOut(dir, "log", "-1", "--format=%s")).toBe("chore: update src/greeting.ts");
    expect(gitOut(dir, "log", "-1", "--format=%B")).not.toContain("Scout");

    // A good answer is the commit.
    await say(ref.threadId, "more", [
      { writeFile: { path: "src/greeting.ts", content: "export const hi = 2;\n" } },
      ...fakeScripts.reply("Done! I changed it."),
    ]);
    fake.script(fakeScripts.reply(JSON.stringify(GOOD)));
    const good = await t.engine.sessions.commit(t.space, ref.sessionId, { by: by() });
    expect(good.message).toBe(commitMessageOf(parseWriteup(JSON.stringify(GOOD))!));
    expect(gitOut(dir, "log", "-1", "--format=%s")).toBe(GOOD.commit.subject);

    // Bad JSON: the plain writeup again.
    await say(ref.threadId, "again", [
      { writeFile: { path: "src/greeting.ts", content: "export const hi = 3;\n" } },
      ...fakeScripts.reply("ok"),
    ]);
    fake.script(fakeScripts.reply('{"commit": {"subject": "feat: x"'));
    const bad = await t.engine.sessions.commit(t.space, ref.sessionId, { by: by() });
    expect(bad.message.split("\n")[0]).toBe("chore: update src/greeting.ts");

    // A message the owner typed wins, and no run is spent on it.
    await say(ref.threadId, "last", [
      { writeFile: { path: "src/greeting.ts", content: "export const hi = 4;\n" } },
      ...fakeScripts.reply("ok"),
    ]);
    const calls = fake.calls.length;
    const typed = await t.engine.sessions.commit(t.space, ref.sessionId, { message: "fix: typed", by: by() });
    expect(typed.message).toBe("fix: typed");
    expect(fake.calls.length).toBe(calls);
  });

  it("a pull request gets a polvo/* branch, a title and a body on the card, and keeps its branch", async () => {
    const ws = await t.workspace();
    const remote = path.join(t.dataDir, "remotes", `${ws.id}.git`);
    mkdirSync(remote, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await t.db((d) => updateWorkspace(d, ws.id, { remoteUrl: remote }));
    // Someone else's work already has the name the agent will pick.
    const env = { ...process.env, GIT_AUTHOR_NAME: "x", GIT_AUTHOR_EMAIL: "x@x", GIT_COMMITTER_NAME: "x", GIT_COMMITTER_EMAIL: "x@x" };
    const tree = execFileSync("git", ["--git-dir", remote, "mktree"], { input: "", env }).toString().trim();
    const theirs = execFileSync("git", ["--git-dir", remote, "commit-tree", tree, "-m", "theirs"], { env })
      .toString()
      .trim();
    execFileSync("git", ["--git-dir", remote, "update-ref", "refs/heads/polvo/add-greeting-card", theirs]);

    const agent = await t.agent({ name: "Quill", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(ref.threadId, "greet", [
      { writeFile: { path: "src/greeting.ts", content: "export const hi = 1;\n" } },
      ...fakeScripts.reply(INCIDENT),
    ]);
    const c1 = await t.engine.sessions.commit(t.space, ref.sessionId, { message: "feat: greet", by: by() });
    // What run_checks records for this commit.
    await t.engine.audit.record(t.space, {
      actor: { kind: "system" },
      action: "session.checks",
      target: ref.sessionId,
      detail: { result: "passed", sha: c1.sha, dirty: false, detail: "Exit code 0." },
    });

    fake.script(fakeScripts.reply(JSON.stringify(GOOD)));
    const asked = await t.engine.sessions.requestPr(t.space, ref.sessionId, { by: by() });
    const card = await t.engine.approvals.get(t.space, asked.approvalId);
    expect(card.binding).toMatchObject({
      kind: "pr",
      remoteBranch: "polvo/add-greeting-card-2",
      title: GOOD.prTitle,
      base: "main",
    });
    const body = (card.binding as { body: string }).body;
    expect(body).toContain(GOOD.summary);
    expect(body).toContain(`- Folder check: passed on this commit (${c1.sha!.slice(0, 12)}). Exit code 0.`);
    expect(body).toContain("- The agent reports running (its own account, not checked by polvo):");
    expect(body).toContain('Opened by polvo from the chat "');
    expect(body).not.toContain("Scout");
    const details = Object.fromEntries((card.details ?? []).map((x) => [x.label, x.value]));
    expect(details).toMatchObject({ Branch: "polvo/add-greeting-card-2", Title: GOOD.prTitle });
    expect(details.Description).toMatch(/^## What and why New chats open/);
    expect(details.Description!.length).toBeLessThanOrEqual(300);
    expect(card.summary).toContain("polvo/add-greeting-card-2");

    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", { userId: t.ownerId, via: "app" });
    const messages = () => t.db((d) => listSessionMessages(d, ref.sessionId));
    await until(
      async () => (await messages()).some((m) => m.text.startsWith("Pushed polvo/add-greeting-card-2")),
      "the push",
    );
    expect(gitOut(remote, "rev-parse", "refs/heads/polvo/add-greeting-card-2")).toBe(c1.sha);
    expect(gitOut(remote, "rev-parse", "refs/heads/polvo/add-greeting-card")).toBe(theirs);
    expect(gitOut(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads/agent")).toBe("");

    // More work later goes to the same remote branch, whatever the agent would call it now.
    await say(ref.threadId, "more", [
      { writeFile: { path: "src/greeting.ts", content: "export const hi = 2;\n" } },
      ...fakeScripts.reply("ok"),
    ]);
    const c2 = await t.engine.sessions.commit(t.space, ref.sessionId, { message: "feat: more", by: by() });
    fake.script(fakeScripts.reply(JSON.stringify({ ...GOOD, branch: "something-else" })));
    const again = await t.engine.sessions.requestPr(t.space, ref.sessionId, { by: by() });
    expect((await t.engine.approvals.get(t.space, again.approvalId)).binding).toMatchObject({
      remoteBranch: "polvo/add-greeting-card-2",
      tipSha: c2.sha,
    });
    await t.engine.approvals.decide(t.space, again.approvalId, "approve", { userId: t.ownerId, via: "app" });
    await until(
      () => gitOut(remote, "rev-parse", "refs/heads/polvo/add-greeting-card-2") === c2.sha,
      "the second push",
    );
  });
});
