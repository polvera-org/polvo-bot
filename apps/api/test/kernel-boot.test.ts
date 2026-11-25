// The hardened plugin runtime, through the composed process (design §5, K5/K10):
// - a plugin whose `enable` throws is reported on the plugins page; the space and the other plugins run;
// - `BundledAgents.ensure` installs a plugin's bundled agent once, even under concurrent first calls;
//   a core agent it adds joins the team under the main agent;
// - a space that cannot open at boot is kept degraded, the rest of the app boots, and the space is
//   retried (and recovers) on its next request (H-03).
import { openDatabase, schemaNameForSpace } from "@polvo/db";
import { hideTable } from "@polvo/db/testing";
import { BundledAgents, definePlugin } from "@polvo/kernel";
import type { Plugin } from "@polvo/kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Client, SKIP_MESSAGE, dbReachable, removeDir, setupOwner, signIn, startStack, tempDir, throwawayDb } from "./e2e/support/stack.js";
import type { Stack } from "./e2e/support/stack.js";

const reachable = await dbReachable();
if (!reachable) console.warn(SKIP_MESSAGE);

/** Enables by throwing: the kernel must contain it. */
function brokenPlugin(): Plugin {
  return definePlugin({
    manifest: {
      id: "broken",
      name: "Broken",
      version: "1.0.0",
      apiVersion: 1,
      summary: "Throws when switched on.",
      description: "For the boot-isolation test.",
      provides: ["tool_provider"],
      defaultEnabled: true,
      uses: { services: [] },
    },
    enable() {
      throw new Error("boom at enable");
    },
  });
}

/** Ships one agent and asks for it through `BundledAgents` from a settings button. */
function kitPlugin(): Plugin {
  return definePlugin({
    manifest: {
      id: "kit",
      name: "Kit",
      version: "1.0.0",
      apiVersion: 1,
      icon: "puzzle-piece",
      summary: "Ships a helper agent.",
      description: "For the bundled-agents test.",
      provides: ["bundled_content"],
      defaultEnabled: true,
      uses: { services: [BundledAgents.id] },
      settings: { fields: [], actions: [{ id: "install", label: "Install" }, { id: "core", label: "Core" }, { id: "bram", label: "Bram" }] },
    },
    bundle: {
      agents: [
        {
          key: "kit/helper",
          version: 1,
          name: "Kit helper",
          summary: "Helps with kits.",
          description: "A helper agent shipped by the kit plugin.",
          instructions: "Help with kits.",
          avatarSeed: "kit",
          tools: [],
          skills: [],
          directChat: false,
        },
      ],
    },
    async action(ctx, id) {
      if (id === "core") {
        // A core catalog agent by key, as GitHub asks for Wren: installed once, then reused.
        const agents = ctx.services.get(BundledAgents);
        const q = { pluginId: "bundles", key: "core/wren" };
        const ids = await Promise.all([agents.ensure(ctx.space, q), agents.ensure(ctx.space, q)]);
        return { ok: true, message: ids.map((r) => r.agentId).join(",") };
      }
      if (id === "bram") {
        // Another core agent, asked for after the main agent is in the space.
        const r = await ctx.services.get(BundledAgents).ensure(ctx.space, { pluginId: "bundles", key: "core/bram" });
        return { ok: true, message: r.agentId };
      }
      if (id !== "install") return { ok: false, message: "unknown" };
      const agents = ctx.services.get(BundledAgents);
      const q = { pluginId: "kit", key: "kit/helper" };
      // Three concurrent first calls, then one more: one agent.
      const first = await Promise.all([agents.ensure(ctx.space, q), agents.ensure(ctx.space, q), agents.ensure(ctx.space, q)]);
      const again = await agents.ensure(ctx.space, q);
      return { ok: true, message: [...first, again].map((r) => r.agentId).join(",") };
    },
  });
}

interface PluginItem {
  id: string;
  icon?: string;
  apiVersion?: number;
  status: { state: string; error?: string; health: { status: string } | null };
}

