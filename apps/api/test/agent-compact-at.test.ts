// An agent's own compaction target (#644): null on an agent made without one, stored on create,
// changed by a patch that names it, kept by one that does not, cleared with null; anything but a
// whole percent from 1 to 100 is refused and changes nothing.
import { agentSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("an agent's compaction target", () => {
  let w: World;
  let cookie: string;
  let space: string;

  beforeAll(async () => {
    w = await startWorld();
    ({ cookie, spaceId: space } = await w.setup());
  });
  afterAll(async () => {
    await w?.close();
  });

  const call = (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });
  const read = async (id: string) => agentSchema.parse((await call("GET", `/api/agents/${id}`)).json());

  it("is null on an agent made without one", async () => {
    const r = await call("POST", "/api/agents", { name: "Plain", job: "Any", harness: "fake" });
    expect(r.statusCode).toBe(201);
    const made = agentSchema.parse(r.json());
    expect(made.compactAtPct).toBeNull();
    expect((await read(made.id)).compactAtPct).toBeNull();
  });

  it("is stored on create, changed by a patch that names it, kept by one that does not, cleared with null", async () => {
    const r = await call("POST", "/api/agents", { name: "Long", job: "Reads a lot", harness: "fake", compactAtPct: 40 });
    expect(r.statusCode).toBe(201);
    const id = agentSchema.parse(r.json()).id;
    expect((await read(id)).compactAtPct).toBe(40);

    expect((await call("PATCH", `/api/agents/${id}`, { job: "Reads more" })).statusCode).toBe(200);
    expect(await read(id)).toMatchObject({ job: "Reads more", compactAtPct: 40 });

    const set = await call("PATCH", `/api/agents/${id}`, { compactAtPct: 100 });
    expect(set.statusCode).toBe(200);
    expect(agentSchema.parse(set.json()).compactAtPct).toBe(100);

    const cleared = await call("PATCH", `/api/agents/${id}`, { compactAtPct: null });
    expect(cleared.statusCode).toBe(200);
    expect((await read(id)).compactAtPct).toBeNull();
  });

  it("refuses 0, 101, a fraction and text, on create and on a patch, and keeps what was saved", async () => {
    const id = agentSchema.parse(
      (await call("POST", "/api/agents", { name: "Kept", job: "Any", harness: "fake", compactAtPct: 1 })).json(),
    ).id;
    for (const compactAtPct of [0, 101, 40.5, "40"]) {
      const made = await call("POST", "/api/agents", { name: `Bad ${String(compactAtPct)}`, job: "Any", harness: "fake", compactAtPct });
      expect(made.statusCode, String(compactAtPct)).toBe(400);
      const patched = await call("PATCH", `/api/agents/${id}`, { compactAtPct });
      expect(patched.statusCode, String(compactAtPct)).toBe(400);
    }
    expect((await read(id)).compactAtPct).toBe(1);
  });
});
