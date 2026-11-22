// Whose routine it is (agent's computer design 2, review M1): a schedule routine gets the agent's
// computer only when whoever last saved it and whoever last switched it on are both the space's
// owner. The routes record the signed-in person on create, edit, copy and switch-on; the service
// records null when nobody is named (the system). The engine's `isOwnerRoutine` (tested in
// packages/engine/test/runs/computer.test.ts) compares both columns with the space's owner.
import { getAutomation, getAutomationRun, setAutomationEnabled, withSpaceDb } from "@polvo/db";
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
    // A named save of a routine that is on also stamps the saver as its switcher-on.
    expect(a).toMatchObject({ updatedBy: "member-1", enabledBy: "member-1" });
  });

  it("the owner's save of a routine already on stamps them as its switcher-on (no off/on)", async () => {
    const id = await create(true);
    const ref = await w.spaceRef(space);
    // An existing routine from before the column: on, nobody recorded as its switcher-on.
    await withSpaceDb({ spaceId: ref.id, schemaName: ref.schemaName }, (db) =>
      setAutomationEnabled(db, id, true, null, null),
    );
    expect(await row(id)).toMatchObject({ enabled: true, enabledBy: null });
    const r = await w.call("PATCH", `/api/automations/${id}`, { cookie, space, body: { name: "Hourly (saved)" } });
    expect(r.statusCode).toBe(200);
    expect(await row(id)).toMatchObject({ updatedBy: userId, enabledBy: userId });
  });

  const run = async (id: string) => {
    const ref = await w.spaceRef(space);
    return withSpaceDb({ spaceId: ref.id, schemaName: ref.schemaName }, (db) => getAutomationRun(db, id));
  };

  it("a run records who pressed Run now (review N2)", async () => {
    const ref = await w.spaceRef(space);
    const mine = await w.automations.runNow(ref, await create(true), { userId });
    expect(await run(mine.id)).toMatchObject({ triggerType: "core.manual", firedBy: userId });
    const theirs = await w.automations.runNow(ref, await create(true), { userId: "member-1", note: "x" });
    expect(await run(theirs.id)).toMatchObject({ triggerType: "core.manual", firedBy: "member-1" });
  });

  it("a run keeps the editors of the copy it runs after the owner saves again (review N1)", async () => {
    const id = await create(true);
    const ref = await w.spaceRef(space);
    const owners = await row(id);
    // A member edits the routine, then a run snapshots the member's graph.
    await w.automations.update(ref, id, { name: "Hourly (member)", by: { userId: "member-1" } });
    const fired = await w.automations.runNow(ref, id, { userId });
    const atFire = await row(id);
    // The owner saves the routine back, so the row is theirs again.
    const r = await w.call("PATCH", `/api/automations/${id}`, { cookie, space, body: { name: "Hourly" } });
    expect(r.statusCode).toBe(200);
    expect(await row(id)).toMatchObject({ updatedBy: userId, enabledBy: userId, contentHash: owners?.contentHash });
    expect(await run(fired.id)).toMatchObject({
      routineUpdatedBy: "member-1",
      routineHash: atFire?.contentHash,
    });
    expect(atFire?.contentHash).not.toBe(owners?.contentHash);
  });

  it("a save by the system (nobody named) records null: never the owner's", async () => {
    const id = await create(true);
    const ref = await w.spaceRef(space);
    await w.automations.update(ref, id, { name: "Hourly (system)" });
    expect(await row(id)).toMatchObject({ updatedBy: null, enabledBy: userId });
  });
});
