import {
  MAIN_AGENT_REF,
  unsavedWorkDetails,
  type MessageCreateResult,
  type SetupStatus,
  type ThreadDto,
  type ThreadTranscript,
  threadWorkspaceSchema,
  workspaceBranchesSchema,
} from "@polvo/shared";
import { afterEach, describe, expect, it } from "vitest";

import { createMockServer, type MockServer } from "../src/mock";
import { AGENT, AUTOMATION, K, routineThread, SPACE, threadOf, WORKSPACE } from "../src/mock/fixtures/ids";
import { fid } from "../src/mock/ids";
import { CHAT } from "../src/mock/fixtures/orchestration";

let server: MockServer;
afterEach(() => server?.dispose());

/** A server whose in-flight fixture run stays in flight (`resume: false`). */
function start(resume = false) {
  server = createMockServer({ storage: null, latency: [0, 0], pace: 0, resume });
  return server;
}

async function call<T>(method: string, path: string, space: string | null, body?: unknown) {
  const res = await server.fetch(`/api${path}`, {
    method,
    headers: space ? { "x-space-id": space } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = res.status === 204 ? undefined : ((await res.json()) as unknown);
  return { status: res.status, body: json as T };
}

const list = async (space: string) =>
  (await call<{ items: ThreadDto[] }>("GET", "/threads", space)).body.items;

/** Wait until the thread's run is over (instant runs still take a few timer ticks). */
async function settled(space: string, id: string): Promise<ThreadDto> {
  for (let i = 0; i < 400; i++) {
    const t = (await call<ThreadDto>("GET", `/threads/${id}`, space)).body;
    if (t.state === "idle") return t;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("thread never settled");
}

describe("mock threads", () => {
  it("lists one default chat per agent and per routine that is on, newest activity first", async () => {
    start();
    const threads = await list(SPACE.polvera);
    const agents = threads.filter((t) => t.kind === "agent" && t.isDefault !== false);
    // Lesson Writer, Researcher, Reviewer, Zine Editor
    expect(agents.map((t) => t.title).sort()).toEqual([
      "Lesson Writer",
      "Researcher",
      "Reviewer",
      "Zine Editor",
    ]);
    const routine = threads.find((t) => t.kind === "routine");
    expect(routine).toMatchObject({
      id: routineThread(AUTOMATION.digest),
      automationId: AUTOMATION.digest,
      title: "Morning research digest",
    });
    const times = threads.map((t) => t.updatedAt);
    expect(times).toEqual([...times].sort().reverse());
    // COBU's only automation is switched off, so it has no thread.
    expect((await list(SPACE.cobu)).every((t) => t.kind === "agent")).toBe(true);
  });

  it("a routine that asks the main agent by reference names the main agent on its thread", async () => {
    start();
    const made = await call<{ id: string }>("POST", "/automations", SPACE.polvera, {
      name: "Daily plan",
      enabled: true,
      nodes: [
        {
          id: "start",
          type: "core.manual",
          kind: "trigger",
          label: "By hand",
          config: {},
          position: { x: 0, y: 0 },
        },
        {
          id: "ask",
          type: "core.prompt_agent",
          kind: "action",
          label: "Plan the day",
          config: { agentId: MAIN_AGENT_REF, prompt: "Plan my day from what you know." },
          position: { x: 240, y: 0 },
        },
      ],
      edges: [{ id: "e1", source: "start", target: "ask" }],
    });
    expect(made.status).toBe(201);
    const routine = (await list(SPACE.polvera)).find((t) => t.automationId === made.body.id);
    // Lesson Writer is Polvera's main agent; "main" is no agent.
    expect(routine).toMatchObject({ kind: "routine", agentId: AGENT.polLesson });
  });

  it("shows the fixture states: mid-run, waiting for approval, unread, never used", async () => {
    start();
    const byId = new Map((await list(SPACE.polvera)).map((t) => [t.id, t]));

    const working = byId.get(threadOf(AGENT.polResearch));
    expect(working).toMatchObject({ state: "working", unreadCount: 0 });
    expect(working?.lastMessage).toMatchObject({ from: "owner" });
    expect(working?.segment).toMatchObject({ harness: "claude", model: "sonnet", index: 0 });

    const waiting = byId.get(threadOf(AGENT.polLesson));
    expect(waiting).toMatchObject({ state: "waiting_approval" });
    expect(waiting?.segment.index).toBe(1);

    const unread = byId.get(threadOf(AGENT.polZine));
    expect(unread).toMatchObject({ state: "idle", unreadCount: 1 });
    expect(unread?.lastMessage?.from).toBe("agent");
    // One plain line: no markdown, no line breaks.
    expect(unread?.lastMessage?.text).not.toMatch(/[\n*#`]/);

    const quiet = byId.get(threadOf(AGENT.polReview));
    expect(quiet).toMatchObject({ state: "idle", unreadCount: 0, lastMessage: null });
    expect(quiet?.segment).toMatchObject({ sessionId: null, pickedBy: null });

    const routine = byId.get(routineThread(AUTOMATION.digest));
    expect(routine).toMatchObject({ unreadCount: 1 });
    expect(routine?.lastMessage).toMatchObject({ from: "routine", text: "5 kept, 13 dropped" });
  });

  it("the scroll joins segments with dividers; a routine thread is run cards", async () => {
    start();
    const lesson = (
      await call<ThreadTranscript>(
        "GET",
        `/threads/${threadOf(AGENT.polLesson)}/messages`,
        SPACE.polvera,
      )
    ).body;
    const kinds = lesson.items.map((i) => (i.kind === "divider" ? `divider:${i.reason}` : i.kind));
    expect(kinds).toEqual(["message", "message", "divider:new", "message", "message"]);
    expect(lesson.items.map((i) => i.at)).toEqual([...lesson.items.map((i) => i.at)].sort());
    // A run waiting for an OK is still running; the approval is a thing of its own.
    expect(lesson.activeRun?.status).toBe("running");
    expect(lesson.approvals).toHaveLength(1);
    expect(lesson.approvals[0]).toMatchObject({
      kind: "tool",
      status: "pending",
      runId: lesson.activeRun?.id,
    });
    expect(lesson.session?.segmentIndex).toBe(1);
    expect(lesson.prevCursor).toBeNull();
    // Finished runs come with their events; the active one streams instead.
    expect(lesson.events.some((e) => e.runId === lesson.activeRun?.id)).toBe(false);
    expect(lesson.events.length).toBeGreaterThan(0);

    const research = (
      await call<ThreadTranscript>(
        "GET",
        `/threads/${threadOf(AGENT.polResearch)}/messages`,
        SPACE.polvera,
      )
    ).body;
    expect(research.activeRun?.status).toBe("running");
    // The program tidied its own context mid-run: an event of that run, not a new segment.
    expect(research.events.some((e) => e.type === "context.compacted")).toBe(true);

    const routine = (
      await call<ThreadTranscript>(
        "GET",
        `/threads/${routineThread(AUTOMATION.digest)}/messages`,
        SPACE.polvera,
      )
    ).body;
    expect(routine.items).toHaveLength(4);
    expect(routine.items.every((i) => i.kind === "routine_run")).toBe(true);
    expect(routine.items.some((i) => i.kind === "routine_run" && i.run.status === "failed")).toBe(
      true,
    );
  });

  it("the first message opens the segment's session; the answer is unread until opened", async () => {
    start(true);
    const id = threadOf(AGENT.mavuReviewer);
    const before = (await call<ThreadDto>("GET", `/threads/${id}`, SPACE.mavu)).body;
    expect(before.segment.sessionId).toBeNull();

    const sent = await call<MessageCreateResult>("POST", `/threads/${id}/messages`, SPACE.mavu, {
      text: "Say hello",
    });
    expect(sent.status).toBe(201);
    expect(sent.body.message.text).toBe("Say hello");

    const after = await settled(SPACE.mavu, id);
    expect(after.segment.sessionId).toBe(sent.body.run?.sessionId);
    expect(after.lastMessage?.from).toBe("agent");
    expect(after.unreadCount).toBe(1);

    const read = (await call<ThreadDto>("POST", `/threads/${id}/read`, SPACE.mavu)).body;
    expect(read.unreadCount).toBe(0);
  });

  it("a message sent while the agent is working waits its turn, and can be taken back", async () => {
    start();
    const id = threadOf(AGENT.polResearch);
    const sent = await call<MessageCreateResult>("POST", `/threads/${id}/messages`, SPACE.polvera, {
      text: "Are you done?",
    });
    expect(sent.status).toBe(201);
    expect(sent.body.run).toBeNull();
    expect(sent.body.message).toMatchObject({ status: "queued", runId: null });

    const scroll = async () =>
      (await call<ThreadTranscript>("GET", `/threads/${id}/messages`, SPACE.polvera)).body;
    const last = (await scroll()).items.at(-1);
    expect(last).toMatchObject({ kind: "message", message: { status: "queued" } });
    // The preview is still what was last really said.
    const thread = (await call<ThreadDto>("GET", `/threads/${id}`, SPACE.polvera)).body;
    expect(thread.lastMessage?.text).not.toBe("Are you done?");

    const gone = await call("DELETE", `/threads/${id}/messages/${sent.body.message.id}`, SPACE.polvera);
    expect(gone.status).toBe(204);
    expect((await scroll()).items.some((i) => i.id === sent.body.message.id)).toBe(false);
  });

  it("a queued message starts its run when the one before it ends", async () => {
    start(true);
    const id = threadOf(AGENT.mavuReviewer);
    const scroll = async () =>
      (await call<ThreadTranscript>("GET", `/threads/${id}/messages`, SPACE.mavu)).body;
    // The first run stops at an approval, so it is certainly still going when the second arrives.
    const first = await call<MessageCreateResult>("POST", `/threads/${id}/messages`, SPACE.mavu, {
      text: "Install the dependencies",
    });
    expect(first.body.run).not.toBeNull();
    let page = await scroll();
    for (let i = 0; i < 400 && page.approvals.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 5));
      page = await scroll();
    }
    const second = await call<MessageCreateResult>("POST", `/threads/${id}/messages`, SPACE.mavu, {
      text: "And then say goodbye",
    });
    expect(second.body.run).toBeNull();
    expect(second.body.message.status).toBe("queued");

    const answered = await call("POST", `/approvals/${page.approvals[0]!.id}/decision`, SPACE.mavu, {
      decision: "approve",
    });
    expect(answered.status).toBe(200);
    await settled(SPACE.mavu, id);
    page = await scroll();
    const messages = page.items.flatMap((i) => (i.kind === "message" ? [i.message] : []));
    expect(messages.map((m) => m.status)).toEqual(["sent", "sent"]);
    expect(messages[1]?.runId).not.toBeNull();
    expect(page.runs.map((r) => r.status)).toEqual(["succeeded", "succeeded"]);
    // A message that was sent can no longer be taken back.
    const late = await call("DELETE", `/threads/${id}/messages/${messages[1]!.id}`, SPACE.mavu);
    expect(late.status).toBe(409);
  });

  it("reads an endless thread in pages, newest first, without gaps or repeats", async () => {
    start();
    const id = threadOf(AGENT.polZine);
    const page = async (before?: string, limit?: number) =>
      (
        await call<ThreadTranscript>(
          "GET",
          `/threads/${id}/messages?${new URLSearchParams({
            ...(before ? { before } : {}),
            ...(limit ? { limit: String(limit) } : {}),
          }).toString()}`,
          SPACE.polvera,
        )
      ).body;

    const newest = await page();
    expect(newest.items).toHaveLength(40);
    expect(newest.prevCursor).not.toBeNull();
    expect(newest.session).not.toBeNull();

    const seen: string[] = [];
    const reasons = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const p: ThreadTranscript = await page(cursor ?? undefined, 100);
      // Oldest first inside a page; each page ends where the one after it begins.
      expect(p.items.map((i) => i.at)).toEqual([...p.items.map((i) => i.at)].sort());
      seen.unshift(...p.items.map((i) => i.id));
      for (const i of p.items) if (i.kind === "divider") reasons.add(i.reason);
      // Every prompt on the page comes with its run, and finished runs with their events.
      for (const i of p.items) {
        if (i.kind !== "message" || !i.message.runId) continue;
        expect(p.runs.some((r) => r.id === i.message.runId)).toBe(true);
        expect(p.events.some((e) => e.runId === i.message.runId)).toBe(true);
      }
      if (cursor !== null) {
        expect(p.activeRun).toBeNull();
        expect(p.session).toBeNull();
      }
      cursor = p.prevCursor;
      pages += 1;
    } while (cursor !== null && pages < 20);

    expect(cursor).toBeNull();
    expect(new Set(seen).size).toBe(seen.length);
    // Several hundred messages, across conversations that ended by hand and by tidying up.
    expect(seen.length).toBeGreaterThan(250);
    expect(reasons).toEqual(new Set(["new", "compact"]));
    expect(seen.slice(-40)).toEqual(newest.items.map((i) => i.id));
  });

  it("thinks with another model from the next message; another program starts a new conversation", async () => {
    start(true);
    const id = threadOf(AGENT.mavuReviewer);
    // Before anything is said, the choice is remembered for the first message.
    const planned = await call<ThreadDto>("PATCH", `/threads/${id}`, SPACE.mavu, {
      harness: "claude",
      model: "haiku",
    });
    expect(planned.body.segment).toMatchObject({ sessionId: null, harness: "claude", model: "haiku" });
    await call("POST", `/threads/${id}/messages`, SPACE.mavu, { text: "Say hello" });
    const before = await settled(SPACE.mavu, id);
    expect(before.segment).toMatchObject({ harness: "claude", model: "haiku" });
    expect(before.segment.sessionId).not.toBeNull();

    const same = await call<ThreadDto>("PATCH", `/threads/${id}`, SPACE.mavu, { model: "opus" });
    expect(same.body.segment).toMatchObject({ index: before.segment.index, model: "opus" });
    expect(same.body.segment.sessionId).toBe(before.segment.sessionId);

    const other = await call<ThreadDto>("PATCH", `/threads/${id}`, SPACE.mavu, {
      harness: "cursor",
      model: "auto",
    });
    expect(other.body.segment).toMatchObject({
      index: before.segment.index + 1,
      sessionId: null,
      harness: "cursor",
      model: "auto",
    });
    const items = (await call<ThreadTranscript>("GET", `/threads/${id}/messages`, SPACE.mavu)).body
      .items;
    // Another program carries the conversation over as a summary, and the divider says on what.
    expect(items.at(-1)).toMatchObject({
      kind: "divider",
      reason: "handover",
      handover: { harness: "cursor", model: "auto", workspaceName: null },
    });
    // A program that is not switched on in this space is refused.
    expect(
      (await call("PATCH", `/threads/${threadOf(AGENT.cobuCopy)}`, SPACE.cobu, { harness: "cursor" }))
        .status,
    ).toBe(400);
  });

  it("says the composer's setup and keeps a picked folder set with its bases", async () => {
    start(true);
    const id = threadOf(AGENT.mavuReviewer);
    const read = async () =>
      threadWorkspaceSchema.parse((await call("GET", `/threads/${id}/workspace`, SPACE.mavu)).body);
    const first = await read();
    expect(first.folders.map((f) => [f.name, f.primary, f.kind, f.baseBranch])).toEqual([
      ["mavu-app", true, "git", "main"],
    ]);
    expect(first.maxFolders).toBe(5);

    const picked = await call<ThreadDto>("PATCH", `/threads/${id}`, SPACE.mavu, {
      harness: "claude",
      folders: [
        { workspaceId: WORKSPACE.mavuDocs, baseBranch: "dev" },
        { workspaceId: WORKSPACE.mavuApp },
      ],
    });
    expect(picked.status).toBe(200);
    expect(picked.body.segment.workspaceId).toBe(WORKSPACE.mavuDocs);
    const after = await read();
    // A program with no model is Auto.
    expect(after).toMatchObject({ harness: "claude", model: null });
    expect(after.folders.map((f) => [f.workspaceId, f.primary, f.baseBranch])).toEqual([
      [WORKSPACE.mavuDocs, true, "dev"],
      [WORKSPACE.mavuApp, false, "main"],
    ]);
    const none = await call<ThreadDto>("PATCH", `/threads/${id}`, SPACE.mavu, { folders: [] });
    expect(none.body.segment.workspaceId).toBeNull();
    expect((await read()).folders).toEqual([]);
  });

  it("lists a git folder's branches, and refuses a folder that is not git", async () => {
    start();
    const res = await call("GET", `/workspaces/${WORKSPACE.mavuApp}/branches?q=re`, SPACE.mavu);
    const list = workspaceBranchesSchema.parse(res.body);
    expect(list.items.map((b) => b.name)).toEqual(["release/0.3"]);
    expect(list.items.every((b) => !b.name.startsWith("agent/"))).toBe(true);
    const plain = await call<{ error: { details?: { reason?: string } } }>(
      "GET",
      `/workspaces/${fid(K.workspace, 202)}/branches`,
      SPACE.polvera,
    );
    expect(plain.status).toBe(409);
    expect(plain.body.error.details?.reason).toBe("not_git");
  });

  it("/clear hides the earlier messages; /new is gone", async () => {
    start(true);
    const id = threadOf(AGENT.cobuCopy);
    const scroll = async () =>
      (await call<ThreadTranscript>("GET", `/threads/${id}/messages`, SPACE.cobu)).body;
    expect((await scroll()).items).toHaveLength(1);

    // Another conversation is a new chat now (web-proto); the reset only clears or compacts.
    const fresh = await call("POST", `/threads/${id}/reset`, SPACE.cobu, { mode: "new" });
    expect(fresh.status).toBe(400);

    const cleared = await call<ThreadDto>("POST", `/threads/${id}/reset`, SPACE.cobu, {
      mode: "clear",
    });
    expect(cleared.body).toMatchObject({ lastMessage: null, unreadCount: 0 });
    expect(cleared.body.clearedAt).not.toBeNull();
    expect((await scroll()).items).toEqual([]);
  });

  it("will not reset over a run in flight or over unsaved changes", async () => {
    start();
    const busy = await call(
      "POST",
      `/threads/${threadOf(AGENT.polResearch)}/reset`,
      SPACE.polvera,
      {
        mode: "clear",
      },
    );
    expect(busy.status).toBe(409);
    // The Builder's last run left an uncommitted diff.
    const dirty = await call<{ error: { message: string; details: unknown } }>(
      "POST",
      `/threads/${threadOf(AGENT.mavuBuilder)}/reset`,
      SPACE.mavu,
      { mode: "clear" },
    );
    expect(dirty.status).toBe(409);
    expect(dirty.body.error.message).toMatch(/unsaved work/i);
    // The same details as the real API, so the screen asks the same question on both.
    expect(unsavedWorkDetails.parse(dirty.body.error.details)).toMatchObject({
      reason: "unsaved_work",
      options: ["commit", "discard"],
    });
    expect(
      (await call("POST", `/threads/${threadOf(AGENT.mavuBuilder)}/reset`, SPACE.mavu, {})).status,
    ).toBe(400);
    // Asked and answered: the same call with the decision goes through.
    const kept = await call<{ segment: { index: number } }>(
      "POST",
      `/threads/${threadOf(AGENT.mavuBuilder)}/reset`,
      SPACE.mavu,
      { mode: "clear", decision: "commit", commitMessage: "Keep it" },
    );
    expect(kept.status).toBe(200);
  });

  it("a new agent gets a thread; a deleted one takes its thread with it", async () => {
    start();
    const made = await call<{ id: string }>("POST", "/agents", SPACE.cobu, { name: "Packer" });
    const threads = await list(SPACE.cobu);
    const mine = threads.find((t) => t.agentId === made.body.id);
    expect(mine).toMatchObject({ title: "Packer", lastMessage: null, state: "idle" });
    await call("DELETE", `/agents/${made.body.id}`, SPACE.cobu);
    expect((await list(SPACE.cobu)).some((t) => t.agentId === made.body.id)).toBe(false);
    expect((await call("GET", `/threads/${mine?.id}`, SPACE.cobu)).status).toBe(404);
  });

  it("deletes a chat the owner made; a main chat and a chat Slack keeps answer 409", async () => {
    start();
    const main = (await call<ThreadDto>("GET", `/threads/${threadOf(AGENT.polZine)}`, SPACE.polvera)).body;
    expect(main.canDelete).toBe(false);
    const noMain = await call<{ error: { details: { reason: string } } }>(
      "DELETE",
      `/threads/${main.id}`,
      SPACE.polvera,
    );
    expect(noMain).toMatchObject({ status: 409, body: { error: { details: { reason: "default_chat" } } } });

    const kept = (await call<ThreadDto>("GET", `/threads/${CHAT.zineQuestions}`, SPACE.polvera)).body;
    expect(kept).toMatchObject({ origin: "channel", canDelete: false });
    const noKept = await call("DELETE", `/threads/${kept.id}`, SPACE.polvera);
    expect(noKept).toMatchObject({ status: 409, body: { error: { details: { reason: "protected" } } } });

    const other = (await call<ThreadDto>("GET", `/threads/${CHAT.zineCover}`, SPACE.polvera)).body;
    expect(other.canDelete).toBe(true);
    expect((await call("DELETE", `/threads/${other.id}`, SPACE.polvera)).status).toBe(204);
    expect((await call("GET", `/threads/${other.id}`, SPACE.polvera)).status).toBe(404);
    expect((await list(SPACE.polvera)).some((t) => t.id === other.id)).toBe(false);
  });

  it("a lead chat with open children offers no delete, and the delete answers lead_chat", async () => {
    start();
    const lead = (await call<ThreadDto>("GET", `/threads/${CHAT.leadSprint}`, SPACE.polvera)).body;
    expect(lead.canDelete).toBe(false);
    const refused = await call("DELETE", `/threads/${lead.id}`, SPACE.polvera);
    expect(refused).toMatchObject({ status: 409, body: { error: { details: { reason: "lead_chat" } } } });
  });

  it("threads of another space are invisible", async () => {
    start();
    expect((await call("GET", `/threads/${threadOf(AGENT.polZine)}`, SPACE.cobu)).status).toBe(404);
    expect((await call("GET", "/threads", null)).status).toBe(403);
  });
});

describe("mock auth, budget and about", () => {
  it("starts set up and signed in; sign-out answers 401 until sign-in", async () => {
    start();
    expect((await call<SetupStatus>("GET", "/setup", null)).body).toMatchObject({ needed: false });
    expect((await call("GET", "/me", null)).status).toBe(200);
    await call("POST", "/auth/sign-out", null);
    expect((await call("GET", "/me", null)).status).toBe(401);
    const back = await call("POST", "/auth/sign-in", null, {
      email: "sam@example.com",
      password: "anything",
    });
    expect(back.status).toBe(200);
    expect((await call("GET", "/me", null)).status).toBe(200);
  });

  it("a fresh install needs setup, which makes the owner and the first space", async () => {
    start();
    await call("POST", "/__mock/fresh-install", null);
    const status = (await call<SetupStatus>("GET", "/setup", null)).body;
    expect(status.needed).toBe(true);
    expect(status.harnesses.map((h) => h.id)).toEqual(["claude", "cursor"]);
    expect((await call("GET", "/me", null)).status).toBe(401);
    expect((await call<{ items: unknown[] }>("GET", "/spaces", null)).body.items).toEqual([]);

    const done = await call<{ spaceId: string }>("POST", "/setup", null, {
      name: "Sam",
      email: "sam@example.com",
      password: "12345678",
      spaceName: "Home",
    });
    expect(done.status).toBe(201);
    expect((await call("GET", "/me", null)).status).toBe(200);
    expect((await call<{ items: unknown[] }>("GET", "/spaces", null)).body.items).toHaveLength(1);
    expect((await call("GET", "/threads", done.body.spaceId)).status).toBe(200);
    expect((await call("POST", "/setup", null, {})).status).toBe(409);
  });

  it("the budget adds up this month's runs and takes new limits", async () => {
    start();
    const budget = await call<{ monthlyLimitUsd: number | null; spentThisMonthUsd: number }>(
      "GET",
      "/budget",
      SPACE.polvera,
    );
    expect(budget.body.monthlyLimitUsd).toBe(60);
    expect(budget.body.spentThisMonthUsd).toBeGreaterThanOrEqual(0);
    const lifted = await call<{ monthlyLimitUsd: number | null }>(
      "PATCH",
      "/budget",
      SPACE.polvera,
      {
        monthlyLimitUsd: null,
      },
    );
    expect(lifted.body.monthlyLimitUsd).toBeNull();
    expect((await call<{ isolation: string }>("GET", "/about", null)).body.isolation).toBe("none");
  });
});
