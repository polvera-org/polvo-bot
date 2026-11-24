// The hardened plugin runtime, through the composed process (design §5, K5/K10):
// - a plugin whose `enable` throws is reported on the plugins page; the space and the other plugins run;
// - `BundledAgents.ensure` installs a plugin's bundled agent once, even under concurrent first calls;
// - a space that cannot open at boot is kept degraded, the rest of the app boots, and the space is
//   retried (and recovers) on its next request (H-03).
import { BundledAgents, definePlugin } from "@polvo/kernel";
import type { Plugin } from "@polvo/kernel";
import pg from "pg";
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
      settings: { fields: [], actions: [{ id: "install", label: "Install" }, { id: "core", label: "Core" }] },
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
  const sql = async (text: string) => {
    const client = new pg.Client({ connectionString: db.url });
    await client.connect();
    try {
      return await client.query(text);
    } finally {
      await client.end();
    }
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

  it("a space that cannot open at boot is degraded; the app boots, and the space recovers on its next request", async () => {
    await stack!.stop();
    stack = null;
    const schema = (await sql(`SELECT schema_name FROM spaces WHERE id = '${spaceId}'`)).rows[0] as { schema_name: string };
    // Breaks the automations recovery of this space only.
    await sql(`ALTER TABLE "${schema.schema_name}".automation_runs RENAME TO automation_runs_hidden`);

    await start();
    expect(stack!.composed.deps.spaces.degraded?.().map((d) => d.spaceId)).toEqual([spaceId]);
    await signIn(c);
    c.space = spaceId;
    // Still broken: the retry fails and the space stays degraded.
    await c.get("/api/agents");
    expect(stack!.composed.deps.spaces.degraded?.()).toHaveLength(1);

    await sql(`ALTER TABLE "${schema.schema_name}".automation_runs_hidden RENAME TO automation_runs`);
    const plugins = await c.get<{ items: PluginItem[] }>("/api/plugins");
    expect(plugins.status, plugins.text).toBe(200);
    expect(stack!.composed.deps.spaces.degraded?.()).toEqual([]);
    expect(plugins.json.items.find((p) => p.id === "kit")?.status.state).toBe("ok");
  });
});
