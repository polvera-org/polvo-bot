// The owner's review queue and merge button over HTTP (orchestration design 12.5, 12.6): a child
// over a limit goes to the queue from the merge button too (B4), only the signed-in owner decides,
// and the queue notifies.
import { addMember, ensureCurrentSegment, getChild, listChildren, updateAgent } from "@polvo/db";
import {
  MERGE_REASONS,
  QUEUE_ACTIONS as ENGINE_QUEUE_ACTIONS,
  QUEUE_FROM_KINDS as ENGINE_QUEUE_FROM_KINDS,
  QUEUE_KINDS as ENGINE_QUEUE_KINDS,
  QUEUE_STATES as ENGINE_QUEUE_STATES,
} from "@polvo/engine";
import type { Orchestration } from "@polvo/engine";
import { fakeScripts } from "@polvo/kernel/testing";
import type { FakeStep } from "@polvo/kernel/testing";
import type { SpaceRef } from "@polvo/kernel";
import {
  QUEUE_ACTIONS,
  QUEUE_FROM_KINDS,
  QUEUE_KINDS,
  QUEUE_STATES,
  REVIEW_REASONS,
  childListSchema,
  childMergeResult,
  reviewDecisionResult,
  reviewListSchema,
} from "@polvo/shared";
import type { ChildDto } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GitHubControl, type GitHubControlService } from "../src/plugins/registry.js";
import { createNoticeSource, reviewNotice, runNotice } from "../src/push/notices.js";
import { withOrchestration } from "./support/orchestration.js";
import { SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";

describe("review notices", () => {
  it("has the engine's reasons", () => {
    expect([...MERGE_REASONS]).toEqual([...REVIEW_REASONS]);
  });

  it("has the engine's queue kinds, sources, actions and states", () => {
    // `proposal` is shared-only until #675: the web's proposal screens still read it, but the
    // engine makes no proposal entry since #650. So the engine's kinds are the shared ones
    // without it, and that is the only kind they differ by.
    const engineKinds: readonly string[] = ENGINE_QUEUE_KINDS;
    expect([...engineKinds]).toEqual(QUEUE_KINDS.filter((k) => k !== "proposal"));
    expect(QUEUE_KINDS.filter((k) => !engineKinds.includes(k))).toEqual(["proposal"]);
    expect([...ENGINE_QUEUE_FROM_KINDS]).toEqual([...QUEUE_FROM_KINDS]);
    expect([...ENGINE_QUEUE_ACTIONS]).toEqual([...QUEUE_ACTIONS]);
    expect([...ENGINE_QUEUE_STATES]).toEqual([...QUEUE_STATES]);
  });

  it("says the child's title and the first reason, and links to /review", () => {
    const n = reviewNotice({ spaceId: "s1", reviewItemId: "r1", title: "parser", reason: "lines" });
    expect(n).toMatchObject({
      kind: "approvals",
      title: "Review needed",
      body: "parser: Too many changed lines",
      url: "/review?space=s1",
      tag: "review:r1",
    });
  });

  it("a child chat's run is quiet, like a helper's", () => {
    const facts = { spaceId: "s", threadId: "t", state: "succeeded", endReason: null, name: "Kid", fromRoutine: false, notify: false };
    expect(runNotice({ ...facts, delegated: true })).toBeNull();
    expect(runNotice({ ...facts, delegated: false })).not.toBeNull();
  });
});

describe.skipIf(!reachable)("review routes", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let userId: string;
  let ref: SpaceRef;
  let orch: Orchestration;
  let lead: { id: string; name: string };
  let leadThreadId: string;

  const call = (method: "GET" | "POST", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await w.engine.idle();
      await orch.idle();
    }
  };

  /** The lead spawns a copy of itself that runs `steps` and reports. */
  async function child(title: string, steps: FakeStep[]): Promise<ChildDto> {
    await settle();
    w.harness.script([
      { callTool: { name: "spawn", input: { agent: lead.name, task: `Do ${title}`, title } } },
      ...fakeScripts.reply("started"),
    ]);
    w.harness.script([...steps, ...fakeScripts.reply(`${title} done`)]);
    const sent = await call("POST", `/api/threads/${leadThreadId}/messages`, {
      text: `Start ${title}`,
    });
    expect(sent.statusCode).toBe(201);
    const found = await until(async () => {
      const r = childListSchema.parse(
        (await call("GET", `/api/threads/${leadThreadId}/children`)).json(),
      );
      return r.items.find((c) => c.title === title && c.state === "reported") ?? null;
    }, `${title} to report`);
    await settle();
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
    const a = await call("POST", "/api/agents", {
      name: "Lead",
      harness: "fake",
      model: "fake-1",
      defaultWorkspaceId: ws.json<{ id: string }>().id,
    });
    expect(a.statusCode).toBe(201);
    lead = a.json<{ id: string; name: string }>();
    await updateAgent(ref, lead.id, { canLead: true });
    leadThreadId = (await w.engine.threads.open(ref, lead.id)).threadId;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("starts empty", async () => {
    const r = await call("GET", "/api/review");
    expect(r.statusCode).toBe(200);
    expect(reviewListSchema.parse(r.json())).toEqual({
      entries: [],
      count: 0,
      items: [],
      ready: [],
      open: 0,
    });
  });

  it("lists what GitHub leaves for the owner, linking out (a question answerable), and counts it", async () => {
    const pr = "https://github.com/acme/app/pull/4";
    const at = new Date(Date.UTC(2026, 10, 20, 9));
    const base = { repo: "acme/app", prNumber: 4, prTitle: "Add chat tabs", prUrl: pr, automationId: null, automationRunId: null, since: at };
    const items: Awaited<ReturnType<GitHubControlService["queue"]>> = [
      { ...base, kind: "question", id: "11111111-1111-4111-8111-111111111111", url: `${pr}#discussion_r9`, question: { text: "Should sessions live in Postgres?", options: ["Postgres", "Valkey"], recommended: "Postgres" } },
      {
        ...base,
        kind: "ready",
        id: "22222222-2222-4222-8222-222222222222",
        url: pr,
        fixed: 2,
        decisions: 1,
        checks: null,
        ci: { state: "green", unread: [{ source: "check runs", denied: true }] },
      },
    ];
    let off = false;
    const fake = { queue: () => (off ? Promise.reject(new Error("Switch on the GitHub plugin first.")) : Promise.resolve(items)) };
    const provided = w.kernel.services.provide(GitHubControl, fake as unknown as GitHubControlService);
    try {
      const listed = reviewListSchema.parse((await call("GET", "/api/review")).json());
      expect(listed.entries.map((e) => [e.kind, e.title, e.actions, e.url])).toEqual([
        ["github", "Question for you: Add chat tabs", ["answer", "open"], `${pr}#discussion_r9`],
        // Dismissed in the app (#153), merged on GitHub.
        ["github", "Ready to merge: Add chat tabs", ["dismiss", "open"], pr],
      ]);
      // The ready entry's checks on the wire: CI passed, and the check runs were not read.
      expect(listed.entries[1]!.details).toContainEqual({
        label: "Checks",
        value: expect.stringMatching(/^GitHub CI passed\. Could not read the check runs: the GitHub token has no access to them\./),
      });
      // The badge and the pill read `count`: GitHub's entries are in it.
      expect(listed).toMatchObject({ count: 2, open: 2 });
      // The plugin off in this space: none, and the queue still answers.
      off = true;
      expect(reviewListSchema.parse((await call("GET", "/api/review")).json())).toMatchObject({ entries: [], count: 0 });
    } finally {
      await provided.dispose();
    }
  });

  it("the merge button sends a child over a limit to the queue; approving it merges", async () => {
    const big = await child("big", [{ writeFile: { path: "big.txt", content: lines(1001) } }]);
    const pressed = await call("POST", `/api/children/${big.id}/merge`);
    expect(pressed.statusCode).toBe(200);
    const merged = childMergeResult.parse(pressed.json());
    expect(merged.outcome).toBe("in_review");
    expect(merged.child.state).toBe("in_review");
    expect(merged.child.reviewItemId).not.toBeNull();

    const listed = reviewListSchema.parse((await call("GET", "/api/review")).json());
    expect(listed.open).toBe(1);
    expect(listed.count).toBe(1);
    expect(listed.items).toHaveLength(1);
    const item = listed.items[0]!;
    // The same item in the one queue, decided at its own route.
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0]).toMatchObject({
      id: `merge:${item.id}`,
      kind: "merge",
      sourceId: item.id,
      title: `Merge big into ${item.lead.title}`,
      from: { kind: "child", threadId: big.threadId, label: "big" },
      actions: ["approve", "reject", "send_back", "open"],
      link: `/chat/${leadThreadId}`,
      blocking: false,
      expiresAt: null,
      state: "waiting",
    });
    expect(item).toMatchObject({
      id: merged.child.reviewItemId,
      kind: "child_merge",
      state: "open",
      reasons: ["lines", "owner"],
      lines: 1001,
      files: 1,
      child: { id: big.id, title: "big", state: "in_review", agentName: "Lead" },
      lead: { threadId: leadThreadId, agentId: lead.id },
      workspaceName: "Repo",
    });

    // The wrong decisions for the item.
    const noNote = await call("POST", `/api/review/${item.id}/decision`, { decision: "send_back" });
    expect(noNote.statusCode).toBe(400);
    const wrong = await call("POST", `/api/review/${item.id}/decision`, { decision: "done" });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json()).toMatchObject({ error: { details: { reason: "wrong_kind" } } });

    const ok = await call("POST", `/api/review/${item.id}/decision`, { decision: "approve" });
    expect(ok.statusCode).toBe(200);
    const decided = reviewDecisionResult.parse(ok.json());
    expect(decided.outcome).toBe("merged");
    expect(decided.item.state).toBe("done");
    const row = await getChild(ref, big.id);
    expect(row).toMatchObject({ state: "merged" });

    const again = await call("POST", `/api/review/${item.id}/decision`, { decision: "approve" });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: { details: { reason: "not_open" } } });
    const empty = reviewListSchema.parse((await call("GET", "/api/review")).json());
    expect(empty.open).toBe(0);
  });

  it("the merge button merges a child within the limits at once", async () => {
    const small = await child("small", [{ writeFile: { path: "small.txt", content: "small\n" } }]);
    // Finished with changes and within the limits: no item, and nothing in the owner's queue
    // either: its lead merges it (#517). The old `ready` list still names it.
    const waiting = reviewListSchema.parse((await call("GET", "/api/review")).json());
    expect(waiting.items).toEqual([]);
    expect(waiting.ready.map((c) => c.id)).toEqual([small.id]);
    expect(waiting.ready[0]).toMatchObject({ leadThreadId, kind: "stacked", closed: false });
    expect(waiting.entries).toEqual([]);
    expect(waiting.open).toBe(0);
    expect(waiting.count).toBe(0);
    // The wire's child carries only the shared fields.
    const raw = (await call("GET", "/api/review")).json<{ ready: object[] }>();
    expect(raw.ready[0]).not.toHaveProperty("statusError");
    const pressed = await call("POST", `/api/children/${small.id}/merge`);
    expect(pressed.statusCode).toBe(200);
    expect(childMergeResult.parse(pressed.json())).toMatchObject({
      outcome: "merged",
      child: { id: small.id, state: "merged", closed: true },
    });
    const closed = await call("POST", `/api/children/${small.id}/merge`);
    expect(closed.statusCode).toBe(409);
    expect(closed.json()).toMatchObject({ error: { details: { reason: "closed" } } });
    const after = reviewListSchema.parse((await call("GET", "/api/review")).json());
    expect(after).toMatchObject({ entries: [], count: 0, ready: [], open: 0 });
  });

  it("answers 404 for an unknown item or child, and the queue needs a signed-in owner", async () => {
    const id = "00000000-0000-4000-8000-000000000000";
    expect(
      (await call("POST", `/api/review/${id}/decision`, { decision: "approve" })).statusCode,
    ).toBe(404);
    expect((await call("POST", `/api/children/${id}/merge`)).statusCode).toBe(404);
    const anon = await w.call("POST", `/api/review/${id}/decision`, {
      space,
      body: { decision: "approve" },
    });
    expect(anon.statusCode).toBe(401);
    expect((await w.call("GET", "/api/review", { space })).statusCode).toBe(401);
  });

  it("a plain member of the space cannot decide, merge or stop (403)", async () => {
    const id = "00000000-0000-4000-8000-000000000000";
    // The same signed-in person, made a plain member for this test.
    await addMember({ spaceId: space, userId, role: "member" });
    try {
      for (const [url, body] of [
        [`/api/review/${id}/decision`, { decision: "approve" }],
        [`/api/children/${id}/merge`, undefined],
        [`/api/children/${id}/stop`, { discard: false }],
      ] as const) {
        const r = await call("POST", url, body);
        expect(r.statusCode, url).toBe(403);
        expect(r.json()).toMatchObject({ error: { code: "forbidden" } });
      }
      // Reading the queue stays open to a member.
      expect((await call("GET", "/api/review")).statusCode).toBe(200);
    } finally {
      await addMember({ spaceId: space, userId, role: "owner" });
    }
    expect(
      (await call("POST", `/api/review/${id}/decision`, { decision: "approve" })).statusCode,
    ).toBe(404);
  });

  it("a review item notifies the owner; a child's run does not", async () => {
    const ci = await child("ci", [
      { writeFile: { path: ".github/workflows/ci.yml", content: "on: push\n" } },
    ]);
    const pressed = childMergeResult.parse(
      (await call("POST", `/api/children/${ci.id}/merge`)).json(),
    );
    expect(pressed.outcome).toBe("in_review");
    const source = createNoticeSource({ engine: w.engine });
    const found = await source.review!({
      spaceId: space,
      reviewItemId: pressed.child.reviewItemId!,
      childId: ci.id,
      leadThreadId,
    });
    expect(found).toMatchObject({
      notice: {
        title: "Review needed",
        body: "ci: Changes CI configuration",
        url: `/review?space=${space}`,
      },
    });
    expect(found!.userIds).toHaveLength(1);

    const rows = await listChildren(ref, leadThreadId);
    const row = rows.find((c) => c.id === ci.id)!;
    const quiet = await source.run({
      spaceId: space,
      sessionId: (await ensureCurrentSegment(ref, row.childThreadId))
        .id,
      threadId: row.childThreadId,
      runId: row.lastRunId!,
      state: "succeeded",
      endReason: null,
    });
    expect(quiet).toBeNull();

    // Rejected through the route: the child is closed, its item leaves the queue.
    const r = await call("POST", `/api/review/${pressed.child.reviewItemId}/decision`, {
      decision: "reject",
      note: "No CI changes from children.",
    });
    expect(r.statusCode).toBe(200);
    expect(reviewDecisionResult.parse(r.json())).toMatchObject({
      outcome: null,
      item: {
        state: "rejected",
        note: "No CI changes from children.",
        child: { state: "rejected" },
      },
    });
  });
});
