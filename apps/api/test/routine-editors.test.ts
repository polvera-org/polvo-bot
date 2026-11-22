// Whose routine it is (agent's computer design 2, review M1): a schedule routine gets the agent's
// computer only when whoever last saved it and whoever last switched it on are both the space's
// owner. The routes record the signed-in person on create, edit, copy and switch-on; the service
// records null when nobody is named (the system). The engine's `isOwnerRoutine` (tested in
// packages/engine/test/runs/computer.test.ts) compares both columns with the space's owner.
import { getAutomation, withSpaceDb } from "@polvo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const nodes = [
  { id: "every", type: "core.schedule", kind: "trigger", label: "", config: { at: "every 1h" }, position: { x: 0, y: 0 } },
  { id: "tell", type: "core.send_message", kind: "action", label: "", config: { text: "Tick" }, position: { x: 0, y: 0 } },
];
const edges = [{ id: "e1", source: "every", target: "tell" }];

describe.skipIf(!reachable)("who saved and who switched on a routine", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let userId: string;

  beforeAll(async () => {
    w = await startWorld();
    ({ cookie, spaceId: space, userId } = await w.setup());
  });
  afterAll(async () => {
    await w?.close();
  });

  const row = async (id: string) => {
    const ref = await w.spaceRef(space);
    return withSpaceDb({ spaceId: ref.id, schemaName: ref.schemaName }, (db) => getAutomation(db, id));
  };
  const create = async (enabled: boolean) => {
    const r = await w.call("POST", "/api/automations", { cookie, space, body: { name: "Hourly", enabled, nodes, edges } });
    expect(r.statusCode).toBe(201);
    return r.json<{ id: string }>().id;
  };

  it("created on by the owner: both recorded", async () => {
    const id = await create(true);
    const a = await row(id);
    expect(a).toMatchObject({ updatedBy: userId, enabledBy: userId });
  });

  it("created off, then switched on: the switch-on is recorded", async () => {
    const id = await create(false);
    expect(await row(id)).toMatchObject({ updatedBy: userId, enabledBy: null });
    const r = await w.call("PATCH", `/api/automations/${id}`, { cookie, space, body: { enabled: true } });
    expect(r.statusCode).toBe(200);
    expect(await row(id)).toMatchObject({ updatedBy: userId, enabledBy: userId });
  });

  it("a copy is recorded as the copier's and is off", async () => {
    const id = await create(true);
    const r = await w.call("POST", `/api/automations/${id}/duplicate`, { cookie, space });
    expect(r.statusCode).toBe(201);
    const copy = await row(r.json<{ id: string }>().id);
    expect(copy).toMatchObject({ updatedBy: userId, enabledBy: null, enabled: false });
  });

  it("an edit by someone else (the service, named) takes the routine off the owner", async () => {
    const id = await create(true);
    const ref = await w.spaceRef(space);
    await w.automations.update(ref, id, { name: "Hourly (edited)", by: { userId: "member-1" } });
    const a = await row(id);
    expect(a).toMatchObject({ updatedBy: "member-1", enabledBy: userId });
  });

  it("a save by the system (nobody named) records null: never the owner's", async () => {
    const id = await create(true);
    const ref = await w.spaceRef(space);
    await w.automations.update(ref, id, { name: "Hourly (system)" });
    expect(await row(id)).toMatchObject({ updatedBy: null, enabledBy: userId });
  });
});
