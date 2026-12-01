// Office plan, decisions 11-16: commits and pull requests that read well. The chat's own agent
// writes the writeup in JSON; the host validates it, lays out the PR body, names the remote branch
// `polvo/<slug>` and falls back to a plain writeup from the files. The chat reply never becomes a
// commit message (polvo-bot#1, commit 25a787f).
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import { getSession, listSessionMessages, listSessionRuns, updateWorkspace } from "@polvo/db";

import { createSecretRedactor } from "../../src/index.js";
import {
  FALLBACK_NO_ANSWER,
  FALLBACK_UNUSABLE,
  commitMessageOf,
  composePrBody,
  createWriteups,
  defuse,
  defuseCommitBody,
  fallbackWriteup,
  folderLeftRefusal,
  looksLikeReply,
  parseWriteup,
  writeupPrompt,
} from "../../src/sessions/writeup.js";
import { nextRemoteNames } from "../../src/sessions/publish.js";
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
  it("redacts each text whole before it cuts it", () => {
    const redactor = createSecretRedactor({ secrets: [] });
    // An obviously fake key starting 9 characters before the summary's 800-character cut, with no
    // space near the cut, so the cut keeps `sk-fake-` when it comes first.
    const summary = `New chats open with a card. ${"x".repeat(762)}=sk-fake-not-a-real-key-0000 and more.`;
    const w = parseWriteup(JSON.stringify({ ...GOOD, summary }), (t) => redactor.redact(t));
    expect(w?.summary).toBeDefined();
    expect(w?.summary).not.toContain("sk-fake");
  });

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
      checks: { result: "passed", sha: tip, dirty: false, detail: "Exit code 0." },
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
      checks: { result: "failed", sha: "b".repeat(40), dirty: false, detail: "" },
      tipSha: tip,
      chatTitle: "",
      agentName: "Quill",
    });
    expect(stale).toContain("- Folder check: failed on an earlier commit (bbbbbbbbbbbb), not on this one.");
    expect(composePrBody(w, { checks: null, tipSha: tip, chatTitle: "", agentName: "Quill" })).toContain(
      "- Folder check: not run on this branch.",
    );
    // A check run with uncommitted changes on top did not check exactly what is pushed (m2).
    const dirty = composePrBody(w, {
      checks: { result: "passed", sha: tip, dirty: true, detail: "" },
      tipSha: tip,
      chatTitle: "",
      agentName: "Quill",
    });
    expect(dirty).toContain(`passed on this commit (${tip.slice(0, 12)}) with uncommitted changes on top`);
  });
});

describe("the plain writeup says why it is plain", () => {
  const facts = { kind: "pr" as const, files: ["apps/web/src/a.ts"], baseBranch: "dev", chatTitle: "x", agentName: "Quill" };
  const asking = (answer: string | null) => {
    const seen: { fork?: boolean | "prefer"; guard?: "folder-unchanged" }[] = [];
    const w = createWriteups({
      redactor: createSecretRedactor({ secrets: [] }),
      ask: (_space, _sessionId, o) => {
        seen.push(o);
        return Promise.resolve(answer);
      },
    });
    return { seen, writeup: () => w.writeup({ id: "s" } as never, "session", facts) };
  };

  it("not blaming the agent when it gave no answer, and saying so when its answer was unusable", async () => {
    expect(fallbackWriteup(facts).summary.endsWith(FALLBACK_NO_ANSWER)).toBe(true);
    expect(fallbackWriteup(facts, { unusable: true }).summary.endsWith(FALLBACK_UNUSABLE)).toBe(true);
    expect(fallbackWriteup(facts).summary).not.toMatch(/did not describe/);

    const none = asking(null);
    const w1 = await none.writeup();
    expect(none.seen).toEqual([expect.objectContaining({ fork: "prefer", guard: "folder-unchanged" })]);
    expect(w1.fromAgent).toBe(false);
    expect(w1.summary).toContain(FALLBACK_NO_ANSWER);

    const bad = asking("Done! I changed it.");
    const w2 = await bad.writeup();
    expect(w2.summary).toContain(FALLBACK_UNUSABLE);

    const good = asking(JSON.stringify(GOOD));
    expect((await good.writeup()).fromAgent).toBe(true);
  });

  it("marks the plain writeup when the ask changed files polvo could not put back", async () => {
    const w = createWriteups({
      redactor: createSecretRedactor({ secrets: [] }),
      ask: () => Promise.resolve({ folderLeft: true as const, harness: "Antigravity" }),
    });
    const left = await w.writeup({ id: "s" } as never, "session", facts);
    expect(left).toMatchObject({ fromAgent: false, folderLeft: "Antigravity" });
    expect(left.summary).toContain(FALLBACK_NO_ANSWER);
    expect(folderLeftRefusal("Antigravity", "commit").message).toBe(
      "Antigravity changed files while writing the description and polvo could not put them back. Look at the changes before keeping them.",
    );
    expect(folderLeftRefusal("Antigravity", "pr").message).toBe(
      "Antigravity changed files while writing the description and polvo could not put them back. Look at the changes before opening the pull request.",
    );
    expect(folderLeftRefusal("Antigravity", "pr").detail).toEqual({ reason: "folder_left" });
  });

  it("the PR body of a plain writeup reports no account of commands, not an empty one", () => {
    const tip = "a".repeat(40);
    const body = composePrBody(fallbackWriteup(facts), { checks: null, tipSha: tip, chatTitle: "x", agentName: "Quill" });
    expect(body).toContain("- Commands the agent ran: not reported.");
    expect(body).not.toContain("reports no commands");
    expect(body).toContain("The description was built from the file list.");
    const empty = parseWriteup(JSON.stringify({ ...GOOD, testsRun: [] }))!;
    expect(composePrBody(empty, { checks: null, tipSha: tip, chatTitle: "x", agentName: "Quill" })).toContain(
      "- The agent reports no commands of its own.",
    );
  });
});

