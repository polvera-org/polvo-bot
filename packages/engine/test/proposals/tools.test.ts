// The agent's pull request tools (pr-proposals design 2.6, 5): offered to a chat that may propose,
// read-only for a child's chat; a proposal pins the branch and nothing leaves until the owner
// approves it; every service refusal reaches the agent as a code and a sentence it can act on; a
// lead proposes a stacked child's work on top of its own; the guide says how.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { updateWorkspace } from "@polvo/db";
import type { Agent } from "@polvo/db";
import type { FakeStep } from "@polvo/kernel/testing";

import {
  EngineError,
  PROPOSAL_REFUSALS,
  PROPOSAL_TOOL_REFUSALS,
  leadGuide,
  proposalRefusalOf as refusalOf,
  proposalTools,
  proposalsGuide,
} from "../../src/index.js";
import type { ProposalLine, Proposals } from "../../src/index.js";
import { SKIP_MESSAGE, openTestDb, postgresReachable } from "../support/safety-db.js";
import { until } from "../support/engine.js";
import type { TestDb } from "../support/safety-db.js";
import {
  family,
  gitIn,
  hangScript,
  outputOf,
  put,
  refusalOf as refusalPayload,
  reply,
  startCrew,
  toolStep,
} from "../orchestration/support.js";
import type { Crew } from "../orchestration/support.js";
import type { RunScope } from "../../src/tools/scope.js";
import type { HostToolContext } from "../../src/extension/index.js";

const TOOLS = [
  "git_status",
  "propose_pull_request",
  "update_pull_request",
  "withdraw_pull_request",
  "list_pull_requests",
];

describe("the pull request guide and refusals", () => {
  it("names every tool, and says what the agent must never do", () => {
    const guide = proposalsGuide();
    for (const tool of TOOLS) expect(guide, tool).toMatch(new RegExp(`\\b${tool}\\b`));
    expect(guide).toContain("never run git push");
    expect(guide).toContain("never ask the owner for a token");
    expect(guide).toContain("never say you cannot open a pull request");
    expect(guide).toContain("The owner approves it in the app");
    expect(guide).toContain("refresh: true");
    expect(guide.trim().split(/\s+/).length).toBeLessThan(250);
  });

  it("the lead's guide says how a child's work goes out as a pull request", () => {
    const guide = leadGuide();
    expect(guide).toContain("propose_pull_request with child");
    expect(guide).toContain('stack: "none"');
    expect(guide).toMatch(/The owner approves each proposal in the app\./);
  });

  it("maps every service refusal to the same code and a sentence", () => {
    const redact = (s: string) => s.replaceAll("hunter2", "[redacted]");
    for (const reason of PROPOSAL_REFUSALS) {
      expect(PROPOSAL_TOOL_REFUSALS).toContain(reason);
      const r = refusalOf(new EngineError("refused", `said hunter2 for ${reason}.`, { reason }), redact);
      expect(r, reason).toMatchObject({ ok: false, status: "refused", reason });
      expect(r!.message.length, reason).toBeGreaterThan(20);
      expect(r!.message).not.toContain("hunter2");
    }
    const ci = refusalOf(
      new EngineError("refused", "x", { reason: "ci_paths", paths: [".github/workflows/a.yml"] }),
      redact,
    );
    expect(ci!.message).toContain(".github/workflows/a.yml");
    expect(refusalOf(new EngineError("busy", "busy"), redact, { childTitle: "part a" })).toMatchObject({
      reason: "busy",
      message: expect.stringContaining("part a is still working"),
    });
    expect(refusalOf(new EngineError("no_checkout", "x"), redact)?.reason).toBe("no_checkout");
    expect(refusalOf(new EngineError("unsaved_work", "x"), redact)?.reason).toBe("unsaved_work");
    expect(refusalOf(new Error("a bug"), redact)).toBeNull();
  });
});

const reachable = await postgresReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

interface GitStatusOutput {
  branch: string;
  base: string | null;
  ahead: number;
  behind: number | null;
  unsaved: { files: number; paths: string[] };
  remote: boolean;
  pullRequest: ProposalLine | null;
  message: string;
}
type ProposalOutput = { proposal: ProposalLine; message: string };

