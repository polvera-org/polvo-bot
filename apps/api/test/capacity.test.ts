// GET /api/instance/capacity (design 8.7): the run slots of the whole process, for any signed-in
// user, with or without a space.
import { fakeScripts } from "@polvo/kernel/testing";
import { capacitySchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld, until } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("instance capacity", () => {
  let w: World;
  let cookie: string;
  let space: string;

  // The test world builds the engine with the default of 4 slots.
  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
  });
  afterAll(async () => {
    await w?.close();
  });

  it("needs a signed-in user", async () => {
    const res = await w.call("GET", "/api/instance/capacity");
    expect(res.statusCode).toBe(401);
  });

  it("answers the slots in use and the runs waiting", async () => {
    const idle = await w.call("GET", "/api/instance/capacity", { cookie });
    expect(idle.statusCode).toBe(200);
    expect(capacitySchema.parse(idle.json())).toEqual({ max: 4, running: 0, queued: 0 });

    const a = await w.call("POST", "/api/agents", { cookie, space, body: { name: "Capacity agent", harness: "fake", model: "fake-1" } });
    expect(a.statusCode).toBe(201);
    const agentId = a.json<{ id: string }>().id;
    const ref = await w.spaceRef(space);
    const thread = await w.engine.threads.open(ref, agentId);
    w.harness.script(fakeScripts.hang());
    const sent = await w.engine.threads.send(ref, thread.threadId, {
      text: "keep working",
      origin: { kind: "owner", userId: "u" },
    });
    if (sent.kind !== "started") throw new Error("expected a run");
    await until(() => w.harness.runs.some((r) => r.runId === sent.runId), "the run to start");

    // A space header is accepted but not needed.
    const busy = await w.call("GET", "/api/instance/capacity", { cookie, space });
    expect(capacitySchema.parse(busy.json())).toEqual({ max: 4, running: 1, queued: 0 });

    await w.engine.runs.cancel(ref, sent.runId, "user");
    await w.engine.idle();
    const after = await w.call("GET", "/api/instance/capacity", { cookie });
    expect(capacitySchema.parse(after.json())).toEqual({ max: 4, running: 0, queued: 0 });
  });
});
