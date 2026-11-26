// The engine with no product extension registered (02-engine-boundaries.spec.md, "Without a
// provider"): the core imports no delegation, orchestration or proposals, so `startEngine` with
// nothing extended still boots, runs a turn, and pushes a branch through a plain approval card.
// A card bound to a proposal, which only a server that dropped proposals can still hold, ends with
// the chat told the push did not go through.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeHarness, fakeScripts } from "@polvo/kernel/testing";
import type { FakeHarness, FakeStep } from "@polvo/kernel/testing";
import { listAudit, listSessionMessages, updateWorkspace } from "@polvo/db";

import type { PrBinding } from "../../src/index.js";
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

  it("opens a pull request through a plain card: no proposal bound, the branch arrives when approved", async () => {
    const { ws, remote, ref, sha } = await committedChat("Carder");
    const asked = await t.engine.sessions.requestPr(t.space, ref.sessionId, {
      title: "Plain card",
      body: "Made without proposals.",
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
        body: "Made without proposals.",
      },
    });
    expect(card.binding).not.toHaveProperty("proposalId");
    expect(card.binding).not.toHaveProperty("textVersion");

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

  it("a card bound to a proposal, approved with no proposals registered, tells the chat nothing went out", async () => {
    const { ws, remote, ref, sha } = await committedChat("Orphan");
    const session = await t.engine.sessions.status(t.space, ref.sessionId);
    const binding: PrBinding = {
      kind: "pr",
      sessionId: ref.sessionId,
      workspaceId: ws.id,
      branch: session.branch!,
      remoteBranch: "polvo/orphan",
      tipSha: sha,
      remoteUrl: remote,
      base: "main",
      title: "Orphan",
      body: "",
      proposalId: "00000000-0000-4000-8000-000000000000",
      textVersion: "0000000000000000",
    };
    // As the card a server with proposals made before they were dropped.
    const asked = await t.engine.approvals.request(t.space, {
      origin: { kind: "session_action", sessionId: ref.sessionId, action: "pr" },
      sessionId: ref.sessionId,
      action: "Open pull request",
      summary: `Push polvo/orphan to ${remote} and open a pull request into main.`,
      details: [],
      binding,
      expiresInMs: 60_000,
    });
    await t.engine.approvals.decide(t.space, asked.approvalId, "approve", {
      userId: t.ownerId,
      via: "app",
    });
    await until(
      async () =>
        (await messages(ref.sessionId)).some(
          (m) =>
            m.text ===
            "The push did not go through: pull request proposals are not available on this server.",
        ),
      "the refusal",
    );
    const told = await until(
      () => published.find((p) => p.sessionId === ref.sessionId),
      "the published listener",
    );
    expect(told).toMatchObject({
      kind: "pr",
      ok: false,
      prUrl: null,
      error: "pull request proposals are not available on this server",
    });
    expect(gitOut(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads")).toBe("");
    expect((await t.engine.approvals.get(t.space, asked.approvalId)).consumedAt).toBeTruthy();
  });
});
