// The engine with no product extension registered (02-engine-boundaries.spec.md, "Without a
// provider"): the core imports no delegation or orchestration, so `startEngine` with nothing
// extended still boots, runs a turn, and pushes a branch through a plain approval card.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import { listAudit, listSessionMessages, updateWorkspace } from "@polvo/db";

import type { PublishedInfo } from "../../src/sessions/errors.js";
import { owner, startEngine, until } from "../support/engine.js";
import type { TestEngine } from "../support/engine.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import type { TestDb } from "../support/safety-db.js";

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const gitOut = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** Host tools the product extensions serve; none of them exists on a plain engine. */
const PRODUCT_TOOLS = [
  "delegate",
  "spawn",
  "merge_child",
  "git_status",
  "propose_pull_request",
  "update_pull_request",
  "withdraw_pull_request",
  "list_pull_requests",
];

describe.skipIf(!reachable)("an engine with no product extension", () => {
  let db: TestDb;
  let t: TestEngine;
  let fake: FakeHarness;
  const published: PublishedInfo[] = [];

  beforeAll(async () => {
    db = await openTestDb();
    fake = createFakeHarness();
    t = await startEngine({ space: await db.space(), harnesses: [fake] });
    t.engine.internals.actions.onPublished((_space, info) => {
      published.push(info);
    });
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
    const outcome = await t.done(sent.runId);
    return { ...sent, outcome, req: fake.runs.find((r) => r.runId === sent.runId)! };
  }
  /** A chat of an agent on a folder whose remote is a bare repository on disk, with one commit kept. */
  async function committedChat(name: string) {
    const ws = await t.workspace();
    const remote = path.join(t.dataDir, "remotes", `${ws.id}.git`);
    mkdirSync(remote, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await updateWorkspace(t.space, ws.id, { remoteUrl: remote });
    const agent = await t.agent({ name, defaultWorkspaceId: ws.id });
    const ref = await t.engine.threads.open(t.space, agent.id);
    const turn = await say(ref.threadId, "write", [
      { writeFile: { path: "plain.md", content: "plain\n" } },
      ...fakeScripts.reply("written"),
    ]);
    const kept = await t.engine.sessions.commit(t.space, ref.sessionId, { message: "plain", by: by() });
    return { ws, remote, ref, turn, sha: kept.sha! };
  }
  const messages = (sessionId: string) => listSessionMessages(t.space, sessionId);

  it("runs a turn to its end, with no product tool and no pull request guide", async () => {
    const { turn } = await committedChat("Plain");
    expect(turn.outcome.state).toBe("succeeded");
    for (const name of PRODUCT_TOOLS) expect(turn.req.mcp?.tools ?? []).not.toContain(name);
    expect(turn.req.instructions).not.toContain("## Pull requests");
  });

  it("opens a pull request through a plain card: the branch arrives when approved", async () => {
    const { ws, remote, ref, sha } = await committedChat("Carder");
    const asked = await t.engine.sessions.requestPr(t.space, ref.sessionId, {
      title: "Plain card",
      body: "A plain card.",
      by: by(),
    });
    const card = await t.engine.approvals.get(t.space, asked.approvalId);
    expect(card).toMatchObject({
      action: "Open pull request",
      summary: `Push polvo/plain-card to ${remote} and open a pull request into main.`,
      binding: {
        kind: "pr",
        workspaceId: ws.id,
        remoteBranch: "polvo/plain-card",
        tipSha: sha,
        base: "main",
        title: "Plain card",
        body: "A plain card.",
      },
    });

    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", {
      userId: t.ownerId,
      via: "app",
    });
    await until(
      async () =>
        (await messages(ref.sessionId)).some(
          (m) => m.text === "Pushed polvo/plain-card. Open the pull request from the link.",
        ),
      "the push",
    );
    expect(gitOut(remote, "rev-parse", "refs/heads/polvo/plain-card")).toBe(sha);
    await until(async () => {
      const rows = await listAudit(t.space, { target: ref.sessionId });
      return rows.some((a) => a.action === "session.pr");
    }, "the audit");
    const told = await until(
      () => published.find((p) => p.sessionId === ref.sessionId),
      "the published listener",
    );
    expect(told).toMatchObject({ kind: "pr", ok: true, error: null });
  });

});
