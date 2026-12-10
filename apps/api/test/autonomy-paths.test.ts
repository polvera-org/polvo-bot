// "Work without asking" on every path that creates an agent (#372): a person's own add follows
// `autonomyByDefault` (on for the space's owner where the harness allows it, off for a member), and
// is audited; a plugin tool's need (GitHub's `BundledAgents.ensure`) keeps its old rule; nothing an
// update does changes the setting of an agent that exists. The agents route itself is in
// `autonomy.test.ts`, setup in `auth.test.ts`, a routine's or a plugin's agents in
// `side-effect-autonomy.test.ts` (#390).
import { addMember, listAudit } from "@polvo/db";
import { updateRows } from "@polvo/db/testing";
import { agentSchema, marketInstallResult, marketUpdateResult } from "@polvo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

describe.skipIf(!reachable)("work without asking on every creation path", () => {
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

  const call = (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });
  const agent = async (id: string) => agentSchema.parse((await call("GET", `/api/agents/${id}`)).json());
  const audits = async (id: string) => listAudit(await w.spaceRef(space), { action: "agent.autonomy", target: id });
  const install = async (key: string) => {
    const r = await call("POST", `/api/market/${encodeURIComponent(key)}/install`);
    expect(r.statusCode).toBe(201);
    return marketInstallResult.parse(r.json());
  };
  /** An older copy, as an install from an earlier catalog has it: the update is offered. */
  const makeOld = async (id: string) => updateRows(await w.spaceRef(space), "agents", { id }, { source_version: "0" });
  const updateKeepingCopy = async (key: string) => {
    const r = await call("POST", `/api/market/${encodeURIComponent(key)}/update`, { keepCopy: true });
    expect(r.statusCode).toBe(200);
    return marketUpdateResult.parse(r.json());
  };
  const asMember = async <T>(fn: () => Promise<T>): Promise<T> => {
    await addMember({ spaceId: space, userId, role: "member" });
    try {
      return await fn();
    } finally {
      await addMember({ spaceId: space, userId, role: "owner" });
    }
  };

  it("the owner's marketplace add: the agent works without asking, audited as the owner's", async () => {
    const r = await install("core/juno");
    expect((await agent(r.id)).autonomy).toBe(true);
    const rows = await audits(r.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorKind: "owner", actorRef: userId, detail: { on: true, harness: null } });
  });

  it("a member's marketplace add asks until the owner turns it on, and writes no audit row", async () => {
    const r = await asMember(() => install("core/scout"));
    expect((await agent(r.id)).autonomy).toBe(false);
    expect(await audits(r.id)).toHaveLength(0);
  });

  it("an update never changes an agent's setting, on or off (existing agents keep theirs)", async () => {
    const { id } = await install("core/quill");
    expect((await agent(id)).autonomy).toBe(true);
    // The owner turns it off; an update of the agent leaves it off.
    expect((await call("PATCH", `/api/agents/${id}`, { autonomy: false })).statusCode).toBe(200);
    await makeOld(id);
    expect((await call("POST", `/api/market/core%2Fquill/update`, { keepCopy: false })).statusCode).toBe(200);
    expect((await agent(id)).autonomy).toBe(false);
    // And one that is on stays on.
    expect((await call("PATCH", `/api/agents/${id}`, { autonomy: true })).statusCode).toBe(200);
    await makeOld(id);
    expect((await call("POST", `/api/market/core%2Fquill/update`, { keepCopy: false })).statusCode).toBe(200);
    expect((await agent(id)).autonomy).toBe(true);
  });

  it("the owner's kept copy follows the default, audited; the agent it copies keeps its setting", async () => {
    const { id } = await install("core/pixel");
    await makeOld(id);
    const { copyId } = await updateKeepingCopy("core/pixel");
    expect(copyId).not.toBeNull();
    expect((await agent(copyId!)).autonomy).toBe(true);
    expect(await audits(copyId!)).toEqual([
      expect.objectContaining({ actorKind: "owner", actorRef: userId, detail: { on: true, harness: null } }),
    ]);
    expect((await agent(id)).autonomy).toBe(true);
  });

  it("a kept copy is never on where the agent it copies is off", async () => {
    const { id } = await install("core/noor");
    expect((await call("PATCH", `/api/agents/${id}`, { autonomy: false })).statusCode).toBe(200);
    await makeOld(id);
    const { copyId } = await updateKeepingCopy("core/noor");
    expect((await agent(copyId!)).autonomy).toBe(false);
    expect(await audits(copyId!)).toHaveLength(0);
    expect((await agent(id)).autonomy).toBe(false);
  });

  it("a member's kept copy asks, whatever the agent it copies does", async () => {
    const { id } = await install("core/sweep");
    expect((await agent(id)).autonomy).toBe(true);
    await makeOld(id);
    const { copyId } = await asMember(() => updateKeepingCopy("core/sweep"));
    expect((await agent(copyId!)).autonomy).toBe(false);
    expect((await agent(id)).autonomy).toBe(true);
  });

  it("an add for a plugin tool's need keeps its old rule (the owner's decision on #390)", async () => {
    // As GitHub's tool asking for its core reviewer (`BundledAgents`): a core chat agent, on.
    const ref = await w.spaceRef(space);
    const { agents } = await w.app.polvoMarket.bundleDeps(ref, { pluginId: "bundles", key: "core/wren", agents: ["core/wren"], skills: [] }, { forPlugin: true });
    const id = agents["core/wren"]!;
    expect((await agent(id)).autonomy).toBe(true);
    // Not a person's act: no audit row, as before.
    expect(await audits(id)).toHaveLength(0);
  });
});