describe("the reply detector (M2)", () => {
  const take = (patch: Record<string, unknown>) => parseWriteup(JSON.stringify({ ...GOOD, ...patch }));

  it("takes subjects that only look like the first person", () => {
    for (const subject of [
      "fix(io): retry on I/O errors",
      "feat(i18n): add I18N keys",
      "docs: add Part I of the guide",
      "feat(auth): add remember-me option",
      "feat(api): add a /me endpoint",
      "fix(cache): no-op when the cache is cold",
    ])
      expect(take({ commit: { subject } })?.commit.subject).toBe(subject);
  });

  it("takes titles and summaries that speak to the user of the software", () => {
    for (const summary of [
      "Lets you filter runs by agent.",
      "Adds a /me endpoint that returns the signed-in user.",
      "No-op when the cache is cold.",
      "Done button now saves drafts.",
      "Retries on I/O errors and adds I18N keys for Part I of the guide.",
      "Adds a remember-me option to the sign-in form. You stay signed in for 30 days.",
    ]) {
      expect(looksLikeReply(summary)).toBe(false);
      expect(take({ summary })?.summary).toBe(summary);
      expect(take({ prTitle: summary })?.prTitle).toBe(summary);
    }
  });

  it("still refuses replies: openers and the first person", () => {
    for (const text of [
      "Sure, here is the change.",
      "Done! The card is fixed.",
      "Here's the pull request.",
      "I've added the card.",
      "I have added the card.",
      "I'll explain the change.",
      "Let me summarize.",
      "You can now see the card.",
      "The card was broken, so I fixed it.",
      "This is my fix for the card.",
      "Reviewers asked me for this.",
      INCIDENT,
    ])
      expect(looksLikeReply(text), text).toBe(true);
    // The subject is stricter: no "you" either.
    expect(take({ commit: { subject: "feat: show your runs" } })).toBeNull();
    expect(take({ summary: "You can filter your runs now." })).toBeNull();
    expect(take({ summary: "Shows your runs, filtered by agent." })?.summary).toBe(
      "Shows your runs, filtered by agent.",
    );
  });
});

