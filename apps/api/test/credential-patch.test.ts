// PATCH /api/credentials/:id decides on the row it writes (#406): another write that lands between
// the route's first read and its update is neither lost nor checked around, and every audited
// change (a new secret too) leaves its row in the update's own transaction.
import { getCredential, listAudit, updateCredential } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { credentialSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const SECRET = "sk-or-test-0123456789-ROTATED-AWAY";

describe.skipIf(!reachable)("credential PATCH", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let ref: SpaceRef;
  const call = (method: "POST" | "PATCH", url: string, body: unknown) => w.call(method, url, { cookie, space, body });
  const realUpdate = () => w.credentials.update.bind(w.credentials);

  /** The next store update runs `between` first: a write that lands after the route read the row. */
  function writeBeforeNextUpdate(between: (id: string) => Promise<unknown>): void {
    const update = realUpdate();
    w.credentials.update = async (s, id, patch) => {
      w.credentials.update = update;
      await between(id);
      return update(s, id, patch);
    };
  }

  const make = async (name: string, allowedHosts: string[]) => {
    const res = await call("POST", "/api/credentials", { name, type: "api_key", allowedHosts, secret: SECRET });
    expect(res.statusCode).toBe(201);
    return credentialSchema.parse(res.json());
  };

  beforeAll(async () => {
    w = await startWorld();
    const s = await w.setup();
    cookie = s.cookie;
    space = s.spaceId;
    ref = await w.spaceRef(space);
  });
  afterAll(async () => {
    await w?.close();
  });

  it("keeps a config field another write added after the route read the key", async () => {
    const key = await make("Router", ["openrouter.ai"]);
    // Host code (a git user name) writes the key's config between this PATCH's read and its write.
    writeBeforeNextUpdate((id) => updateCredential(ref, id, { config: { username: "bot" } }));
    const res = await call("PATCH", `/api/credentials/${key.id}`, { proxy: { maxRequestsPerRun: 5 } });
    expect(res.statusCode).toBe(200);
    expect((await getCredential(ref, key.id))!.config).toEqual({ username: "bot", proxy: { maxRequestsPerRun: 5 } });
  });

  it("checks proxy settings against the domains the key has when it is written", async () => {
    const key = await make("Moved", ["openrouter.ai"]);
    // Moved off OpenRouter's domains after the read: no provider is left to proxy it to.
    writeBeforeNextUpdate((id) => updateCredential(ref, id, { allowedHosts: ["api.elsewhere.example"] }));
    const res = await call("PATCH", `/api/credentials/${key.id}`, { proxy: { maxRequestsPerRun: 5 } });
    expect(res.statusCode).toBe(400);
    expect((await getCredential(ref, key.id))!.config).toEqual({});
  });

  it("audits a new secret, without it, and nothing for a new name alone", async () => {
    const key = await make("Rotated", ["openrouter.ai"]);
    const audits = () => listAudit(ref, { action: "credential.updated", target: key.id });
    expect((await call("PATCH", `/api/credentials/${key.id}`, { name: "Rotated key" })).statusCode).toBe(200);
    expect(await audits()).toEqual([]);

    const res = await call("PATCH", `/api/credentials/${key.id}`, { secret: `${SECRET}-2` });
    expect(res.statusCode).toBe(200);
    const rows = await audits();
    expect(rows.map((r) => [r.actorKind, r.detail])).toEqual([
      ["owner", { credentialId: key.id, changedFields: ["secret"], allowedHosts: ["openrouter.ai"] }],
    ]);
    expect(JSON.stringify(rows)).not.toContain(SECRET);
  });
});
