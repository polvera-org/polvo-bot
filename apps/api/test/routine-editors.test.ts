// Whose routine it is (agent's computer design 2, review M1): a schedule routine gets the agent's
// computer only when whoever last saved it and whoever last switched it on are both the space's
// owner. The routes record the signed-in person on create, edit, copy and switch-on; the service
// records null when nobody is named (the system). The engine's `isOwnerRoutine` (tested in
// packages/engine/test/runs/computer.test.ts) compares both columns with the space's owner. A
// routine installed from the Market counts once the owner switches it on.
import { getAutomation, getAutomationRun, listAutomations, setAutomationEnabled, updateAutomation } from "@polvo/db";
import { CORE_CATALOG_SOURCE, isOwnerRoutine, isOwnerRoutineRun } from "@polvo/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MARKET_PLUGIN } from "../src/market/service.js";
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
    return getAutomation(ref, id);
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
    await setAutomationEnabled(ref, id, true, null, null);
    expect(await row(id)).toMatchObject({ enabled: true, enabledBy: null });
    const r = await w.call("PATCH", `/api/automations/${id}`, { cookie, space, body: { name: "Hourly (saved)" } });
    expect(r.statusCode).toBe(200);
    expect(await row(id)).toMatchObject({ updatedBy: userId, enabledBy: userId });
  });

  const run = async (id: string) => {
    const ref = await w.spaceRef(space);
    return getAutomationRun(ref, id);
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

  // ── A routine from the Market (the core catalog) ─────────────────────────────────────────────
  // The owner picks it from the Market and switches it on: that choice is theirs, as if they had
  // written it, so its runs get the computer like a hand-made routine. A plugin's routines (the
  // GitHub review loop) never do: they read text from outside the space.
  const KEY = "core/morning-summary";

  it("the engine's core catalog source is the Market's own plugin id", () => {
    expect(MARKET_PLUGIN).toBe(CORE_CATALOG_SOURCE);
  });
  const marketRoutine = async () => {
    const ref = await w.spaceRef(space);
    const existing = (await listAutomations(ref)).find((a) => a.sourcePlugin === "bundles" && a.sourceKey === KEY);
    if (existing) await w.automations.remove(ref, existing.id, { userId });
    const r = await w.call("POST", `/api/market/${encodeURIComponent(KEY)}/install`, { cookie, space });
    expect(r.statusCode).toBe(201);
    const a = (await listAutomations(ref)).find((x) => x.sourcePlugin === "bundles" && x.sourceKey === KEY);
    expect(a).toBeDefined();
    return a!.id;
  };
  const ownerRun = async (id: string) => {
    const ref = await w.spaceRef(space);
    const fired = await w.automations.runNow(ref, id, { userId });
    return isOwnerRoutineRun(await row(id), await run(fired.id), userId);
  };

  it("installed from the Market: off and nobody's until the owner switches it on, then the owner's", async () => {
    const id = await marketRoutine();
    expect(await row(id)).toMatchObject({ enabled: false, sourcePlugin: "bundles", updatedBy: null, enabledBy: null });
    const r = await w.call("PATCH", `/api/automations/${id}`, { cookie, space, body: { enabled: true } });
    expect(r.statusCode).toBe(200);
    expect(await row(id)).toMatchObject({ updatedBy: userId, enabledBy: userId });
    expect(await ownerRun(id)).toBe(true);
  });

  it("a Market update is a save: recorded as whoever pressed it, null for the system", async () => {
    const id = await marketRoutine();
    await w.call("PATCH", `/api/automations/${id}`, { cookie, space, body: { enabled: true } });
    const ref = await w.spaceRef(space);
    // One run at a time per routine (a second Run now is refused), so the row alone is asked here.
    await w.automations.updateFromSource(ref, id, { force: true, by: { userId: "member-1", owner: false } });
    expect(await row(id)).toMatchObject({ updatedBy: "member-1", enabledBy: userId });
    expect(isOwnerRoutine(await row(id), userId)).toBe(false);
    await w.automations.updateFromSource(ref, id, { force: true });
    expect(await row(id)).toMatchObject({ updatedBy: null });
    expect(isOwnerRoutine(await row(id), userId)).toBe(false);
    // The owner's own update through the Market makes it theirs again, with no off/on.
    await updateAutomation(ref, id, { sourceVersion: "0" });
    const r = await w.call("POST", `/api/market/${encodeURIComponent(KEY)}/update`, { cookie, space, body: { keepCopy: false } });
    expect(r.statusCode).toBe(200);
    expect(await row(id)).toMatchObject({ enabled: true, updatedBy: userId, enabledBy: userId });
    expect(await ownerRun(id)).toBe(true);
  });
});
