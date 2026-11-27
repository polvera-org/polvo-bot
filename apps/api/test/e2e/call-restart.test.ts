// A restart has no live calls: a call session the last process left open (`ended_at` null) is
// ended when the API starts, before any request (review-core note 15). The restart is `stop()`
// then `startStack()` over the same database and data directory.
import { getSession, getSpace } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

  it("ends the call sessions a restart cut off, and leaves an ended one as it was", async () => {
    const owner = await setupOwner(new Client(stack.urls.api), "core/pixel");
    const space: SpaceRef = spaceRefOf((await getSpace(owner.spaceId))!);
    const sessions = stack.composed.deps.engine.sessions;
    const open = (await sessions.createCall(space, { agentId: owner.agentId!, userId: owner.userId })).sessionId;
    const ended = (await sessions.createCall(space, { agentId: owner.agentId!, userId: owner.userId })).sessionId;
    await sessions.endCall(space, ended);
    const endedAt = (await getSession(space, ended))!.endedAt;
    // A crash: the open call's session is never ended by the routes' shutdown hook.
    expect((await getSession(space, open))!.endedAt).toBeNull();

    await stack.stop();
    stack = await startStack({ dbUrl: db.url, dataDir });

    expect((await getSession(space, open))!.endedAt).toBeInstanceOf(Date);
    expect((await getSession(space, ended))!.endedAt).toEqual(endedAt);
  });
});
