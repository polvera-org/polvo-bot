// A restart has no live calls (review-core note 15), and a crash skips the routes' shutdown hook
// that writes a call up. So the API, when it starts and before any request, ends a call session
// the last process left open (at its last line) and lists every call without its transcript
// message; once it listens it writes them up in the background, as a hang-up would
// (`call-write-up.ts`): the transcript in the call, the card in the
// chat the call came from (kept in the session's origin), else the agent's main chat; a call
// nobody spoke in is deleted. A write-up that failed between its two posts (the card in the chat,
// then the transcript in the call) is finished too, with the card still posted once. The restart is `stop()` then `startStack()` over the same database
// and data directory; the calls are made through the engine, as the routes and the talker do, so
// the stopping process holds none of them live and writes none of them up (a crash).
import { getSession, getSpace, listSessionMessages } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { writeUpCall } from "../../src/call-write-up.js";
import { spaceRefOf } from "../../src/spaces.js";
import { Client, SKIP_MESSAGE, dbReachable, removeDir, setupOwner, startStack, tempDir, throwawayDb } from "./support/stack.js";
import type { Stack } from "./support/stack.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("calls across a restart", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack;

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    stack = await startStack({ dbUrl: db.url, dataDir });
  });
  afterAll(async () => {
    await stack?.stop();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  const restart = async () => {
    await stack.stop();
    stack = await startStack({ dbUrl: db.url, dataDir });
    await stack.composed.whenLeftCallsWrittenUp();
  };

  it("writes up what the last process did not: the transcript, the card once in the chat the call came from, an empty call deleted", async () => {
    const owner = await setupOwner(new Client(stack.urls.api), "core/pixel");
    const space: SpaceRef = spaceRefOf((await getSpace(owner.spaceId))!);
    const agentId = owner.agentId!;
    const sessions = () => stack.composed.deps.engine.sessions;
    const cardsIn = async (sessionId: string, callId: string) =>
      (await listSessionMessages(space, sessionId)).filter(
        (m) => (m.card as { kind?: string; callSessionId?: string } | null)?.callSessionId === callId,
      );
    /** A line of the call, as the plugin's talker writes it. */
    const say = (callId: string, n: number, who: "owner" | "agent", text: string) =>
      sessions().post(space, callId, {
        author: who === "owner" ? { kind: "owner", userId: owner.userId } : { kind: "agent", agentId },
        text,
        idempotencyKey: `call:${callId}:line:${n}`,
      });

    // A call from a chat, two lines said, then the process dies with it live.
    const chat = await stack.composed.engine.threads.create(space, agentId, { title: "Trip" });
    const spoke = (await sessions().createCall(space, { agentId, userId: owner.userId, threadId: chat.threadId })).sessionId;
    await say(spoke, 0, "owner", "Book the train to Porto");
    await say(spoke, 1, "agent", "On it.");
    // A call nobody spoke in, cut off the same way.
    const quiet = (await sessions().createCall(space, { agentId, userId: owner.userId })).sessionId;
    // A call that ended, but whose write-up failed: no transcript, no card.
    const failed = (await sessions().createCall(space, { agentId, userId: owner.userId })).sessionId;
    await say(failed, 0, "owner", "Remember the dentist");
    await sessions().endCall(space, failed);
    expect((await getSession(space, spoke))!.endedAt).toBeNull();
    // A call whose write-up posted the card, then failed before the call's transcript (the
    // database blinked), and the hang-up ended the session as `endLive` does.
    const halfway = (await sessions().createCall(space, { agentId, userId: owner.userId })).sessionId;
    await say(halfway, 0, "owner", "Water the plants");
    const live = sessions();
    const realPost = live.post.bind(live);
    const post = vi.spyOn(live, "post").mockImplementation((sp, sessionId, msg) =>
      sessionId === halfway ? Promise.reject(new Error("the database blinked")) : realPost(sp, sessionId, msg),
    );
    try {
      const e = { space, callId: halfway, agentId, userId: owner.userId, threadId: null };
      await expect(writeUpCall(stack.composed.deps, e, new Date())).rejects.toThrow("the database blinked");
    } finally {
      post.mockRestore();
    }
    await sessions().endCall(space, halfway);
    const mainBefore = await sessions().agentThread(space, agentId);
    expect(await cardsIn(mainBefore.sessionId, halfway)).toHaveLength(1);
    expect((await sessions().getCall(space, halfway))!.messages.at(-1)!.idempotencyKey).not.toBe(`call:${halfway}:transcript`);

    await restart();

    // The call from the chat: ended at its last line, the transcript its last message, the card in
    // that chat, from the agent, and not in the main chat.
    const d = (await sessions().getCall(space, spoke))!;
    expect(d.session.endedAt).toEqual(d.messages[1]!.createdAt);
    const transcript = d.messages.at(-1)!;
    expect(transcript).toMatchObject({ authorKind: "agent", authorRef: agentId, idempotencyKey: `call:${spoke}:transcript` });
    const lines = transcript.text.split("\n");
    expect(lines[1]).toMatch(/^\[0:\d{2}\] Owner: Book the train to Porto$/);
    expect(lines[2]).toMatch(/: On it\.$/);
    const cards = await cardsIn(chat.sessionId, spoke);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ authorKind: "agent", authorRef: agentId, text: `Call transcript: ${transcript.text}` });
    expect(cards[0]!.card).toMatchObject({ kind: "call", callSessionId: spoke, carried: false });
    const main = await sessions().agentThread(space, agentId);
    expect(await cardsIn(main.sessionId, spoke)).toHaveLength(0);

    // Nobody spoke: nothing is left of it.
    expect(await sessions().getCall(space, quiet)).toBeNull();
    expect(await cardsIn(main.sessionId, quiet)).toHaveLength(0);

    // The failed write-up: done now, in the agent's main chat (the call came from no chat).
    const f = (await sessions().getCall(space, failed))!;
    expect(f.messages.at(-1)!.idempotencyKey).toBe(`call:${failed}:transcript`);
    expect(await cardsIn(main.sessionId, failed)).toHaveLength(1);

    // The write-up that failed half way: its transcript now, its card still once.
    const h = (await sessions().getCall(space, halfway))!;
    expect(h.messages.at(-1)!.idempotencyKey).toBe(`call:${halfway}:transcript`);
    expect(await cardsIn(main.sessionId, halfway)).toHaveLength(1);

    // Another restart writes nothing twice.
    await restart();
    expect(await cardsIn(chat.sessionId, spoke)).toHaveLength(1);
    expect(await cardsIn(main.sessionId, failed)).toHaveLength(1);
    expect(await cardsIn(main.sessionId, halfway)).toHaveLength(1);
    expect((await sessions().getCall(space, spoke))!.messages).toHaveLength(3);
  });
});
