// Pull request proposals over HTTP (pr-proposals design 2.7): a stacked child's proposal shows on
// its lead's chat bottom-up with its parent link; the owner proposes, edits, decides, approves a
// whole stack and withdraws; refusals carry the engine's reason and sentence; reading is open to a
// member and every change is the owner's.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  addMember,
  ensureCurrentSegment,
  updateAgent,
  updateWorkspace,
  withLandlordDb,
  withSpaceDb,
} from "@polvo/db";
import type { Orchestration } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";
import { fakeScripts } from "@polvo/kernel/testing";
import type { FakeStep } from "@polvo/kernel/testing";
import {
  childListSchema,
  proposalDecisionResult,
  proposalDiffSchema,
  proposalListSchema,
  proposalSchema,
  proposalStackResult,
} from "@polvo/shared";
import type { ChildDto, ProposalDto } from "@polvo/shared";
import type { OpenPrInput } from "@polvo/workspaces";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { withOrchestration } from "./support/orchestration.js";
import { SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const NONE = "00000000-0000-4000-8000-000000000000";
/** A card's commit and text version that match nothing. */
const SEEN_NONE = { tipSha: "a".repeat(40), textVersion: "0000000000000000" };
/** What a card shows: its commit and text version, as an approval sends them. */
const seenOf = (p: ProposalDto) => ({ tipSha: p.tipSha, textVersion: p.textVersion });

describe.skipIf(!reachable)("proposal routes", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let userId: string;
  let ref: SpaceRef;
  let orch: Orchestration;
  let lead: { id: string; name: string };
  let leadThreadId: string;
  let remote: string;
  let wsId: string;
  const opened: OpenPrInput[] = [];
  let restore: () => void = () => {};

  const call = (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });
  const tenant = () => ({ spaceId: ref.id, schemaName: ref.schemaName });
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await w.engine.idle();
      await orch.idle();
      await w.engine.proposals.idle();
    }
  };
  const stackOf = async (threadId: string): Promise<ProposalDto[]> => {
    const r = await call("GET", `/api/threads/${threadId}/proposals`);
    expect(r.statusCode).toBe(200);
    return proposalListSchema.parse(r.json()).items;
  };
  const heads = () =>
    execFileSync("git", ["for-each-ref", "--format=%(refname:short)", "refs/heads"], { cwd: remote })
      .toString()
      .trim();

  /** The lead writes `leadFile`, then spawns a copy of itself that writes its own file and reports. */
  async function child(title: string, leadSteps: FakeStep[]): Promise<ChildDto> {
    await settle();
    w.harness.script([
      ...leadSteps,
      { callTool: { name: "spawn", input: { agent: lead.name, task: `Do ${title}`, title } } },
      ...fakeScripts.reply("started"),
    ]);
    w.harness.script([
      { writeFile: { path: `${title}.md`, content: `${title}\n` } },
      ...fakeScripts.reply(`${title} done`),
    ]);
    const sent = await call("POST", `/api/threads/${leadThreadId}/messages`, { text: `Start ${title}` });
    expect(sent.statusCode).toBe(201);
    const found = await until(async () => {
      const r = childListSchema.parse((await call("GET", `/api/threads/${leadThreadId}/children`)).json());
      return r.items.find((c) => c.title === title && c.state === "reported") ?? null;
    }, `${title} to report`);
    await settle();
    expect(found.kind).toBe("stacked");
    return found;
  }

  beforeAll(async () => {
    w = await startWorld();
    orch = withOrchestration(w);
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    userId = s.userId;
    ref = await w.spaceRef(space);
    const ws = await call("POST", "/api/workspaces", {
      name: "Repo",
      source: { kind: "path", path: w.gitRepo() },
    });
    expect(ws.statusCode).toBe(201);
    wsId = ws.json<{ id: string }>().id;
    // The remote is a bare repository on disk; the pull request is "opened" by a stand-in.
    remote = path.join(w.dataDir, "remotes", "origin.git");
    mkdirSync(remote, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await withSpaceDb(tenant(), (db) => updateWorkspace(db, wsId, { remoteUrl: remote }));
    const git = w.engine.internals.deps.workspaces;
    const real = git.openPr.bind(git);
    git.openPr = (i) => {
      opened.push(i);
      return Promise.resolve({
        url: `https://github.com/acme/repo/pull/${opened.length}`,
        compareUrl: null,
        number: opened.length,
      });
    };
    restore = () => {
      git.openPr = real;
    };
    const a = await call("POST", "/api/agents", {
      name: "Lead",
      harness: "fake",
      model: "fake-1",
      defaultWorkspaceId: wsId,
    });
    expect(a.statusCode).toBe(201);
    lead = a.json<{ id: string; name: string }>();
    await withSpaceDb(tenant(), (db) => updateAgent(db, lead.id, { canLead: true }));
    leadThreadId = (await w.engine.threads.open(ref, lead.id)).threadId;
  });
  afterAll(async () => {
    restore();
    await w?.close();
  });

  it("starts empty, and answers 404 for an unknown proposal or chat and 400 for a bad id", async () => {
    expect(await stackOf(leadThreadId)).toEqual([]);
    expect(proposalListSchema.parse((await call("GET", "/api/proposals")).json())).toEqual({ items: [] });
    expect((await call("GET", `/api/proposals/${NONE}`)).statusCode).toBe(404);
    expect((await call("GET", `/api/proposals/${NONE}/diff`)).statusCode).toBe(404);
    expect((await call("GET", `/api/threads/${NONE}/proposals`)).statusCode).toBe(404);
    expect((await call("POST", `/api/threads/${NONE}/proposals`, {})).statusCode).toBe(404);
    expect((await call("PATCH", `/api/proposals/${NONE}`, { title: "x" })).statusCode).toBe(404);
    expect((await call("POST", `/api/proposals/${NONE}/decision`, { decision: "approve", ...SEEN_NONE })).statusCode).toBe(404);
    expect(
      (await call("POST", `/api/proposals/${NONE}/approve-stack`, { items: [{ id: NONE, ...SEEN_NONE }] })).statusCode,
    ).toBe(404);
    // An approval that does not say what it saw is a 400.
    expect((await call("POST", `/api/proposals/${NONE}/decision`, { decision: "approve" })).statusCode).toBe(400);
    expect((await call("POST", `/api/proposals/${NONE}/approve-stack`)).statusCode).toBe(400);
    expect((await call("POST", `/api/proposals/${NONE}/withdraw`)).statusCode).toBe(404);
    expect((await call("GET", "/api/proposals/not-a-uuid")).statusCode).toBe(400);
  });

  it("a stacked child's proposal sits on its lead's; the owner rejects the lower, moves the upper to the base and publishes it", async () => {
    const kid = await child("parser", [{ writeFile: { path: "lead.md", content: "lead work\n" } }]);
    const made = await call("POST", `/api/threads/${kid.threadId}/proposals`, {
      title: "Parser",
      body: "Asked by @someone. Closes #12",
    });
    expect(made.statusCode, made.body).toBe(201);
    const upper = proposalSchema.parse(made.json());
    expect(upper).toMatchObject({
      leadThreadId,
      source: { threadId: kid.threadId, agentId: lead.id, agentName: "Lead" },
      childId: kid.id,
      workspaceName: "Repo",
      baseKind: "stack",
      state: "proposed",
      proposedBy: "owner",
      // The owner typed both: the text is theirs.
      textBy: "owner",
      title: "Parser",
      files: 1,
      unpushed: false,
      remoteAhead: false,
      prUrl: null,
    });
    // Made inert before it was stored.
    expect(upper.body).toContain("`@someone`");
    expect(upper.body).not.toMatch(/(^|[^`])@someone/);

    // The lead's chat shows the stack bottom-up; the child's chat shows the same stack.
    const stack = await stackOf(leadThreadId);
    expect(stack.map((p) => p.id)).toEqual([upper.parentId, upper.id]);
    const lower = stack[0]!;
    expect(lower).toMatchObject({ source: { threadId: leadThreadId }, baseKind: "folder", parentId: null, childId: null });
    // The lead's half was written from the lead's writeup: an agent's text, whoever asked.
    expect(lower).toMatchObject({ proposedBy: "owner", textBy: "agent" });
    expect(upper.baseBranch).toBe(lower.remoteBranch);
    expect((await stackOf(kid.threadId)).map((p) => p.id)).toEqual([lower.id, upper.id]);
    const live = proposalListSchema.parse((await call("GET", "/api/proposals")).json());
    expect(live.items.map((p) => p.id)).toEqual([lower.id, upper.id]);
    expect(proposalSchema.parse((await call("GET", `/api/proposals/${upper.id}`)).json())).toEqual(upper);

    // Edits: a bad title or an empty patch is a 400; a good one changes only the text.
    expect((await call("PATCH", `/api/proposals/${upper.id}`, {})).statusCode).toBe(400);
    expect((await call("PATCH", `/api/proposals/${upper.id}`, { title: "two\nlines" })).statusCode).toBe(400);
    const edited = await call("PATCH", `/api/proposals/${upper.id}`, { title: "Parser, v2", draft: true });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(proposalSchema.parse(edited.json())).toMatchObject({
      id: upper.id,
      title: "Parser, v2",
      draft: true,
      state: "proposed",
      tipSha: upper.tipSha,
    });

    // A wrong decision is a 400. Rejecting the lower blocks the upper; approving it is refused
    // with the engine's reason and sentence.
    expect((await call("POST", `/api/proposals/${upper.id}/decision`, { decision: "merge" })).statusCode).toBe(400);
    const no = await call("POST", `/api/proposals/${lower.id}/decision`, { decision: "reject", note: "Not this one." });
    expect(no.statusCode, no.body).toBe(200);
    expect(proposalDecisionResult.parse(no.json())).toMatchObject({
      outcome: "rejected",
      proposal: { id: lower.id, state: "rejected", note: "Not this one." },
    });
    const blocked = proposalSchema.parse((await call("GET", `/api/proposals/${upper.id}`)).json());
    expect(blocked.state).toBe("blocked");
    const refused = await call("POST", `/api/proposals/${upper.id}/decision`, { decision: "approve", ...seenOf(blocked) });
    expect(refused.statusCode).toBe(409);
    const err = refused.json<{ error: { code: string; message: string; details: { reason: string } } }>();
    expect(err.error).toMatchObject({ code: "conflict", details: { reason: "blocked" } });
    expect(err.error.message.length).toBeGreaterThan(0);

    // "Publish on the base branch": proposed again without the stack, the same proposal.
    const flat = await call("POST", `/api/threads/${kid.threadId}/proposals`, {
      title: "Parser on main",
      body: "",
      stack: "none",
    });
    expect(flat.statusCode, flat.body).toBe(201);
    const flatView = proposalSchema.parse(flat.json());
    expect(flatView).toMatchObject({
      id: upper.id,
      state: "proposed",
      baseKind: "folder",
      baseBranch: "main",
      parentId: null,
      files: 2,
    });

    const yes = await call("POST", `/api/proposals/${upper.id}/decision`, { decision: "approve", ...seenOf(flatView) });
    expect(yes.statusCode, yes.body).toBe(200);
    expect(proposalDecisionResult.parse(yes.json())).toMatchObject({ outcome: "publishing" });
    await settle();
    const open = proposalSchema.parse((await call("GET", `/api/proposals/${upper.id}`)).json());
    expect(open).toMatchObject({ state: "open", prNumber: opened.length, unpushed: false, error: null });
    expect(open.prUrl).toMatch(/^https:\/\/github\.com\/acme\/repo\/pull\/\d+$/);
    expect(opened.at(-1)).toMatchObject({ base: "main", branch: open.remoteBranch, draft: true });
    expect(heads()).toBe(open.remoteBranch);

    // Too late to withdraw: it went out.
    const late = await call("POST", `/api/proposals/${upper.id}/withdraw`);
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ error: { code: "conflict", details: { reason: "not_proposed" } } });

    // The ended lower one still shows on the lead's chat, after the live ones.
    const after = await stackOf(leadThreadId);
    expect(after.map((p) => [p.id, p.state])).toEqual([
      [upper.id, "open"],
      [lower.id, "rejected"],
    ]);
  });

  it("approve stack sends one approval per proposal, bottom-up, and both go out", async () => {
    const kid = await child("lexer", []);
    const made = await call("POST", `/api/threads/${kid.threadId}/proposals`, { title: "Lexer", body: "" });
    expect(made.statusCode, made.body).toBe(201);
    const upper = proposalSchema.parse(made.json());
    expect(upper.baseKind).toBe("stack");
    const items = (await stackOf(leadThreadId)).map((p) => ({ id: p.id, ...seenOf(p) }));
    const pressed = await call("POST", `/api/proposals/${upper.id}/approve-stack`, { items });
    expect(pressed.statusCode, pressed.body).toBe(200);
    const r = proposalStackResult.parse(pressed.json());
    expect(r.items.map((i) => i.proposal.id)).toEqual([upper.parentId, upper.id]);
    expect(r.items[0]!.outcome).toBe("publishing");
    expect(["waiting_parent", "publishing"]).toContain(r.items[1]!.outcome);
    await settle();
    const states = await until(async () => {
      const s = await stackOf(leadThreadId);
      const pair = [upper.parentId, upper.id].map((id) => s.find((p) => p.id === id)?.state);
      return pair.every((x) => x === "open") ? pair : null;
    }, "the stack to open");
    expect(states).toEqual(["open", "open"]);
    const lower = proposalSchema.parse((await call("GET", `/api/proposals/${upper.parentId}`)).json());
    expect(opened.slice(-2).map((o) => [o.branch, o.base])).toEqual([
      [lower.remoteBranch, "main"],
      [upper.remoteBranch, lower.remoteBranch],
    ]);
  });

  it("an approval is for the commit and text its card showed: a later edit or commit answers changed, nothing goes out", async () => {
    const kid = await child("tokens", []);
    const made = proposalSchema.parse(
      (await call("POST", `/api/threads/${kid.threadId}/proposals`, { title: "Tokens", body: "As shown.", stack: "none" })).json(),
    );
    const before = heads();
    const pushes = opened.length;

    // "View changes": the pinned range, in the chat's diff shapes.
    const seen = await call("GET", `/api/proposals/${made.id}/diff`);
    expect(seen.statusCode, seen.body).toBe(200);
    const diff = proposalDiffSchema.parse(seen.json());
    expect(diff).toMatchObject({
      proposalId: made.id,
      base: "main",
      tipSha: made.tipSha,
      baseSha: made.baseSha,
      truncated: false,
    });
    expect(diff.files.map((f) => f.path)).toContain("tokens.md");
    expect(diff.files.find((f) => f.path === "tokens.md")).toMatchObject({ status: "added", additions: 1 });
    expect(diff.files.find((f) => f.path === "tokens.md")!.patch).toContain("+tokens");

    // The text changed after the card was drawn (the agent, or another tab).
    const edited = await call("PATCH", `/api/proposals/${made.id}`, { body: "Changed later." });
    expect(edited.statusCode, edited.body).toBe(200);
    const r1 = await call("POST", `/api/proposals/${made.id}/decision`, { decision: "approve", ...seenOf(made) });
    expect(r1.statusCode, r1.body).toBe(200);
    expect(proposalDecisionResult.parse(r1.json())).toMatchObject({
      outcome: "changed",
      proposal: { id: made.id, state: "proposed", body: "Changed later." },
    });

    // A new commit was pinned after the card was drawn.
    const shown = proposalSchema.parse(edited.json());
    const session = await withSpaceDb(tenant(), (db) => ensureCurrentSegment(db, kid.threadId));
    writeFileSync(path.join(session.checkoutPath!, "late.md"), "late\n");
    const kept = await call("POST", `/api/sessions/${session.id}/commit`, { message: "docs: late" });
    expect(kept.statusCode, kept.body).toBe(200);
    const refreshed = proposalSchema.parse((await call("PATCH", `/api/proposals/${made.id}`, { refresh: true })).json());
    expect(refreshed.tipSha).not.toBe(shown.tipSha);
    const r2 = await call("POST", `/api/proposals/${made.id}/decision`, { decision: "approve", ...seenOf(shown) });
    expect(proposalDecisionResult.parse(r2.json())).toMatchObject({ outcome: "changed", proposal: { state: "proposed" } });
    const r3 = await call("POST", `/api/proposals/${made.id}/approve-stack`, { items: [{ id: made.id, ...seenOf(shown) }] });
    expect(r3.statusCode, r3.body).toBe(200);
    expect(proposalStackResult.parse(r3.json()).items.map((i) => i.outcome)).toEqual(["changed"]);
    await settle();
    expect(heads()).toBe(before);
    expect(opened).toHaveLength(pushes);

    // The card as it is now goes out.
    const now = await call("POST", `/api/proposals/${made.id}/decision`, { decision: "approve", ...seenOf(refreshed) });
    expect(proposalDecisionResult.parse(now.json()).outcome).toBe("publishing");
    await settle();
    expect(opened.at(-1)).toMatchObject({ branch: refreshed.remoteBranch, body: "Changed later." });
  });

  it("the owner withdraws a proposal; a chat with no copy or nothing to send is refused with the reason", async () => {
    const kid = await child("docs", []);
    const made = proposalSchema.parse(
      (await call("POST", `/api/threads/${kid.threadId}/proposals`, { title: "Docs", body: "", stack: "none" })).json(),
    );
    const gone = await call("POST", `/api/proposals/${made.id}/withdraw`);
    expect(gone.statusCode, gone.body).toBe(200);
    expect(proposalSchema.parse(gone.json())).toMatchObject({ id: made.id, state: "withdrawn" });
    const twice = await call("POST", `/api/proposals/${made.id}/withdraw`);
    expect(twice.statusCode).toBe(409);
    expect(twice.json()).toMatchObject({ error: { details: { reason: "not_proposed" } } });

    // A chat of its own with no commits past the base.
    const b = await call("POST", "/api/agents", {
      name: "Idle",
      harness: "fake",
      model: "fake-1",
      defaultWorkspaceId: wsId,
    });
    expect(b.statusCode).toBe(201);
    const idle = await w.engine.threads.open(ref, b.json<{ id: string }>().id);
    // Before its first run the chat has no copy of the folder yet.
    const noCopy = await call("POST", `/api/threads/${idle.threadId}/proposals`, { title: "Nothing" });
    expect(noCopy.statusCode).toBe(409);
    expect(noCopy.json()).toMatchObject({ error: { code: "conflict", details: { reason: "no_checkout" } } });
    w.harness.script(fakeScripts.reply("nothing to do"));
    const sent = await call("POST", `/api/threads/${idle.threadId}/messages`, { text: "Hello" });
    expect(sent.statusCode).toBe(201);
    await settle();
    const nothing = await call("POST", `/api/threads/${idle.threadId}/proposals`, { title: "Nothing" });
    expect(nothing.statusCode).toBe(409);
    expect(nothing.json()).toMatchObject({
      error: { code: "conflict", details: { reason: "nothing_to_propose" } },
    });
  });

  it("a plain member reads proposals but cannot propose, edit, decide, approve a stack or withdraw (403)", async () => {
    await withLandlordDb((db) => addMember(db, { spaceId: space, userId, role: "member" }));
    try {
      for (const [method, url, body] of [
        ["POST", `/api/threads/${leadThreadId}/proposals`, {}],
        ["PATCH", `/api/proposals/${NONE}`, { title: "x" }],
        ["POST", `/api/proposals/${NONE}/decision`, { decision: "approve", ...SEEN_NONE }],
        ["POST", `/api/proposals/${NONE}/approve-stack`, { items: [{ id: NONE, ...SEEN_NONE }] }],
        ["POST", `/api/proposals/${NONE}/withdraw`, undefined],
      ] as const) {
        const r = await call(method, url, body);
        expect(r.statusCode, url).toBe(403);
        expect(r.json()).toMatchObject({ error: { code: "forbidden" } });
      }
      expect((await call("GET", `/api/threads/${leadThreadId}/proposals`)).statusCode).toBe(200);
      expect((await call("GET", "/api/proposals")).statusCode).toBe(200);
      const any = proposalListSchema.parse((await call("GET", "/api/proposals")).json()).items[0];
      if (any) expect((await call("GET", `/api/proposals/${any.id}/diff`)).statusCode).toBe(200);
    } finally {
      await withLandlordDb((db) => addMember(db, { spaceId: space, userId, role: "owner" }));
    }
    const anon = await w.call("POST", `/api/proposals/${NONE}/decision`, {
      space,
      body: { decision: "approve", ...SEEN_NONE },
    });
    expect(anon.statusCode).toBe(401);
    expect((await w.call("GET", "/api/proposals", { space })).statusCode).toBe(401);
  });
});
