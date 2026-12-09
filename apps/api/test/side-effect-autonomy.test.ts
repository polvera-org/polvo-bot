// "Work without asking" on agents that come in as a side effect (#390): a routine's install, its
// update, a routine that asks for a main agent the space lacks, and a plugin switched on. Each
// follows the Market's rule (`autonomyByDefault`): the space owner's act turns it on, with an
// audit row in the same transaction; a member's leaves it off, with none. GitHub's tools asking
// for their core agents (`BundledAgents.ensure`) keep their own rule (`autonomy-paths.test.ts`).
import { catalog } from "@polvo/bundles";
import { addMember, listAgents, listAudit } from "@polvo/db";
import { definePlugin } from "@polvo/kernel";
import { agentSchema } from "@polvo/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const QUILL = "core/quill";
const LEAD = catalog.lead!.agent;

/** A plugin whose routine comes in when it is switched on, and brings a core agent with it. */
const changelog = catalog.bundle.automations.find((a) => a.key === "core/friday-changelog")!;
const routineKit = definePlugin({
  manifest: {
    id: "routinekit",
    name: "Routine kit",
    version: "1.0.0",
    apiVersion: 1,
    summary: "A routine that comes in on enable.",
    description: "For the API tests: switching it on installs a routine that needs Quill.",
    provides: ["bundled_content"],
  },
  bundle: { automations: [{ ...changelog, key: "routinekit/notes", name: "Notes", installOnEnable: true }] },
});

describe.skipIf(!reachable)("work without asking on agents a routine or a plugin brings (#390)", () => {
  let w: World;
  let cookie: string;
  let space: string;
  let userId: string;

  beforeAll(async () => {
    w = await startWorld({ plugins: [routineKit] });
    ({ cookie, spaceId: space, userId } = await w.setup());
  });
  afterAll(async () => {
    await w?.close();
  });

  const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown) =>
    w.call(method, url, { cookie, space, ...(body !== undefined ? { body } : {}) });
  const ref = () => w.spaceRef(space);
  const agent = async (id: string) => agentSchema.parse((await call("GET", `/api/agents/${id}`)).json());
  const audits = async (id: string) => listAudit(await ref(), { action: "agent.autonomy", target: id });
  const liveOf = async (key: string) => (await listAgents(await ref())).find((a) => a.sourceKey === key);
  /** The plugin's routine comes in after the switch, on the event: wait for its agent. */
  const arrived = (key: string) =>
    vi.waitFor(
      async () => {
        const a = await liveOf(key);
        if (!a) throw new Error(`${key} is not in the space yet`);
        return a;
      },
      { timeout: 10_000 },
    );
  const asMember = async <T>(fn: () => Promise<T>): Promise<T> => {
    await addMember({ spaceId: space, userId, role: "member" });
    try {
      return await fn();
    } finally {
      await addMember({ spaceId: space, userId, role: "owner" });
    }
  };
  const expectOn = async (id: string) => {
    expect((await agent(id)).autonomy).toBe(true);
    expect(await audits(id)).toEqual([
      expect.objectContaining({ actorKind: "owner", actorRef: userId, detail: { on: true, harness: null } }),
    ]);
  };
  const expectOff = async (id: string) => {
    expect((await agent(id)).autonomy).toBe(false);
    expect(await audits(id)).toHaveLength(0);
  };
  const installBundled = async (key: string) => {
    const r = await call("POST", "/api/automations/bundled/install", { key });
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string }>().id;
  };

  // Every test starts from a space with no agents and no routines: nothing for an install to find.
  beforeEach(async () => {
    const r = await ref();
    expect((await call("PATCH", "/api/plugins/routinekit", { enabled: false })).statusCode).toBe(200);
    for (const v of await w.automations.list(r)) await w.automations.remove(r, v.automation.id, { userId });
    for (const a of await listAgents(r)) expect((await call("DELETE", `/api/agents/${a.id}`)).statusCode).toBe(204);
  });

  it("a routine installed by the owner brings its agent on, audited as the owner's", async () => {
    await installBundled("core/friday-changelog");
    await expectOn((await liveOf(QUILL))!.id);
  });

  it("a routine installed by a member brings its agent asking, with no audit row", async () => {
    await asMember(() => installBundled("core/friday-changelog"));
    await expectOff((await liveOf(QUILL))!.id);
  });

  it("a routine that asks the main agent, in a space with none: the lead follows who installed it", async () => {
    await installBundled("core/plan-my-day");
    const lead = (await liveOf(LEAD))!;
    await expectOn(lead.id);

    for (const v of await w.automations.list(await ref())) await w.automations.remove(await ref(), v.automation.id, { userId });
    expect((await call("DELETE", `/api/agents/${lead.id}`)).statusCode).toBe(204);
    await asMember(() => installBundled("core/morning-summary"));
    await expectOff((await liveOf(LEAD))!.id);
  });

  const addFromMarket = async (key: string) => {
    const r = await call("POST", `/api/market/${encodeURIComponent(key)}/install`);
    expect(r.statusCode, r.body).toBe(201);
  };

  it("the owner's Market add of such a routine: the lead it brings is on, audited", async () => {
    await addFromMarket("core/plan-my-day");
    await expectOn((await liveOf(LEAD))!.id);
  });

  it("a member's Market add of such a routine: the lead it brings asks", async () => {
    await asMember(() => addFromMarket("core/plan-my-day"));
    await expectOff((await liveOf(LEAD))!.id);
  });

  it("an update that brings a deleted agent back: on for the owner, asking for a member", async () => {
    const id = await installBundled("core/friday-changelog");
    const update = async () => {
      const r = await call("POST", `/api/automations/${id}/update`, { force: true });
      expect(r.statusCode, r.body).toBe(200);
    };
    const gone = async () => expect((await call("DELETE", `/api/agents/${(await liveOf(QUILL))!.id}`)).statusCode).toBe(204);

    await gone();
    await asMember(update);
    await expectOff((await liveOf(QUILL))!.id);

    await gone();
    await update();
    await expectOn((await liveOf(QUILL))!.id);
  });

  it("a plugin switched on by the owner: the agent its routine brings is on, audited", async () => {
    expect((await call("PATCH", "/api/plugins/routinekit", { enabled: true })).statusCode).toBe(200);
    const quill = await arrived(QUILL);
    await expectOn(quill.id);
  });

  it("a plugin switched on by a member: the agent its routine brings asks", async () => {
    await asMember(async () => expect((await call("PATCH", "/api/plugins/routinekit", { enabled: true })).statusCode).toBe(200));
    const quill = await arrived(QUILL);
    await expectOff(quill.id);
  });

  it("with no person behind it, an agent a routine brings asks", async () => {
    const { agents } = await w.app.polvoMarket.bundleDeps(await ref(), { pluginId: "bundles", key: "core/friday-changelog", agents: [QUILL], skills: [] });
    await expectOff(agents[QUILL]!);
  });
});