describe.skipIf(!reachable)("pull request tools", () => {
  let db: TestDb;
  let t: Crew;
  let restore: () => void;
  const p = (): Proposals => t.orch.proposals;
  const by = () => ({ userId: t.ownerId });
  /** What a card shows now: its commit and its text version. */
  const seenOf = (v: { tipSha: string; textVersion: string }) => ({ tipSha: v.tipSha, textVersion: v.textVersion });
  /** The owner approves the proposal as it is now (as the card in front of them shows it). */
  const approve = async (id: string, decision: "approve" | "retry" = "approve") =>
    p().decide(t.space, id, { decision, seen: seenOf((await p().get(t.space, id))!), by: by() });

  beforeAll(async () => {
    db = await openTestDb();
    t = await startCrew({ space: await db.space(), orchestration: { reportBatchMs: 50 } });
    const ws = t.engine.internals.deps.workspaces;
    const real = ws.openPr.bind(ws);
    let n = 0;
    ws.openPr = () => {
      n += 1;
      return Promise.resolve({ url: `https://github.com/acme/repo/pull/${n}`, compareUrl: null, number: n });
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
    const remote = path.join(t.dataDir, "remotes", `${Math.random().toString(36).slice(2)}.git`);
    mkdirSync(remote, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await updateWorkspace(t.space, t.ws.id, { remoteUrl: remote });
    return remote;
  }
  const heads = (remote: string) =>
    gitIn(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads");

  /** Plays `steps` in a new run of the agent's default chat; answers its thread. */
  async function play(agent: Agent, steps: FakeStep[]): Promise<{ threadId: string; runId: string }> {
    t.script(agent, [...steps, ...reply()]);
    const sent = await t.ask(agent);
    await t.done(sent.runId);
    await t.settle();
    return sent;
  }
  const last = <T>(name: string) => outputOf<T>(t.results(name).at(-1));
  const refusal = (name: string) => refusalPayload(t.results(name).at(-1));

  it("a root chat gets all five tools and the guide; nothing goes out before the owner approves", async () => {
    const remote = await withRemote();
    const agent = await t.member("Dev");
    const first = await play(agent, [
      { writeFile: { path: "notes/one.md", content: "one\n" } },
      toolStep("git_status", {}),
      toolStep("propose_pull_request", { title: "Add the first note", body: "Why: @octocat asked." }),
      toolStep("propose_pull_request", { title: "Again", body: "" }),
    ]);
    const run = t.fake.runs.find((r) => r.runId === first.runId)!;
    for (const tool of TOOLS) expect(run.mcp?.tools, tool).toContain(tool);
    expect(run.instructions).toContain("## Pull requests");

    const status = outputOf<GitStatusOutput>(t.results("git_status").at(-1));
    expect(status).toMatchObject({
      base: "main",
      ahead: 0,
      unsaved: { files: 1, paths: ["notes/one.md"] },
      remote: true,
      pullRequest: null,
    });
    expect(status.branch).toMatch(/^agent\//);
    expect(status.message).toContain("call propose_pull_request");

    const proposed = outputOf<ProposalOutput>(t.results("propose_pull_request").at(-2));
    expect(proposed.proposal).toMatchObject({
      title: "Add the first note",
      state: "proposed",
      waitingOnOwner: true,
      base: "main",
      stackedOn: null,
      branch: "polvo/add-the-first-note",
      files: 1,
      url: null,
    });
    expect(proposed.message).toContain("Nothing is pushed until the owner approves it in the app.");
    expect(heads(remote)).toBe("");
    // The body is stored inert, as the owner will see it.
    expect((await p().get(t.space, proposed.proposal.id))!.body).toBe("Why: `@octocat` asked.");
    // A second proposal of the same chat is an update.
    expect(refusal("propose_pull_request")).toMatchObject({
      reason: "exists",
      message: expect.stringContaining("update_pull_request"),
    });

    // More work, then refresh: re-pinned to the new commit, still waiting.
    await play(agent, [
      { writeFile: { path: "notes/two.md", content: "two\n" } },
      toolStep("update_pull_request", { refresh: true, title: "Add two notes" }),
      toolStep("list_pull_requests", {}),
    ]);
    const updated = last<ProposalOutput>("update_pull_request");
    expect(updated.proposal).toMatchObject({ id: proposed.proposal.id, title: "Add two notes", files: 2, state: "proposed" });
    expect(updated.message).toContain("Updated to the latest commit");
    const listed = last<{ proposals: ProposalLine[]; message: string }>("list_pull_requests");
    expect(listed.proposals.map((x) => x.id)).toEqual([proposed.proposal.id]);
    expect(heads(remote)).toBe("");

    // The owner approves in the app: published, and git_status says where.
    await approve(proposed.proposal.id);
    await t.settle();
    await play(agent, [toolStep("git_status", {}), toolStep("withdraw_pull_request", {})]);
    const after = last<GitStatusOutput>("git_status");
    expect(after.pullRequest).toMatchObject({ state: "open", url: expect.stringContaining("/pull/") });
    expect(after.message).toContain("Its pull request is open");
    expect(heads(remote)).toBe("polvo/add-the-first-note");
    // An open pull request is not withdrawn by the agent.
    expect(refusal("withdraw_pull_request").reason).toBe("not_proposed");
  });

  it("an untrusted run never reaches the pull request tools", async () => {
    await withRemote();
    const agent = await t.member("Vetting");
    const { threadId } = await play(agent, [{ writeFile: { path: "u.md", content: "u\n" } }]);
    // The run's scope as the proxy holds it, trusted and then marked untrusted.
    const scope = {
      space: t.space,
      depth: 0,
      threadId,
      agentId: agent.id,
      checkoutPath: t.dataDir,
    } as unknown as RunScope;
    const tools = proposalTools(t.engine, { proposals: t.orch.proposals });
    expect(tools.map((x) => x.name)).toEqual(expect.arrayContaining(TOOLS));
    for (const tool of tools) {
      expect(await tool.available?.(scope), tool.name).toBe(true);
      expect(await tool.available?.({ ...scope, untrusted: true }), tool.name).toBe(false);
    }
  });

  it("withdraws a waiting proposal; nothing was pushed", async () => {
    const remote = await withRemote();
    const agent = await t.member("Dev");
    await play(agent, [
      { writeFile: { path: "w.md", content: "w\n" } },
      toolStep("propose_pull_request", { title: "Withdraw me", body: "" }),
      toolStep("withdraw_pull_request", {}),
      toolStep("update_pull_request", { title: "Too late" }),
    ]);
    const gone = last<ProposalOutput>("withdraw_pull_request");
    expect(gone.proposal.state).toBe("withdrawn");
    expect(gone.message).toContain("Nothing was pushed");
    expect(refusal("update_pull_request").reason).toBe("unknown_proposal");
    expect(heads(remote)).toBe("");
  });

  it("refuses with the service's codes, each with a sentence", async () => {
    await withRemote();
    const agent = await t.member("Dev");
    // Nothing changed yet.
    await play(agent, [toolStep("propose_pull_request", { title: "Empty", body: "" })]);
    expect(refusal("propose_pull_request")).toMatchObject({
      reason: "nothing_to_propose",
      message: expect.stringContaining("nothing to propose"),
    });
    // CI configuration is never pushed: refused before anything is stored.
    await play(agent, [
      { writeFile: { path: ".github/workflows/ci.yml", content: "on: push\n" } },
      toolStep("propose_pull_request", { title: "CI", body: "" }),
    ]);
    expect(refusal("propose_pull_request")).toMatchObject({
      reason: "ci_paths",
      message: expect.stringContaining(".github/workflows/ci.yml"),
    });
    // No remote: it cannot become a pull request, and the agent is told not to push.
    const other = await t.member("Dev");
    await updateWorkspace(t.space, t.ws.id, { remoteUrl: null });
    await play(other, [
      { writeFile: { path: "x.md", content: "x\n" } },
      toolStep("propose_pull_request", { title: "No remote", body: "" }),
      toolStep("update_pull_request", {}),
    ]);
    expect(refusal("propose_pull_request")).toMatchObject({
      reason: "no_remote",
      message: expect.stringContaining("do not try to push it yourself"),
    });
    expect(refusal("update_pull_request").reason).toBe("invalid");
  });

  it("without asking: a run that asks still waits for the owner, and its guide says both cases", async () => {
    const remote = await withRemote();
    const agent = await t.member("Dev");
    await updateWorkspace(t.space, t.ws.id, { openPrsUnasked: true });
    try {
      // Every run of these engines asks (they cannot prove their walls): the folder's switch alone
      // sends nothing.
      const sent = await play(agent, [
        { writeFile: { path: "asked.md", content: "asked\n" } },
        toolStep("propose_pull_request", { title: "Asked", body: "" }),
      ]);
      const made = last<ProposalOutput>("propose_pull_request");
      expect(made.proposal.state).toBe("proposed");
      expect(made.message).toContain("Nothing is pushed until the owner approves it in the app.");
      expect(heads(remote)).toBe("");
      const run = t.fake.runs.find((r) => r.runId === sent.runId)!;
      expect(run.instructions).toContain(
        "This folder lets pull requests open without asking when your run works without asking",
      );
      expect(run.instructions).toContain("except a pull request as the last line says");
      await p().withdraw(t.space, made.proposal.id, { by: { kind: "owner", userId: t.ownerId } });
    } finally {
      await updateWorkspace(t.space, t.ws.id, { openPrsUnasked: false });
    }
  });

  it("without asking: a run that works without asking opens it, and the answer has the link", async () => {
    const remote = await withRemote();
    const agent = await t.member("Dev");
    const tool = proposalTools(t.engine, { proposals: p() }).find((x) => x.name === "propose_pull_request")!;
    // A run held open, so its lease of the copy is live as it is during a real tool call.
    const hang = hangScript();
    t.script(agent, hang.script);
    const sent = await t.ask(agent);
    await hang.playing;
    try {
      const workdir = (await until(() => t.fake.runs.find((r) => r.runId === sent.runId), "the run")).workdir;
      put(workdir, "unasked.md", "unasked\n");
      // The scope as the proxy holds it, with the engine's "Work without asking" answer on it.
      const scope = {
        space: t.space,
        runId: sent.runId,
        sessionId: sent.sessionId,
        threadId: sent.threadId,
        agentId: agent.id,
        depth: 0,
        checkoutPath: workdir,
        workspaceId: t.ws.id,
        autonomous: true,
      } as unknown as RunScope;
      const ctx: HostToolContext = {
        scope,
        toolCallId: "call",
        signal: new AbortController().signal,
      };
      const input = { title: "Unasked note", body: "Why: asked for." };

      // The folder's switch off: the card, as always, even for a run that works without asking.
      expect(await tool.describe!(scope)).toContain("Nothing is pushed: the owner approves it");
      const waits = (await tool.call(input, ctx)) as { ok: true; output: ProposalOutput };
      expect(waits.output.proposal.state).toBe("proposed");
      expect(heads(remote)).toBe("");
      await p().withdraw(t.space, waits.output.proposal.id, { by: { kind: "owner", userId: t.ownerId } });

      await updateWorkspace(t.space, t.ws.id, { openPrsUnasked: true });
      expect(await tool.describe!(scope)).toContain("without asking: this folder's settings allow it for this run");
      expect(await tool.describe!({ ...scope, autonomous: false })).toContain(
        "Nothing is pushed: the owner approves it",
      );
      const r = (await tool.call(input, ctx)) as { ok: true; output: ProposalOutput };
      expect(r.ok).toBe(true);
      const line = r.output.proposal;
      expect(line).toMatchObject({ state: "open", waitingOnOwner: false, branch: "polvo/unasked-note" });
      expect(line.url).toContain("/pull/");
      // Truthful: opened, with the number and the link, not "waiting for approval".
      expect(r.output.message).toContain(
        `Opened pull request #${line.number} without asking, as this folder's settings allow: ${line.url}.`,
      );
      expect(r.output.message).toContain("polvo never merges it");
      expect(r.output.message).not.toContain("Nothing is pushed until the owner approves it");
      expect(heads(remote)).toBe("polvo/unasked-note");
    } finally {
      await updateWorkspace(t.space, t.ws.id, { openPrsUnasked: false });
      await t.engine.runs.stop(t.space, sent.runId, { userId: t.ownerId });
      await t.done(sent.runId);
      await t.settle();
    }
  });

  it("a lead proposes a stacked child's work on top of its own; the child only reads", async () => {
    await withRemote();
    const f = await family(t, { leadSteps: [{ writeFile: { path: "lead.md", content: "lead\n" } }] });
    put(f.childDir, "child.md", "child\n");

    // The child's own run: read tools only, and no pull request guide.
    const kidRun = t.fake.runs.find((r) => r.instructions.includes(`You are ${f.kid.name}, working for`))!;
    expect(kidRun.mcp?.tools).toEqual(expect.arrayContaining(["git_status", "list_pull_requests"]));
    expect(kidRun.mcp?.tools).not.toContain("propose_pull_request");
    expect(kidRun.instructions).not.toContain("## Pull requests");

    await play(f.lead, [
      toolStep("propose_pull_request", { title: "Child part", body: "The child's half.", child: "nobody" }),
      toolStep("propose_pull_request", { title: "Child part", body: "The child's half.", child: f.child.id }),
      toolStep("list_pull_requests", {}),
    ]);
    expect(refusalPayload(t.results("propose_pull_request").at(-2)).reason).toBe("unknown_child");
    const made = last<ProposalOutput>("propose_pull_request");
    expect(made.proposal).toMatchObject({ title: "Child part", child: f.child.id, state: "proposed", files: 1 });
    expect(made.proposal.stackedOn).toBeTruthy();
    expect(made.message).toContain("stacked on");
    expect(made.message).toContain("Your own branch had no proposal");
    expect(made.message).toContain("Do not merge");
    const lower = (await p().get(t.space, made.proposal.stackedOn!))!;
    expect(lower).toMatchObject({ leadThreadId: f.leadThreadId, baseKind: "folder", baseBranch: "main" });
    expect(made.proposal.base).toBe(lower.remoteBranch);
    const listed = last<{ proposals: ProposalLine[] }>("list_pull_requests");
    expect(listed.proposals.map((x) => x.id)).toEqual([lower.id, made.proposal.id]);

    // The lead withdraws its own: the child's, stacked on it, is blocked and says what to do.
    await play(f.lead, [toolStep("withdraw_pull_request", { proposal: lower.id.slice(0, 8) })]);
    const gone = last<{ blocked: string[]; message: string }>("withdraw_pull_request");
    expect(gone.blocked).toEqual([made.proposal.id]);
    expect(gone.message).toContain('stack: "none"');
  });
});