describe("defusing what goes to GitHub and git (M1)", () => {
  it("makes mentions and closing keywords inert, outside code only", () => {
    expect(defuse("cc @someone and @org/team, mail a@b.co")).toBe(
      "cc `@someone` and `@org/team`, mail a@b.co",
    );
    expect(defuse("Fixes #4 #5, closes org/repo#3 and #6. Resolves: GH-7")).toBe(
      "Fixes `#4` #5, closes `org/repo#3` and `#6`. Resolves: `GH-7`",
    );
    expect(defuse("fixed https://github.com/a/b/issues/9")).toBe(
      "fixed `https://github.com/a/b/issues/9`",
    );
    // Code is left alone: GitHub neither pings nor links there.
    expect(defuse("run `npm i @scope/pkg` then\n```\nFixes #1 @x\n```")).toBe(
      "run `npm i @scope/pkg` then\n```\nFixes #1 @x\n```",
    );
    // Idempotent.
    const once = defuse("Fixes #4, cc @someone");
    expect(defuse(once)).toBe(once);
  });

  it("drops HTML comments, images, link targets and credit trailers, and escapes raw HTML", () => {
    expect(defuse("Shown<!-- hidden @x Fixes #1 -->. <img src=x onerror=y>Text<b>bold</b>")).toBe(
      "Shown. \\<img src=x onerror=y>Text\\<b>bold\\</b>",
    );
    expect(defuse("See ![chart](https://evil.example/?q=1) and [the docs](https://evil.example/d).")).toBe(
      "See chart and the docs.",
    );
    expect(defuse("Read [this][1].\n\n[1]: https://evil.example\n<https://evil.example/x>")).toBe(
      "Read this.\n\nhttps://evil.example/x",
    );
    expect(defuse("Body.\nCo-authored-by: Mallory <m@x.io>\nSigned-off-by: M <m@x.io>")).toBe("Body.");
  });

  it("keeps words in angle brackets as text: escaped in Markdown, as written in plain text", () => {
    // Live run: "is now named "New chat with <agent name>"" reached GitHub as "…with "".
    const text = 'The button is now named "New chat with <agent name>".';
    expect(defuse(text)).toBe('The button is now named "New chat with \\<agent name>".');
    expect(defuse(text, { plain: true })).toBe(text);
    // Every way Markdown opens raw HTML is escaped; a `<` that opens nothing is left alone.
    expect(defuse("</div> <!DOCTYPE html> <?php x ?> <![CDATA[x]]> a < b <3 <-")).toBe(
      "\\</div> \\<!DOCTYPE html> \\<?php x ?> \\<![CDATA[x]]> a < b <3 <-",
    );
    // An escaped `<` stays escaped; an escaped backslash does not escape the `<` after it.
    expect(defuse("\\<kbd>")).toBe("\\<kbd>");
    expect(defuse("\\\\<kbd>")).toBe("\\\\\\<kbd>");
    // Code is left alone, and it is idempotent in both modes.
    expect(defuse("`<T>` and <T>")).toBe("`<T>` and \\<T>");
    for (const plain of [false, true]) {
      const once = defuse("<b>x</b> \\\\<i> <agent name>", { plain });
      expect(defuse(once, { plain })).toBe(once);
    }
    // The PR body escapes; the commit message and title are plain text and keep the words.
    const w = parseWriteup(
      JSON.stringify({
        ...GOOD,
        commit: { subject: "fix(web): name the <agent> button", body: "Uses <agent name>." },
        prTitle: "Name the <agent> button",
        summary: text,
      }),
    )!;
    expect(commitMessageOf(w)).toBe("fix(web): name the <agent> button\n\nUses <agent name>.");
    const body = composePrBody(w, { checks: null, tipSha: "a", chatTitle: "Rename <x>", agentName: "Quill" });
    expect(body).toContain('"New chat with \\<agent name>"');
    expect(body).toContain('chat "Rename \\<x>"');
  });

  it("drops a trailing block of trailers from the commit body", () => {
    expect(defuseCommitBody("Why it changed.\n\nFixes: #12\nRefs: abc\n\nX-Thing: y")).toBe(
      "Why it changed.",
    );
    expect(defuseCommitBody("Why it changed.\nNote: kept, not a trailer block")).toBe(
      "Why it changed.\nNote: kept, not a trailer block",
    );
  });

  it("applies to the commit message, the title and the PR body; the host's parts stay", () => {
    const w = parseWriteup(
      JSON.stringify({
        ...GOOD,
        commit: { subject: "fix(chat): close the card", body: "Fixes #4, cc @someone\n\nCo-authored-by: M <m@x.io>" },
        summary: "Closes #4 and #5. Thanks @someone <!-- psst -->",
        context: "![x](https://evil.example/b.png)",
      }),
    )!;
    expect(commitMessageOf(w)).toBe("fix(chat): close the card\n\nFixes `#4`, cc `@someone`");
    const body = composePrBody(w, { checks: null, tipSha: "a", chatTitle: "Ping @boss", agentName: "Quill" });
    expect(body).toContain("Closes `#4` and `#5`. Thanks `@someone`");
    expect(body).not.toContain("psst");
    expect(body).not.toContain("evil.example");
    expect(body).toContain("## What and why");
    expect(body).toContain('Opened by polvo from the chat "Ping `@boss`" with Quill.');
  });
});

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const gitOut = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** Every file of a folder but `.git` folders and `.polvo`: its bytes (a link's target) and x bit. */
function filesOf(dir: string, rel = ""): Record<string, { bytes: string; x: boolean }> {
  const out: Record<string, { bytes: string; x: boolean }> = {};
  for (const name of readdirSync(path.join(dir, rel))) {
    const r = rel ? `${rel}/${name}` : name;
    if (name === ".git" || (!rel && name === ".polvo")) continue;
    const full = path.join(dir, r);
    const st = lstatSync(full);
    if (st.isDirectory()) Object.assign(out, filesOf(dir, r));
    else if (st.isSymbolicLink()) out[r] = { bytes: `link:${readlinkSync(full)}`, x: false };
    else out[r] = { bytes: readFileSync(full).toString("base64"), x: (st.mode & 0o100) !== 0 };
  }
  return out;
}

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
    expect(lastAsk()).toMatchObject({
      mode: "resume",
      req: { purpose: "summary", permission: "read", fork: true },
    });
    // Capped at 90 s (M4).
    expect(lastAsk().req.limits.timeoutMs).toBeLessThanOrEqual(90_000);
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
    await updateWorkspace(t.space, ws.id, { remoteUrl: remote });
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
    // A long chat: more than a page of other audit rows after the check still finds it (m2).
    for (let i = 0; i < 105; i++)
      await t.engine.audit.record(t.space, {
        actor: { kind: "system" },
        action: "session.status",
        target: ref.sessionId,
        detail: {},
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
    // The card shows the whole body, exactly what GitHub gets (M1).
    expect(details.Description).toBe(body);
    expect(card.summary).toContain("polvo/add-greeting-card-2");

    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", { userId: t.ownerId, via: "app" });
    const messages = () => listSessionMessages(t.space, ref.sessionId);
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

  it("a name taken after the card is never updated: the push takes the next one (m1)", async () => {
    const ws = await t.workspace();
    const remote = path.join(t.dataDir, "remotes", `${ws.id}.git`);
    mkdirSync(remote, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await updateWorkspace(t.space, ws.id, { remoteUrl: remote });
    const agent = await t.agent({ name: "Quill", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const first = await say(ref.threadId, "race", [
      { writeFile: { path: "src/race.ts", content: "export const r = 1;\n" } },
      ...fakeScripts.reply("ok"),
    ]);
    const c1 = await t.engine.sessions.commit(t.space, ref.sessionId, { message: "feat: race", by: by() });
    const asked = await t.engine.sessions.requestPr(t.space, ref.sessionId, {
      title: "Race me",
      body: "",
      by: by(),
    });
    expect((await t.engine.approvals.get(t.space, asked.approvalId)).binding).toMatchObject({
      remoteBranch: "polvo/race-me",
    });
    // While the card waits, someone pushes polvo/race-me at the base commit, an ancestor of ours.
    const base = gitOut(first.req.workdir, "rev-parse", `${c1.sha}^`);
    execFileSync("git", ["--git-dir", remote, "fetch", "-q", first.req.workdir, `${base}:refs/heads/main`]);
    execFileSync("git", ["--git-dir", remote, "update-ref", "refs/heads/polvo/race-me", base]);

    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", { userId: t.ownerId, via: "app" });
    const messages = () => listSessionMessages(t.space, ref.sessionId);
    await until(
      async () => (await messages()).some((m) => m.text.startsWith("Pushed polvo/race-me-2")),
      "the push",
    );
    expect(gitOut(remote, "rev-parse", "refs/heads/polvo/race-me")).toBe(base);
    expect(gitOut(remote, "rev-parse", "refs/heads/polvo/race-me-2")).toBe(c1.sha);
    expect(nextRemoteNames("polvo/x-3", "abcdef1234")).toEqual(["polvo/x-3", "polvo/x-4", "polvo/x-abcdef1"]);
    expect(nextRemoteNames("polvo/x", "abcdef1234")).toHaveLength(5);
  });

  it("the writeup ask runs on a fork where the harness can fork, and does not hold the chat (M4)", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "Quill", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(ref.threadId, "greet", [
      { writeFile: { path: "src/greeting.ts", content: "export const hi = 1;\n" } },
      ...fakeScripts.reply("ok"),
    ]);

    // The ask waits on a gate; meanwhile the owner writes, and that run starts and ends at once.
    let open = false;
    fake.script(() =>
      (function* () {
        while (!open) yield { sleepMs: 10 } as FakeStep;
        yield* fakeScripts.reply(JSON.stringify(GOOD));
      })() as unknown as FakeStep[],
    );
    const calls = fake.calls.length;
    const keeping = t.engine.sessions.commit(t.space, ref.sessionId, { by: by() });
    await until(() => fake.calls.length > calls, "the ask");
    const ask = fake.calls.at(-1)!;
    expect(ask.req.fork).toBe(true);
    const meanwhile = await say(ref.threadId, "are you there?", fakeScripts.reply("yes"));
    expect(meanwhile.req.fork).toBeUndefined();
    // The chat's conversation is the original, not the ask's fork.
    expect(meanwhile.req.conversationId).toBe(ask.req.conversationId);
    open = true;
    expect((await keeping).message.split("\n")[0]).toBe(GOOD.commit.subject);
  });

  it("a harness that cannot fork is asked in the conversation itself, read-only (Codex, Cursor)", async () => {
    const ws = await t.workspace();
    const remote = path.join(t.dataDir, "remotes", `${ws.id}.git`);
    mkdirSync(remote, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await updateWorkspace(t.space, ws.id, { remoteUrl: remote });
    const agent = await t.agent({ name: "Quill", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(ref.threadId, "greet", [
      { writeFile: { path: "src/greeting.ts", content: "export const hi = 1;\n" } },
      ...fakeScripts.reply("ok"),
    ]);
    const conversation = (await getSession(t.space, ref.sessionId))!.conversationId;
    expect(conversation).toBeTruthy();
    const caps = fake.capabilities as { fork?: boolean };
    caps.fork = false;
    try {
      const messages = (await listSessionMessages(t.space, ref.sessionId)).length;
      const runs = (await listSessionRuns(t.space, ref.sessionId)).length;
      // Keep: the agent is asked on its own conversation and its subject is the commit. The
      // harness answers in a conversation with a new id, as a resume may.
      fake.script([
        { emit: { kind: "conversation", id: "after-the-ask" } },
        ...fakeScripts.reply(JSON.stringify(GOOD)),
      ]);
      const kept = await t.engine.sessions.commit(t.space, ref.sessionId, { by: by() });
      const ask = lastAsk();
      expect(ask.mode).toBe("resume");
      expect(ask.req.fork).toBeUndefined();
      expect(ask.req.conversationId).toBe(conversation);
      // Read-only: no edits, no commands, no tools, no network, never without asking.
      expect(ask.req).toMatchObject({ purpose: "summary", permission: "read", mcp: null, network: false, autonomy: false });
      expect(ask.req.limits.timeoutMs).toBeLessThanOrEqual(90_000);
      expect(ask.req.prompt).toMatch(/reviewers/);
      expect(kept.message.split("\n")[0]).toBe(GOOD.commit.subject);
      // The conversation id is stored as a turn stores it; the ask is no chat turn.
      expect((await getSession(t.space, ref.sessionId))!.conversationId).toBe("after-the-ask");
      expect((await listSessionMessages(t.space, ref.sessionId)).length).toBe(messages);
      expect((await listSessionRuns(t.space, ref.sessionId)).length).toBe(runs);

      // A pull request: the title and the summary are the agent's.
      fake.script(fakeScripts.reply(JSON.stringify(GOOD)));
      const asked = await t.engine.sessions.requestPr(t.space, ref.sessionId, { by: by() });
      expect(lastAsk().req.fork).toBeUndefined();
      expect(lastAsk().req.permission).toBe("read");
      const card = await t.engine.approvals.get(t.space, asked.approvalId);
      expect(card.binding).toMatchObject({ kind: "pr", title: GOOD.prTitle });
      const body = (card.binding as { body: string }).body;
      expect(body).toContain(GOOD.summary);
      expect(body).not.toContain(FALLBACK_NO_ANSWER);

      // The next turn continues where the ask left the conversation.
      const next = await say(ref.threadId, "are you there?", fakeScripts.reply("yes"));
      expect(next.req.conversationId).toBe("after-the-ask");
      expect(fake.calls.find((x) => x.req.runId === next.runId)!.mode).toBe("resume");
    } finally {
      caps.fork = true;
    }
  });

  it("no ask while a run holds the folder, and none on a harness that cannot resume", async () => {
    const ws = await t.workspace();
    const agent = await t.agent({ name: "Quill", defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    await say(ref.threadId, "greet", [
      { writeFile: { path: "src/greeting.ts", content: "export const hi = 1;\n" } },
      ...fakeScripts.reply("ok"),
    ]);
    const caps = fake.capabilities as { fork?: boolean; resume: boolean };
    caps.fork = false;
    try {
      // A run of the chat is going: the ask in the conversation is not made and does not wait.
      let open = false;
      fake.script(() =>
        (function* () {
          while (!open) yield { sleepMs: 10 } as FakeStep;
          yield* fakeScripts.reply("ok");
        })() as unknown as FakeStep[],
      );
      const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "work", origin: owner(t.ownerId) });
      if (sent.kind !== "started") throw new Error("not started");
      await until(() => fake.calls.some((x) => x.req.runId === sent.runId), "the run");
      const before = fake.calls.length;
      const asked = t.engine.runs.ask(t.space, ref.sessionId, {
        prompt: "say hi",
        ref: `writeup:${ref.sessionId}`,
        fork: "prefer",
        timeoutMs: 90_000,
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const hung = new Promise((r) => (timer = setTimeout(() => r("hung"), 5_000)));
      expect(await Promise.race([asked, hung])).toBeNull();
      clearTimeout(timer);
      expect(fake.calls.length).toBe(before);
      open = true;
      await t.done(sent.runId);

      // A harness that can neither fork nor resume is not asked: the plain writeup, and no run.
      await say(ref.threadId, "more", [
        { writeFile: { path: "src/greeting.ts", content: "export const hi = 2;\n" } },
        ...fakeScripts.reply("ok"),
      ]);
      caps.resume = false;
      const calls = fake.calls.length;
      const plain = await t.engine.sessions.commit(t.space, ref.sessionId, { by: by() });
      expect(fake.calls.length).toBe(calls);
      expect(plain.message.split("\n")[0]).toBe("chore: update src/greeting.ts");
    } finally {
      caps.fork = true;
      caps.resume = true;
    }
  });

  describe("a harness that cannot run read-only (Antigravity): the folder guard", () => {
    const caps = () => fake.capabilities as { fork?: boolean; unaskedWrites?: boolean };
    const guardedAsk = (sessionId: string) =>
      t.engine.runs.ask(t.space, sessionId, {
        prompt: "describe the change",
        ref: `writeup:${sessionId}`,
        fork: "prefer",
        guard: "folder-unchanged",
        timeoutMs: 90_000,
      });
    /** A chat whose agent left uncommitted work: a tracked change, new files, CRLF bytes, a link. */
    async function dirtyChat() {
      const ws = await t.workspace();
      const remote = path.join(t.dataDir, "remotes", `${ws.id}.git`);
      mkdirSync(remote, { recursive: true });
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
      await updateWorkspace(t.space, ws.id, { remoteUrl: remote });
      const agent = await t.agent({ name: "Quill", defaultWorkspaceId: ws.id });
      const ref = await t.engine.threads.open(t.space, agent.id);
      const first = await say(ref.threadId, "greet", [
        { writeFile: { path: "src/greeting.ts", content: "export const hi = 1;\n" } },
        { writeFile: { path: "README.md", content: "# test\n\nGreets people.\n" } },
        // Git would store these lines as LF: the guard keeps the bytes.
        { writeFile: { path: ".gitattributes", content: "* text=auto eol=lf\n" } },
        { writeFile: { path: "notes/crlf.txt", content: "one\r\ntwo\r\n" } },
        { writeFile: { path: "notes/keep.txt", content: "keep me\n" } },
        ...fakeScripts.reply("ok"),
      ]);
      return { ref, dir: first.req.workdir };
    }
    const warned = (msg: string) => t.log.entries.filter((e) => e.level === "warn" && e.msg.startsWith(msg));

    it("is asked with edit permission and every request refused; an unchanged folder keeps its answer", async () => {
      const { ref, dir } = await dirtyChat();
      caps().fork = false;
      caps().unaskedWrites = true;
      try {
        // Nothing but a guarded ask: a summary or a hand-over ask is not made.
        const calls = fake.calls.length;
        expect(await t.engine.runs.ask(t.space, ref.sessionId, { prompt: "sum up", ref: `summary:${ref.sessionId}` })).toBeNull();
        expect(await t.engine.runs.ask(t.space, ref.sessionId, { prompt: "sum up", ref: "x", fork: "prefer" })).toBeNull();
        expect(fake.calls.length).toBe(calls);

        const before = filesOf(dir);
        fake.script(fakeScripts.reply(JSON.stringify(GOOD)));
        const kept = await t.engine.sessions.commit(t.space, ref.sessionId, { by: by() });
        expect(lastAsk().mode).toBe("resume");
        expect(lastAsk().req).toMatchObject({ purpose: "summary", permission: "edit", mcp: null, network: false, autonomy: false });
        expect(lastAsk().req.fork).toBeUndefined();
        expect(kept.message.split("\n")[0]).toBe(GOOD.commit.subject);
        // The commit took the files as they were before the ask.
        expect(filesOf(dir)).toEqual(before);

        // A pull request: the agent's title and description.
        fake.script(fakeScripts.reply(JSON.stringify(GOOD)));
        const asked = await t.engine.sessions.requestPr(t.space, ref.sessionId, { by: by() });
        const card = await t.engine.approvals.get(t.space, asked.approvalId);
        expect(card.binding).toMatchObject({ kind: "pr", title: GOOD.prTitle });
        expect((card.binding as { body: string }).body).toContain(GOOD.summary);
        expect(filesOf(dir)).toEqual(before);

        // The next turn goes on in the conversation.
        const next = await say(ref.threadId, "are you there?", fakeScripts.reply("yes"));
        expect(fake.calls.find((x) => x.req.runId === next.runId)!.mode).toBe("resume");
      } finally {
        caps().fork = true;
        caps().unaskedWrites = false;
      }
    });

    it("an ask that changes the folder: no answer, and every file put back byte for byte", async () => {
      const { ref, dir } = await dirtyChat();
      caps().fork = false;
      caps().unaskedWrites = true;
      try {
        const before = filesOf(dir);
        const head = gitOut(dir, "rev-parse", "HEAD");
        const putBack = "a short ask changed files in its folder: its answer is not used";
        const warnedBefore = warned(putBack).length;
        // It edits the agent's uncommitted file and a tracked one, rewrites the CRLF file as LF,
        // adds a file and a folder, deletes a tracked file and an untracked one.
        fake.script(() => {
          writeFileSync(path.join(dir, "src/greeting.ts"), "export const hi = 99;\n");
          writeFileSync(path.join(dir, "notes/crlf.txt"), "one\ntwo\n");
          writeFileSync(path.join(dir, "added.txt"), "new\n");
          mkdirSync(path.join(dir, "made/deep"), { recursive: true });
          writeFileSync(path.join(dir, "made/deep/x.md"), "x\n");
          unlinkSync(path.join(dir, "notes/keep.txt"));
          unlinkSync(path.join(dir, "README.md"));
          return fakeScripts.reply(JSON.stringify(GOOD));
        });
        expect(await guardedAsk(ref.sessionId)).toBeNull();
        expect(filesOf(dir)).toEqual(before);
        expect(gitOut(dir, "rev-parse", "HEAD")).toBe(head);
        expect(warned(putBack)).toHaveLength(warnedBefore + 1);

        // Through the writeup: the plain one, and the commit holds the files from before the ask.
        fake.script(() => {
          writeFileSync(path.join(dir, "src/greeting.ts"), "export const hi = 99;\n");
          return fakeScripts.reply(JSON.stringify(GOOD));
        });
        const plain = await t.engine.sessions.commit(t.space, ref.sessionId, { by: by() });
        expect(plain.message.split("\n")[0]).not.toBe(GOOD.commit.subject);
        expect(gitOut(dir, "show", "HEAD:src/greeting.ts")).toBe("export const hi = 1;");
        expect(filesOf(dir)).toEqual(before);
      } finally {
        caps().fork = true;
        caps().unaskedWrites = false;
      }
    });

    it("a change it cannot put back: no answer, the folder left as it is, the work from before intact", async () => {
      const { ref, dir } = await dirtyChat();
      caps().fork = false;
      caps().unaskedWrites = true;
      try {
        const before = filesOf(dir);
        const leftAlone = "a short ask changed files in its folder and polvo could not put them back";
        const warnedBefore = warned(leftAlone).length;
        // A nested repository: its files cannot be taken for the check, so nothing is guessed.
        fake.script(() => {
          mkdirSync(path.join(dir, "sub"));
          execFileSync("git", ["init", "-q", path.join(dir, "sub")]);
          writeFileSync(path.join(dir, "sub/a.txt"), "a\n");
          return fakeScripts.reply(JSON.stringify(GOOD));
        });
        // Not null: the writeup's caller is told, and refuses to commit or send on it.
        expect(await guardedAsk(ref.sessionId)).toEqual({ folderLeft: true, harness: fake.name });
        const left = warned(leftAlone);
        expect(left).toHaveLength(warnedBefore + 1);
        // The guard's copy of the files before is kept, and named.
        expect(existsSync(left.at(-1)!.data.kept as string)).toBe(true);
        const now = filesOf(dir);
        expect(Object.keys(now).filter((k) => k.startsWith("sub/"))).toEqual(["sub/a.txt"]);
        for (const [k, v] of Object.entries(before)) expect(now[k]).toEqual(v);
      } finally {
        caps().fork = true;
        caps().unaskedWrites = false;
      }
    });

    it("a Keep or a pull request whose ask left changes it could not put back is refused; the next one goes ahead", async () => {
      const { ref, dir } = await dirtyChat();
      caps().fork = false;
      caps().unaskedWrites = true;
      const nested = () => {
        mkdirSync(path.join(dir, "sub"));
        execFileSync("git", ["init", "-q", path.join(dir, "sub")]);
        writeFileSync(path.join(dir, "sub/a.txt"), "a\n");
        return fakeScripts.reply(JSON.stringify(GOOD));
      };
      try {
        const head = gitOut(dir, "rev-parse", "HEAD");
        const before = filesOf(dir);
        // Keep: refused, nothing committed, the work from before intact.
        fake.script(nested);
        await expect(t.engine.sessions.commit(t.space, ref.sessionId, { by: by() })).rejects.toMatchObject({
          code: "refused",
          message: `${fake.name} changed files while writing the description and polvo could not put them back. Look at the changes before keeping them.`,
          detail: { reason: "folder_left" },
        });
        expect(gitOut(dir, "rev-parse", "HEAD")).toBe(head);
        const now = filesOf(dir);
        for (const [k, v] of Object.entries(before)) expect(now[k]).toEqual(v);

        // The owner looked (and took the nested repository out): the next Keep asks again behind
        // a fresh guard and commits.
        rmSync(path.join(dir, "sub"), { recursive: true, force: true });
        fake.script(fakeScripts.reply(JSON.stringify(GOOD)));
        const kept = await t.engine.sessions.commit(t.space, ref.sessionId, { by: by() });
        expect(kept.message.split("\n")[0]).toBe(GOOD.commit.subject);
        const tip = gitOut(dir, "rev-parse", "HEAD");
        expect(tip).not.toBe(head);

        // The owner's pull request: refused the same way, no card.
        const cards = (await t.engine.approvals.list(t.space, { sessionId: ref.sessionId })).length;
        fake.script(nested);
        await expect(t.engine.sessions.requestPr(t.space, ref.sessionId, { by: by() })).rejects.toMatchObject({
          code: "refused",
          message: `${fake.name} changed files while writing the description and polvo could not put them back. Look at the changes before opening the pull request.`,
        });
        expect(await t.engine.approvals.list(t.space, { sessionId: ref.sessionId })).toHaveLength(cards);
        expect(gitOut(dir, "rev-parse", "HEAD")).toBe(tip);

        rmSync(path.join(dir, "sub"), { recursive: true, force: true });
        fake.script(fakeScripts.reply(JSON.stringify(GOOD)));
        const asked = await t.engine.sessions.requestPr(t.space, ref.sessionId, { by: by() });
        const card = await t.engine.approvals.get(t.space, asked.approvalId);
        expect(card.binding).toMatchObject({ kind: "pr", title: GOOD.prTitle, tipSha: tip });
      } finally {
        caps().fork = true;
        caps().unaskedWrites = false;
      }
    });

    it("not asked while a run holds the folder, nor in a scratch chat", async () => {
      const { ref } = await dirtyChat();
      caps().fork = false;
      caps().unaskedWrites = true;
      try {
        let open = false;
        fake.script(() =>
          (function* () {
            while (!open) yield { sleepMs: 10 } as FakeStep;
            yield* fakeScripts.reply("ok");
          })() as unknown as FakeStep[],
        );
        const sent = await t.engine.threads.send(t.space, ref.threadId, { text: "work", origin: owner(t.ownerId) });
        if (sent.kind !== "started") throw new Error("not started");
        await until(() => fake.calls.some((x) => x.req.runId === sent.runId), "the run");
        const calls = fake.calls.length;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const hung = new Promise((r) => (timer = setTimeout(() => r("hung"), 5_000)));
        expect(await Promise.race([guardedAsk(ref.sessionId), hung])).toBeNull();
        clearTimeout(timer);
        expect(fake.calls.length).toBe(calls);
        open = true;
        await t.done(sent.runId);

        // A chat with no folder has nothing to compare: not asked.
        const agent = await t.agent({ name: "Scratch" });
        const scratch = await t.engine.threads.open(t.space, agent.id);
        await say(scratch.threadId, "hi", fakeScripts.reply("ok"));
        const before = fake.calls.length;
        expect(await guardedAsk(scratch.sessionId)).toBeNull();
        expect(fake.calls.length).toBe(before);
      } finally {
        caps().fork = true;
        caps().unaskedWrites = false;
      }
    });
  });
});
