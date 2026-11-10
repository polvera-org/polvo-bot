import type { MessageCreateResult, SetupStatus, ThreadDto, ThreadTranscript } from "@polvo/shared";
import { afterEach, describe, expect, it } from "vitest";

import { createMockServer, type MockServer } from "../src/mock";
import { AGENT, AUTOMATION, routineThread, SPACE, threadOf } from "../src/mock/fixtures/ids";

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
  it("lists one thread per agent and per routine that is on, newest activity first", async () => {
    start();
    const threads = await list(SPACE.polvera);
    const agents = threads.filter((t) => t.kind === "agent");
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
    // CACI's only automation is switched off, so it has no thread.
    expect((await list(SPACE.caci)).every((t) => t.kind === "agent")).toBe(true);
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
    expect(lesson.activeRun?.status).toBe("awaiting_approval");
    expect(lesson.session?.segmentIndex).toBe(1);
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
    expect(research.items.some((i) => i.kind === "divider" && i.reason === "compacted")).toBe(true);
    expect(research.activeRun?.status).toBe("running");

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
    const id = threadOf(AGENT.museReviewer);
    const before = (await call<ThreadDto>("GET", `/threads/${id}`, SPACE.muse)).body;
    expect(before.segment.sessionId).toBeNull();

    const sent = await call<MessageCreateResult>("POST", `/threads/${id}/messages`, SPACE.muse, {
      text: "Say hello",
    });
    expect(sent.status).toBe(201);
    expect(sent.body.message.text).toBe("Say hello");

    const after = await settled(SPACE.muse, id);
    expect(after.segment.sessionId).toBe(sent.body.run.sessionId);
    expect(after.lastMessage?.from).toBe("agent");
    expect(after.unreadCount).toBe(1);

    const read = (await call<ThreadDto>("POST", `/threads/${id}/read`, SPACE.muse)).body;
    expect(read.unreadCount).toBe(0);
  });

  it("refuses a second message while the agent is working", async () => {
    start();
    const res = await call(
      "POST",
      `/threads/${threadOf(AGENT.polResearch)}/messages`,
      SPACE.polvera,
      {
        text: "Are you done?",
      },
    );
    expect(res.status).toBe(409);
  });

  it("/new keeps the earlier messages above a divider; /clear hides them", async () => {
    start(true);
    const id = threadOf(AGENT.caciCopy);
    const scroll = async () =>
      (await call<ThreadTranscript>("GET", `/threads/${id}/messages`, SPACE.caci)).body;
    expect((await scroll()).items).toHaveLength(1);

    const fresh = await call<ThreadDto>("POST", `/threads/${id}/reset`, SPACE.caci, {
      mode: "new",
    });
    expect(fresh.body.segment).toMatchObject({ index: 1, sessionId: null });
    let items = (await scroll()).items;
    expect(items.map((i) => i.kind)).toEqual(["message", "divider"]);

    await call("POST", `/threads/${id}/messages`, SPACE.caci, { text: "A new topic" });
    await settled(SPACE.caci, id);
    items = (await scroll()).items;
    expect(items.map((i) => i.kind)).toEqual(["message", "divider", "message"]);
    expect(items[2]).toMatchObject({ segmentIndex: 1 });

    const cleared = await call<ThreadDto>("POST", `/threads/${id}/reset`, SPACE.caci, {
      mode: "clear",
    });
    expect(cleared.body).toMatchObject({ lastMessage: null, unreadCount: 0 });
    expect((await scroll()).items).toEqual([]);
    // Resetting an empty segment again changes nothing.
    const again = await call<ThreadDto>("POST", `/threads/${id}/reset`, SPACE.caci, {
      mode: "new",
    });
    expect(again.body.segment.index).toBe(cleared.body.segment.index);
  });

  it("will not reset over a run in flight or over unsaved changes", async () => {
    start();
    const busy = await call(
      "POST",
      `/threads/${threadOf(AGENT.polResearch)}/reset`,
      SPACE.polvera,
      {
        mode: "new",
      },
    );
    expect(busy.status).toBe(409);
    // The Builder's last run left an uncommitted diff.
    const dirty = await call<{ error: { message: string } }>(
      "POST",
      `/threads/${threadOf(AGENT.museBuilder)}/reset`,
      SPACE.muse,
      { mode: "clear" },
    );
    expect(dirty.status).toBe(409);
    expect(dirty.body.error.message).toMatch(/commit or discard/i);
    expect(
      (await call("POST", `/threads/${threadOf(AGENT.museBuilder)}/reset`, SPACE.muse, {})).status,
    ).toBe(400);
  });

  it("a new agent gets a thread; a deleted one takes its thread with it", async () => {
    start();
    const made = await call<{ id: string }>("POST", "/agents", SPACE.caci, { name: "Packer" });
    const threads = await list(SPACE.caci);
    const mine = threads.find((t) => t.agentId === made.body.id);
    expect(mine).toMatchObject({ title: "Packer", lastMessage: null, state: "idle" });
    await call("DELETE", `/agents/${made.body.id}`, SPACE.caci);
    expect((await list(SPACE.caci)).some((t) => t.agentId === made.body.id)).toBe(false);
    expect((await call("GET", `/threads/${mine?.id}`, SPACE.caci)).status).toBe(404);
  });

  it("threads of another space are invisible", async () => {
    start();
    expect((await call("GET", `/threads/${threadOf(AGENT.polZine)}`, SPACE.caci)).status).toBe(404);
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
