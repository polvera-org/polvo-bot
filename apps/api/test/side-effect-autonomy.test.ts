// "Work without asking" on agents that come in as a side effect (#390): a routine's install, its
// update, a routine that asks for a main agent the space lacks, and a plugin switched on. Each
// follows the Market's rule (`autonomyByDefault`): the space owner's act turns it on, with an
// audit row in the same transaction; a member's leaves it off, with none. GitHub's tools asking
// for their core agents (`BundledAgents.ensure`) keep their own rule (`autonomy-paths.test.ts`).
// Every test has a space of its own: no agent there yet, and none deleted (an agent the owner
// deleted is never brought back by a routine, #100).
import { catalog } from "@polvo/bundles";
import type { BundledAutomation } from "@polvo/bundles";
import { addMember, listAgents, listAudit } from "@polvo/db";
import { definePlugin } from "@polvo/kernel";
import { agentSchema, spaceSchema } from "@polvo/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { SKIP_MESSAGE, dbReachable, startWorld } from "./support/world.js";
import type { World } from "./support/world.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

const QUILL = "core/quill";
const JUNO = "core/juno";
const LEAD = catalog.lead!.agent;

/**
 * A plugin whose routine comes in when it is switched on and brings Quill, and a second routine
 * that needs nothing until a test makes its newer version need Juno (an update that brings an agent).
 */
const changelog = catalog.bundle.automations.find((a) => a.key === "core/friday-changelog")!;
const notes: BundledAutomation = { ...changelog, key: "routinekit/notes", name: "Notes", installOnEnable: true };
const grows: BundledAutomation = { ...changelog, key: "routinekit/grows", name: "Grows", agents: [] };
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
  bundle: { automations: [notes, grows] },
});

describe.skipIf(!reachable)("work without asking on agents a routine or a plugin brings (#390)", () => {
  let w: World;
  let cookie: string;
  let userId: string;
  /** This test's own space. */
  let space: string;

  beforeAll(async () => {
    w = await startWorld({ plugins: [routineKit] });
    ({ cookie, userId } = await w.setup());
  });
  afterAll(async () => {
    await w?.close();
  });
  beforeEach(async () => {
    const created = await w.call("POST", "/api/spaces", { cookie, body: { name: "Side effects" } });
    expect(created.statusCode, created.body).toBe(201);
    space = spaceSchema.parse(created.json()).id;
    grows.agents = [];
  });

  const call = (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) =>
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
  const installBundled = async (key: string, pluginId?: string) => {
    const r = await call("POST", "/api/automations/bundled/install", { key, ...(pluginId ? { pluginId } : {}) });
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ id: string }>().id;
  };
  const addFromMarket = async (key: string) => {
    const r = await call("POST", `/api/market/${encodeURIComponent(key)}/install`);
    expect(r.statusCode, r.body).toBe(201);
  };
  const switchOn = async (id: string) => {
    const r = await call("PATCH", `/api/plugins/${id}`, { enabled: true });
    expect(r.statusCode, r.body).toBe(200);
  };

  it("a routine installed by the owner brings its agent on, audited as the owner's", async () => {
    await installBundled("core/friday-changelog");
    await expectOn((await liveOf(QUILL))!.id);
  });

  it("a routine installed by a member brings its agent asking, with no audit row", async () => {
    await asMember(() => installBundled("core/friday-changelog"));
    await expectOff((await liveOf(QUILL))!.id);
  });

  it("a routine that asks the main agent, in a space with none: the owner's install brings the lead on", async () => {
    await installBundled("core/plan-my-day");
    await expectOn((await liveOf(LEAD))!.id);
  });

  it("a routine that asks the main agent, in a space with none: a member's install brings the lead asking", async () => {
    await asMember(() => installBundled("core/morning-summary"));
    await expectOff((await liveOf(LEAD))!.id);
  });

  it("the owner's Market add of such a routine: the lead it brings is on, audited", async () => {
    await addFromMarket("core/plan-my-day");
    await expectOn((await liveOf(LEAD))!.id);
  });

  it("a member's Market add of such a routine: the lead it brings asks", async () => {
    await asMember(() => addFromMarket("core/plan-my-day"));
    await expectOff((await liveOf(LEAD))!.id);
  });

  it("an update whose new version needs an agent: on for the owner, audited", async () => {
    await switchOn("routinekit");
    const id = await installBundled("routinekit/grows", "routinekit");
    grows.agents = [JUNO];
    expect((await call("POST", `/api/automations/${id}/update`, { force: true })).statusCode).toBe(200);
    await expectOn((await liveOf(JUNO))!.id);
  });

  it("an update whose new version needs an agent: asking for a member", async () => {
    await switchOn("routinekit");
    const id = await installBundled("routinekit/grows", "routinekit");
    grows.agents = [JUNO];
    await asMember(async () => expect((await call("POST", `/api/automations/${id}/update`, { force: true })).statusCode).toBe(200));
    await expectOff((await liveOf(JUNO))!.id);
  });

  it("a plugin switched on by the owner: the agent its routine brings is on, audited", async () => {
    await switchOn("routinekit");
    await expectOn((await arrived(QUILL)).id);
  });

  it("a plugin switched on by a member: the agent its routine brings asks", async () => {
    await asMember(() => switchOn("routinekit"));
    await expectOff((await arrived(QUILL)).id);
  });

  it("the agent and its audit row roll back together: a failed audit write leaves no agent", async () => {
    const redact = w.deps.redactor.redactJson.bind(w.deps.redactor);
    const spy = vi.spyOn(w.deps.redactor, "redactJson").mockImplementation((value) => {
      if (value !== null && typeof value === "object" && "on" in value && "harness" in value) throw new Error("the audit write failed");
      return redact(value);
    });
    try {
      const r = await call("POST", "/api/automations/bundled/install", { key: "core/friday-changelog" });
      expect(r.statusCode, r.body).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(await liveOf(QUILL)).toBeUndefined();
    expect(await listAudit(await ref(), { action: "agent.autonomy" })).toHaveLength(0);
  });

  it("with no person behind it, an agent a routine brings asks", async () => {
    const { agents } = await w.app.polvoMarket.bundleDeps(await ref(), { pluginId: "bundles", key: "core/friday-changelog", agents: [QUILL], skills: [] });
    await expectOff(agents[QUILL]!);
  });
});
