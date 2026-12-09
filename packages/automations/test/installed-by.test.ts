// Who brings a bundled automation's agents in (#390): every path that installs them through
// `bundleDeps` hands it the person whose act it is, so the API can decide "Work without asking"
// on each agent it creates the way the Market does. No person, no `by`.
import type { ActingPerson, Bundle } from "@polvo/kernel";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { BundleDepsRequest } from "../src/index.js";
import { databaseAvailable, openTestDb, SKIP_MESSAGE, type TestDb } from "./support/db.js";
import { lookupTool } from "./support/env.js";
import { chain, manual, node } from "./support/graphs.js";
import { createWorld, type World } from "./support/world.js";

const available = databaseAvailable();
if (!available) console.warn(SKIP_MESSAGE);

const OWNER: ActingPerson = { userId: "owner-1", owner: true };
const MEMBER: ActingPerson = { userId: "member-1", owner: false };

const bundle = (): Bundle => ({
  automations: [
    {
      key: "sample/digest",
      version: 1,
      name: "Daily digest",
      summary: "Tells you things.",
      agents: ["sample/editor"],
      graph: chain([
        manual(),
        node("find", "core.call_tool", { tool: "sample_lookup", input: { q: "x" } }),
      ]),
      installOnEnable: true,
    },
    {
      key: "sample/review",
      version: 1,
      name: "Review",
      summary: "Once per repo.",
      agents: ["sample/editor"],
      graph: chain([
        manual(),
        node("find", "core.call_tool", { tool: "sample_lookup", input: { q: { $param: "repo" } } }),
      ]),
    },
  ],
});

describe.skipIf(!available)(
  "the person behind a bundled install reaches `bundleDeps` (#390)",
  () => {
    let db: TestDb;
    let w: World;
    let calls: BundleDepsRequest[];
    beforeAll(async () => {
      db = await openTestDb();
    });
    afterAll(async () => {
      await db.cleanup();
    });
    afterEach(async () => {
      await w.dispose();
    });
    const world = async (enable?: string[]) => {
      calls = [];
      w = await createWorld(db, {
        tools: [lookupTool],
        bundle: bundle(),
        ...(enable ? { enable } : {}),
        bundleDeps: (_space, req) => {
          calls.push(req);
          return Promise.resolve({ agents: {} });
        },
      });
    };
    const byOf = (i: number) => calls[i]!.by;
    const keyOf = (i: number) => calls[i]!.key;

    it("an install: the person who asked for it, or nobody", async () => {
      await world();
      await w.automations.install(w.space, "sample", "sample/digest", { by: MEMBER });
      expect(calls).toHaveLength(1);
      expect(byOf(0)).toStrictEqual(MEMBER);
      await w.automations.remove(w.space, (await w.automations.list(w.space))[0]!.automation.id, {
        userId: OWNER.userId,
      });
      await w.automations.install(w.space, "sample", "sample/digest");
      expect(calls).toHaveLength(2);
      expect(calls[1]).not.toHaveProperty("by");
    });

    it("an update from the source: the person updating, still recorded as the saver", async () => {
      await world();
      const { automation } = await w.automations.install(w.space, "sample", "sample/digest", {
        by: OWNER,
      });
      const updated = await w.automations.updateFromSource(w.space, automation.id, {
        force: true,
        by: MEMBER,
      });
      // The install, the preview (a read: it asks for agents as an install would, #100, and
      // brings none, so it names nobody), then the update.
      expect(calls.map((c) => c.install !== false)).toEqual([true, false, true]);
      expect(calls[1]).not.toHaveProperty("by");
      expect(byOf(2)).toStrictEqual(MEMBER);
      expect(updated.automation.updatedBy).toBe(MEMBER.userId);
    });

    it("an instance's install, new settings and reset: the person, never recorded as the saver", async () => {
      await world();
      const q = { pluginId: "sample", key: "sample/review", instance: "acme/one" };
      const { automation } = await w.automations.installInstance(w.space, {
        ...q,
        params: { repo: "acme/one" },
        by: OWNER,
      });
      expect(byOf(0)).toStrictEqual(OWNER);
      const moved = await w.automations.updateInstanceParams(
        w.space,
        automation.id,
        { repo: "acme/two" },
        { by: MEMBER },
      );
      expect(byOf(1)).toStrictEqual(MEMBER);
      const reset = await w.automations.resetInstance(w.space, automation.id, { by: OWNER });
      expect(byOf(2)).toStrictEqual(OWNER);
      expect(calls.map((c) => c.key)).toEqual(["sample/review", "sample/review", "sample/review"]);
      // An instance's copy is the plugin's, not a save of the person's (it never gets the computer).
      expect(moved.automation.updatedBy).toBeNull();
      expect(reset.automation.updatedBy).toBeNull();
    });

    it("a plugin switched on: its routines come in as the act of whoever switched it on", async () => {
      await world([]);
      await w.host.kernel.enable(w.space.id, "sample", { by: MEMBER });
      await w.automations.idle();
      expect(calls).toHaveLength(1);
      expect(keyOf(0)).toBe("sample/digest");
      expect(byOf(0)).toStrictEqual(MEMBER);

      // Switched on again with nobody named (a process, not a person): no `by`.
      await w.host.kernel.disable(w.space.id, "sample");
      await w.automations.remove(w.space, (await w.automations.list(w.space))[0]!.automation.id, {
        userId: OWNER.userId,
      });
      await w.host.kernel.enable(w.space.id, "sample");
      await w.automations.idle();
      expect(calls).toHaveLength(2);
      expect(calls[1]).not.toHaveProperty("by");
    });
  },
);
