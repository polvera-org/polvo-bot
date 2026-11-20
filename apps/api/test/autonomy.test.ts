// "Work without asking" on an agent (workspace container design 9.3, W11): off on every install,
// changed by the space's owner only, every change audited, and refused with its reason for a
// harness that cannot (Cursor, owner's decision on D3) rather than stored and ignored.
import { addMember, listAudit, withLandlordDb, withSpaceDb } from "@polvo/db";
import { autonomyUnsupported } from "@polvo/engine";
import { agentEditorOptions, agentSchema } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("work without asking", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let userId: string;
  let id: string;

  beforeAll(async () => {
    w = await startWorld();
    ({ cookie, spaceId: space, userId } = await w.setup());
    const r = await call("POST", "/api/agents", { name: "Builder", job: "Builds things", harness: "fake" });
    expect(r.statusCode).toBe(201);
    id = agentSchema.parse(r.json()).id;
  });
  afterAll(async () => {
    await w?.close();
  });

  const call = (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });
  const agent = async () => agentSchema.parse((await call("GET", `/api/agents/${id}`)).json());
  const errorOf = (r: { json: <T>() => T }) => r.json<{ error: { code: string; message: string } }>().error;
  const audits = async () => {
    const ref = await w.spaceRef(space);
    return withSpaceDb({ spaceId: ref.id, schemaName: ref.schemaName }, (db) =>
      listAudit(db, { action: "agent.autonomy", target: id }),
    );
  };
  const capable = (on: boolean) => {
    w.harness.capabilities.autonomy = on;
  };

  it("is off on a new agent", async () => {
    expect((await agent()).autonomy).toBe(false);
  });

  it("the editor says what this server and each harness allow, with why not", async () => {
    capable(false);
    const o = agentEditorOptions.parse((await call("GET", "/api/agent-editor/options")).json());
    // The test server runs with POLVO_ISOLATION=none, outside the container.
    expect(o.autonomy).toEqual({
      available: false,
      reason: "This server runs agents without isolation (POLVO_ISOLATION=none), so they always ask.",
    });
    const fake = o.programs.find((p) => p.id === "fake")!;
    expect(fake.autonomy).toBe(false);
    expect(fake.autonomyReason).toBe(autonomyUnsupported("Fake harness"));
  });

  it("a harness that cannot (as Cursor) is refused with the reason, and nothing is stored", async () => {
    capable(false);
    const r = await call("PATCH", `/api/agents/${id}`, { autonomy: true });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({
      error: {
        code: "validation_error",
        message: autonomyUnsupported("Fake harness"),
        details: { reason: "autonomy_unavailable" },
      },
    });
    expect(autonomyUnsupported("Cursor")).toBe(
      "Cursor cannot work without asking in polvo. Only Claude Code can: for the others, what their skip-permissions mode does to the deny rules and to polvo's tools has not been checked. Its runs ask as usual.",
    );
    expect((await agent()).autonomy).toBe(false);
    expect(await audits()).toEqual([]);
  });

  it("letting polvo choose the harness is refused too: it could pick Cursor", async () => {
    capable(true);
    const r = await call("POST", "/api/agents", { name: "Chooser", job: "Any", harness: null, autonomy: true });
    expect(r.statusCode).toBe(400);
    expect(errorOf(r).message).toBe(
      "Pick Claude Code as its harness first. Only Claude Code can work without asking, and letting polvo choose could pick another.",
    );
  });

  it("a plain member cannot change it (403), and the owner can", async () => {
    capable(true);
    await withLandlordDb((db) => addMember(db, { spaceId: space, userId, role: "member" }));
    try {
      const r = await call("PATCH", `/api/agents/${id}`, { autonomy: true });
      expect(r.statusCode).toBe(403);
      expect(errorOf(r).message).toBe("Only the space's owner can change whether an agent works without asking.");
      // Anything else a member may still edit.
      expect((await call("PATCH", `/api/agents/${id}`, { job: "Builds and checks things" })).statusCode).toBe(200);
    } finally {
      await withLandlordDb((db) => addMember(db, { spaceId: space, userId, role: "owner" }));
    }
    expect((await agent()).autonomy).toBe(false);
    const on = await call("PATCH", `/api/agents/${id}`, { autonomy: true });
    expect(on.statusCode).toBe(200);
    expect(agentSchema.parse(on.json()).autonomy).toBe(true);
  });

  it("every change is audited, with who and on which harness", async () => {
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorKind: "owner", actorRef: userId, detail: { on: true, harness: "fake" } });
  });

  it("an agent made with it on is audited with it, by the same request (m4)", async () => {
    capable(true);
    const r = await call("POST", "/api/agents", { name: "Night shift", job: "Works alone", harness: "fake", autonomy: true });
    expect(r.statusCode).toBe(201);
    const made = agentSchema.parse(r.json()).id;
    const ref = await w.spaceRef(space);
    const rows = await withSpaceDb({ spaceId: ref.id, schemaName: ref.schemaName }, (db) =>
      listAudit(db, { action: "agent.autonomy", target: made }),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorKind: "owner", actorRef: userId, detail: { on: true, harness: "fake" } });
  });

  it("while on, moving the agent to a harness that cannot is refused, not silently kept", async () => {
    const r = await call("PATCH", `/api/agents/${id}`, { harness: null });
    expect(r.statusCode).toBe(400);
    expect((await agent()).harness).toBe("fake");
    // Other edits still save while the harness is unchanged.
    capable(false);
    expect((await call("PATCH", `/api/agents/${id}`, { name: "Builder 2" })).statusCode).toBe(200);
  });

  it("turning it off is always allowed, and audited", async () => {
    capable(false);
    const off = await call("PATCH", `/api/agents/${id}`, { autonomy: false });
    expect(off.statusCode).toBe(200);
    expect(agentSchema.parse(off.json()).autonomy).toBe(false);
    const rows = await audits();
    expect(rows.map((x) => (x.detail as { on: boolean }).on)).toEqual([false, true]);
  });
});