describe.skipIf(!reachable)("kernel through the composed process", () => {
  let db: Awaited<ReturnType<typeof throwawayDb>>;
  let dataDir: string;
  let stack: Stack | null = null;
  let c: Client;
  let spaceId = "";

  const start = async () => {
    stack = await startStack({ dbUrl: db.url, dataDir, extraPlugins: [brokenPlugin(), kitPlugin()] });
    c = new Client(stack.urls.api);
  };

  beforeAll(async () => {
    db = await throwawayDb();
    dataDir = tempDir();
    await start();
  });
  afterAll(async () => {
    await stack?.stop();
    await db?.drop();
    if (dataDir) removeDir(dataDir);
  });

  it("a plugin that throws on enable is reported; the space and the other plugins run", async () => {
    ({ spaceId } = await setupOwner(c));
    const res = await c.get<{ items: PluginItem[] }>("/api/plugins");
    expect(res.status, res.text).toBe(200);
    const broken = res.json.items.find((p) => p.id === "broken")!;
    expect(broken.status.state).toBe("error");
    expect(broken.status.error).toContain("boom at enable");
    const kit = res.json.items.find((p) => p.id === "kit")!;
    expect(kit.icon).toBe("puzzle-piece");
    expect(kit.apiVersion).toBe(1);
    expect(kit.status.state).toBe("ok");
    // First-party plugins carry their icon from the manifest.
    expect(res.json.items.find((p) => p.id === "slack")?.icon).toBe("slack-logo");
    expect((await c.get("/api/agents")).status).toBe(200);
  });

  it("BundledAgents.ensure installs the plugin's agent once, under concurrent first calls", async () => {
    const res = await c.post<{ ok: boolean; message: string }>("/api/plugins/kit/actions/install");
    expect(res.status, res.text).toBe(200);
    expect(res.json.ok, res.json.message).toBe(true);
    const ids = new Set(res.json.message.split(","));
    expect(ids.size).toBe(1);
    const again = await c.post<{ ok: boolean; message: string }>("/api/plugins/kit/actions/install");
    expect(new Set(again.json.message.split(","))).toEqual(ids);
    const agents = await c.get<{ items: { id: string; name: string }[] }>("/api/agents");
    expect(agents.json.items.filter((a) => a.name === "Kit helper")).toHaveLength(1);
    expect(agents.json.items.some((a) => ids.has(a.id))).toBe(true);
  });

  it("BundledAgents.ensure installs a core catalog agent (pluginId bundles) once", async () => {
    const res = await c.post<{ ok: boolean; message: string }>("/api/plugins/kit/actions/core");
    expect(res.status, res.text).toBe(200);
    expect(res.json.ok, res.json.message).toBe(true);
    const ids = new Set(res.json.message.split(","));
    expect(ids.size).toBe(1);
    const agents = await c.get<{ items: { id: string; name: string }[] }>("/api/agents");
    expect(agents.json.items.filter((a) => a.name === "Wren").map((a) => a.id)).toEqual([...ids]);
  });

  it("a core agent a plugin adds gets a line from the main agent; one already in the space does not", async () => {
    const lead = await c.post<{ id: string }>(`/api/market/${encodeURIComponent("core/lead")}/install`);
    expect(lead.status, lead.text).toBe(201);
    const res = await c.post<{ ok: boolean; message: string }>("/api/plugins/kit/actions/bram");
    expect(res.json.ok, res.json.message).toBe(true);
    const bram = res.json.message;
    const agents = await c.get<{ items: { id: string; name: string }[] }>("/api/agents");
    const wren = agents.json.items.find((a) => a.name === "Wren")!.id;
    const edges = (await c.get<{ items: { fromAgentId: string; toAgentId: string }[] }>("/api/team/edges")).json.items;
    expect(edges).toContainEqual(expect.objectContaining({ fromAgentId: lead.json.id, toAgentId: bram }));
    // Wren was in the space before the main agent: no line is drawn for it after the fact.
    expect(edges.some((e) => e.toAgentId === wren)).toBe(false);
    // Asked again: the agent is reused and no second line appears.
    await c.post("/api/plugins/kit/actions/bram");
    const again = (await c.get<{ items: { fromAgentId: string; toAgentId: string }[] }>("/api/team/edges")).json.items;
    expect(again.filter((e) => e.toAgentId === bram)).toHaveLength(1);
  });

  it("a space that cannot open at boot is degraded; the app boots, and the space recovers on its next request", async () => {
    await stack!.stop();
    stack = null;
    // Breaks the automations recovery of this space only (the stack is down: opened here for it).
    const open = openDatabase(db.config);
    const restore = await hideTable({ id: spaceId, schemaName: schemaNameForSpace(spaceId) }, "automation_runs");
    await open.close();

    await start();
    expect(stack!.composed.deps.spaces.degraded?.().map((d) => d.spaceId)).toEqual([spaceId]);
    await signIn(c);
    c.space = spaceId;
    // Still broken: the retry fails and the space stays degraded.
    await c.get("/api/agents");
    expect(stack!.composed.deps.spaces.degraded?.()).toHaveLength(1);

    await restore();
    const plugins = await c.get<{ items: PluginItem[] }>("/api/plugins");
    expect(plugins.status, plugins.text).toBe(200);
    expect(stack!.composed.deps.spaces.degraded?.()).toEqual([]);
    expect(plugins.json.items.find((p) => p.id === "kit")?.status.state).toBe("ok");
  });
});
