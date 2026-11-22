// A channel plugin's sender allowlist (agent's computer design 19): whoever is on it gets the
// agent's computer from a channel message, so only the space's owner may change it. A plain member
// gets 403 and nothing is stored; anything else in the plugin's settings a member may still save.
// (An agent cannot reach the API at all: a harness has no session cookie.)
import { addMember, listAudit, listPluginStates, withLandlordDb, withSpaceDb } from "@polvo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("a channel's trusted senders are the owner's to change", () => {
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

  const patch = (config: Record<string, unknown>) =>
    w.call("PATCH", "/api/plugins/echo", { cookie, space, body: { config } });
  const stored = async () => {
    const ref = await w.spaceRef(space);
    const rows = await withSpaceDb({ spaceId: ref.id, schemaName: ref.schemaName }, (db) => listPluginStates(db));
    return (rows.find((r) => r.pluginId === "echo")?.config ?? {}) as Record<string, unknown>;
  };
  const audits = async () => {
    const ref = await w.spaceRef(space);
    return withSpaceDb({ spaceId: ref.id, schemaName: ref.schemaName }, (db) =>
      listAudit(db, { action: "plugin.trusted_senders", target: "echo" }),
    );
  };
  const asMember = async (fn: () => Promise<void>) => {
    await withLandlordDb((db) => addMember(db, { spaceId: space, userId, role: "member" }));
    try {
      await fn();
    } finally {
      await withLandlordDb((db) => addMember(db, { spaceId: space, userId, role: "owner" }));
    }
  };

  it("the owner sets the list", async () => {
    const r = await patch({ channel: "#general", trustedSenders: "U0OWNER" });
    expect(r.statusCode).toBe(200);
    expect((await stored()).trustedSenders).toBe("U0OWNER");
    // Audited like an agent's autonomy switch: who, and the ids before and after.
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorKind: "owner", actorRef: userId, detail: { before: [], after: ["U0OWNER"] } });
  });

  it("a non-owner cannot add, remove or clear anyone (403), and nothing changes", async () => {
    await asMember(async () => {
      for (const trustedSenders of ["U0OWNER, U0MEMBER", "U0MEMBER", "", undefined]) {
        const r = await patch({ channel: "#general", ...(trustedSenders === undefined ? {} : { trustedSenders }) });
        expect(r.statusCode).toBe(403);
        expect(r.json<{ error: { message: string } }>().error.message).toBe(
          "Only the space's owner can change who gets the agent's computer.",
        );
      }
    });
    expect(await stored()).toMatchObject({ channel: "#general", trustedSenders: "U0OWNER" });
  });

  it("a non-owner may still save the other settings when the list is unchanged", async () => {
    await asMember(async () => {
      // Same ids, written differently: not a change.
      const r = await patch({ channel: "#random", trustedSenders: " U0OWNER ," });
      expect(r.statusCode).toBe(200);
    });
    expect((await stored()).channel).toBe("#random");
    // Neither the refusals nor an unchanged list wrote a row.
    expect(await audits()).toHaveLength(1);
  });
});
