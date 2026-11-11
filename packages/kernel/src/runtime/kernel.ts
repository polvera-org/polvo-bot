// The plugin runtime (architecture section 2): loads the plugin objects it is handed, keeps one
// scope per (space, plugin), and answers registry lookups from the scopes that are live.
import { KernelError, PluginConfigError, errorMessage } from "../errors.js";
import type { Disposable, Kernel, KernelDeps, Registered, Registry, SpaceRef } from "../kernel.js";
import {
  EXTENSION_POINTS,
  HOST_PLUGIN_ID,
  PLUGIN_ID_RE,
  type HostContext,
  type JobRegistrar,
  type Plugin,
  type PluginHealth,
  type PluginManifest,
  type SpaceContext,
} from "../plugin.js";
import { checkBundle, type Bundle } from "../points/bundle.js";
import { CHANNEL_ID_RE, type Channel } from "../points/channel.js";
import { HARNESS_ID_RE, type Harness } from "../points/harness.js";
import { NODE_TYPE_RE, type NodeType } from "../points/node.js";
import { TOOL_NAME_RE, type ToolDef } from "../points/tool.js";
import { resolvePluginConfig, settingsSchemaSchema, validatePluginConfig } from "../points/ui.js";
import type { PluginStatus } from "../types.js";
import { createEventBus, spaceEvents } from "./events.js";
import { createServices, trackedServices } from "./services.js";

interface Scope {
  pluginId: string;
  /** True once `enable` returned. Only live scopes answer registry lookups. */
  live: boolean;
  disposed: boolean;
  /** A stack: disposed last-in first-out. */
  disposers: Disposable[];
  harnesses: Map<string, Harness>;
  tools: Map<string, ToolDef>;
  channels: Map<string, Channel>;
  nodeTypes: Map<string, NodeType>;
  ctx: SpaceContext;
}

type ScopeMap = "harnesses" | "tools" | "channels" | "nodeTypes";

interface Slot {
  plugin: Plugin;
  enabled: boolean;
  config: Record<string, unknown>;
  scope: Scope | null;
  error?: string;
  health?: PluginHealth;
}

interface SpaceState {
  space: SpaceRef;
  host: Scope | null;
  slots: Map<string, Slot>;
  /** Serialises lifecycle changes in the space. */
  tail: Promise<unknown>;
}

const toDisposable = (d: Disposable | (() => void | Promise<void>)): Disposable =>
  typeof d === "function" ? { dispose: d } : d;

/** `ctx.jobs` until the kernel's job runner lands (contract G4). */
const notImplementedJobs: JobRegistrar = {
  poller() {
    throw new KernelError("not_implemented", "ctx.jobs.poller is not available yet");
  },
  run() {
    throw new KernelError("not_implemented", "ctx.jobs.run is not available yet");
  },
};

/** The one-word state the plugins page shows, from what the kernel knows today. */
function pluginState(slot: {
  enabled: boolean;
  scope: unknown;
  error?: string;
  health?: PluginHealth;
}): PluginStatus["state"] {
  if (!slot.enabled) return "off";
  if (slot.error || !slot.scope || slot.health?.status === "unavailable") return "error";
  if (slot.health?.status === "degraded") return "degraded";
  return "ok";
}

export function validateManifest(manifest: PluginManifest): void {
  const fail = (why: string): never => {
    throw new KernelError("invalid_manifest", `plugin "${manifest?.id}": ${why}`);
  };
  if (!manifest || typeof manifest.id !== "string" || !PLUGIN_ID_RE.test(manifest.id))
    fail("id must match ^[a-z][a-z0-9-]{1,30}$");
  if (manifest.id === HOST_PLUGIN_ID) fail(`the id "${HOST_PLUGIN_ID}" is reserved for the host`);
  for (const field of ["name", "version", "summary", "description"] as const) {
    if (typeof manifest[field] !== "string" || manifest[field].length === 0)
      fail(`${field} is required`);
  }
  if (!Array.isArray(manifest.provides)) fail("provides must be a list");
  for (const p of manifest.provides) {
    if (!(EXTENSION_POINTS as readonly string[]).includes(p))
      fail(`unknown extension point "${p}"`);
  }
  if (manifest.settings) {
    const parsed = settingsSchemaSchema.safeParse(manifest.settings);
    if (!parsed.success)
      fail(
        `settings: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      );
    const keys = manifest.settings.fields.map((f) => f.key);
    if (new Set(keys).size !== keys.length) fail("settings: duplicate field key");
    const actions = (manifest.settings.actions ?? []).map((a) => a.id);
    if (new Set(actions).size !== actions.length) fail("settings: duplicate action id");
  }
}

export function createKernel(deps: KernelDeps): Kernel {
  const { store, log } = deps;
  const hostParts = deps.host ?? [];
  const services = createServices();
  const events = createEventBus(log);

  const plugins = new Map<string, Plugin>();
  /** Plugin ids, every plugin after the ones it requires. */
  let order: string[] = [];
  const loadErrors = new Map<string, string>();
  const loadDisposers: Disposable[] = [];
  const spaces = new Map<string, SpaceState>();
  let loaded = false;
  let disposed = false;

  // --- helpers -------------------------------------------------------------------------------

  const assertUsable = () => {
    if (disposed) throw new KernelError("disposed", "the kernel is disposed");
    if (!loaded) throw new KernelError("not_loaded", "call kernel.load() first");
  };

  const stateOf = (spaceId: string): SpaceState => {
    const state = spaces.get(spaceId);
    if (!state) throw new KernelError("unknown_space", `space "${spaceId}" is not open`);
    return state;
  };

  const slotOf = (state: SpaceState, pluginId: string): Slot => {
    const slot = state.slots.get(pluginId);
    if (!slot) throw new KernelError("unknown_plugin", `unknown plugin "${pluginId}"`);
    return slot;
  };

  /** Runs `fn` after every earlier lifecycle change of the space has settled. */
  const locked = <T>(state: SpaceState, fn: () => Promise<T>): Promise<T> => {
    const next = state.tail.then(fn, fn);
    state.tail = next.catch(() => undefined);
    return next;
  };

  /** Plugins that require `pluginId`, directly or through another, in dependency order. */
  const dependentsOf = (pluginId: string): string[] => {
    const hit = new Set<string>([pluginId]);
    const out: string[] = [];
    for (const id of order) {
      if (id === pluginId) continue;
      if ((plugins.get(id)!.manifest.requires ?? []).some((r) => hit.has(r))) {
        hit.add(id);
        out.push(id);
      }
    }
    return out;
  };

  const scopesOf = (state: SpaceState): Scope[] => {
    const out: Scope[] = [];
    if (state.host) out.push(state.host);
    for (const id of plugins.keys()) {
      const scope = state.slots.get(id)?.scope;
      if (scope) out.push(scope);
    }
    return out;
  };

  const save = (state: SpaceState, slot: Slot) =>
    store.save(state.space, {
      pluginId: slot.plugin.manifest.id,
      enabled: slot.enabled,
      config: slot.config,
    });

  // --- scopes --------------------------------------------------------------------------------

  function buildScope(state: SpaceState, pluginId: string, config: Record<string, unknown>): Scope {
    const { space } = state;
    const track = (d: Disposable) => {
      scope.disposers.push(d);
    };

    const add = <T>(
      kind: string,
      map: ScopeMap,
      id: string,
      value: T,
      pattern: RegExp,
      check?: () => string | null,
    ): Disposable => {
      if (scope.disposed)
        throw new KernelError(
          "scope_disposed",
          `plugin "${pluginId}" is not enabled in space "${space.id}" any more`,
        );
      if (typeof id !== "string" || !pattern.test(id))
        throw new KernelError("invalid_registration", `invalid ${kind} id ${JSON.stringify(id)}`);
      const problem = check?.();
      if (problem) throw new KernelError("invalid_registration", `${kind} "${id}": ${problem}`);
      // The scope being built is not live yet, so it is checked alongside the live ones.
      const owner = [...scopesOf(state).filter((s) => s.live), scope].find((s) => s[map].has(id));
      if (owner)
        throw new KernelError(
          "duplicate_registration",
          `${kind} "${id}" is already registered in this space by plugin "${owner.pluginId}"`,
        );
      const own = scope[map] as Map<string, T>;
      own.set(id, value);
      const d: Disposable = {
        dispose() {
          if (own.get(id) === value) own.delete(id);
        },
      };
      track(d);
      return d;
    };

    const scope: Scope = {
      pluginId,
      live: false,
      disposed: false,
      disposers: [],
      harnesses: new Map(),
      tools: new Map(),
      channels: new Map(),
      nodeTypes: new Map(),
      ctx: {
        space,
        pluginId,
        config: Object.freeze({ ...config }),
        secrets: deps.secrets(space, pluginId),
        services: trackedServices(services, track),
        events: spaceEvents(events, space.id, track),
        log: log.child({ plugin: pluginId, space: space.id }),
        register: {
          harness: (h) => add("harness", "harnesses", h.id, h, HARNESS_ID_RE),
          tool: (t) =>
            add("tool", "tools", t.name, t, TOOL_NAME_RE, () =>
              t.effect === "outward" && !t.confirm ? "an outward tool must define confirm()" : null,
            ),
          channel: (c) => add("channel", "channels", c.id, c, CHANNEL_ID_RE),
          node: (n) =>
            add("node type", "nodeTypes", n.type, n, NODE_TYPE_RE, () => {
              if (n.kind === "trigger")
                return n.arm && !n.run ? null : "a trigger defines arm() and no run()";
              return n.run && !n.arm ? null : "an action defines run() and no arm()";
            }),
        },
        jobs: notImplementedJobs,
        onDispose(d) {
          if (scope.disposed)
            throw new KernelError(
              "scope_disposed",
              `plugin "${pluginId}" is not enabled in space "${space.id}" any more`,
            );
          track(toDisposable(d));
        },
      },
    };
    return scope;
  }

  /** Reverse registration order. A failing disposer is logged and the rest still run. */
  async function disposeScope(scope: Scope): Promise<void> {
    if (scope.disposed) return;
    scope.live = false;
    scope.disposed = true;
    while (scope.disposers.length > 0) {
      const d = scope.disposers.pop()!;
      try {
        await d.dispose();
      } catch (err) {
        log.error({ plugin: scope.pluginId, err: errorMessage(err) }, "disposer failed");
      }
    }
    scope.harnesses.clear();
    scope.tools.clear();
    scope.channels.clear();
    scope.nodeTypes.clear();
  }

  /** Builds the scope and runs `enable`. On failure nothing stays registered and the error is recorded. */
  async function startPlugin(state: SpaceState, slot: Slot): Promise<boolean> {
    const { manifest } = slot.plugin;
    if (slot.scope) return true;
    const loadError = loadErrors.get(manifest.id);
    if (loadError) {
      slot.error = `load failed: ${loadError}`;
      return false;
    }
    const down = (manifest.requires ?? []).find((r) => !state.slots.get(r)?.scope?.live);
    if (down) {
      slot.error = `requires "${down}", which is not running in this space`;
      return false;
    }
    const scope = buildScope(
      state,
      manifest.id,
      resolvePluginConfig(manifest.settings, slot.config),
    );
    try {
      await slot.plugin.enable?.(scope.ctx);
    } catch (err) {
      await disposeScope(scope);
      slot.error = errorMessage(err);
      log.error(
        { plugin: manifest.id, space: state.space.id, err: slot.error },
        "plugin enable failed",
      );
      return false;
    }
    scope.live = true;
    slot.scope = scope;
    delete slot.error;
    return true;
  }

  async function stopPlugin(slot: Slot): Promise<void> {
    const scope = slot.scope;
    slot.scope = null;
    if (scope) await disposeScope(scope);
  }

  /** Starts enabled plugins that were waiting on `pluginId`. */
  async function startDependents(state: SpaceState, pluginId: string): Promise<void> {
    for (const id of dependentsOf(pluginId)) {
      const dep = state.slots.get(id)!;
      if (dep.enabled && !dep.scope) await startPlugin(state, dep);
    }
  }

  /** A context for `health` or `action`: the live one, or a throwaway for a plugin that is off. */
  async function withContext<T>(
    state: SpaceState,
    slot: Slot,
    fn: (ctx: SpaceContext) => Promise<T>,
  ): Promise<T> {
    if (slot.scope?.live) return fn(slot.scope.ctx);
    const { manifest } = slot.plugin;
    const scope = buildScope(
      state,
      manifest.id,
      resolvePluginConfig(manifest.settings, slot.config),
    );
    try {
      return await fn(scope.ctx);
    } finally {
      await disposeScope(scope);
    }
  }

  async function closeState(state: SpaceState): Promise<void> {
    for (const id of [...order].reverse()) await stopPlugin(state.slots.get(id)!);
    if (state.host) await disposeScope(state.host);
    state.host = null;
  }

  // --- registry ------------------------------------------------------------------------------

  function registryFor(state: SpaceState): Registry {
    const live = () => scopesOf(state).filter((s) => s.live);
    const all = <T>(map: ScopeMap): Registered<T>[] =>
      live().flatMap((s) =>
        [...(s[map] as Map<string, T>).values()].map((value) => ({ pluginId: s.pluginId, value })),
      );
    const one = <T>(map: ScopeMap, id: string): Registered<T> | undefined => {
      for (const s of live()) {
        const value = (s[map] as Map<string, T>).get(id);
        if (value !== undefined) return { pluginId: s.pluginId, value };
      }
      return undefined;
    };
    return {
      harnesses: () => all<Harness>("harnesses"),
      harness: (id) => one<Harness>("harnesses", id)?.value,
      tools: () => all<ToolDef>("tools"),
      tool: (name) => one<ToolDef>("tools", name),
      channels: () => all<Channel>("channels"),
      channel: (id) => one<Channel>("channels", id)?.value,
      nodeTypes: () => all<NodeType>("nodeTypes"),
      nodeType: (type) => one<NodeType>("nodeTypes", type),
      bundles: () =>
        [...plugins.values()].flatMap((p): Registered<Bundle>[] =>
          p.bundle && state.slots.get(p.manifest.id)?.scope?.live
            ? [{ pluginId: p.manifest.id, value: p.bundle }]
            : [],
        ),
    };
  }

  // --- the kernel ----------------------------------------------------------------------------

  const kernel: Kernel = {
    services,
    events,

    async load(list) {
      if (disposed) throw new KernelError("disposed", "the kernel is disposed");
      if (loaded) throw new KernelError("already_loaded", "kernel.load() was already called");
      const byId = new Map<string, Plugin>();
      for (const plugin of list) {
        validateManifest(plugin.manifest);
        const { id } = plugin.manifest;
        if (byId.has(id))
          throw new KernelError("duplicate_plugin", `plugin "${id}" was given twice`);
        if (plugin.bundle) {
          const problems = checkBundle(plugin.bundle);
          if (problems.length)
            throw new KernelError(
              "invalid_manifest",
              `plugin "${id}": bundle: ${problems.join("; ")}`,
            );
        }
        byId.set(id, plugin);
      }
      for (const plugin of list) {
        for (const r of plugin.manifest.requires ?? []) {
          if (!byId.has(r))
            throw new KernelError(
              "unknown_requirement",
              `plugin "${plugin.manifest.id}" requires "${r}", which is not loaded`,
            );
        }
      }
      // Depth-first, so every plugin comes after what it requires.
      const sorted: string[] = [];
      const mark = new Map<string, "visiting" | "done">();
      const visit = (id: string, path: string[]) => {
        if (mark.get(id) === "done") return;
        if (mark.get(id) === "visiting")
          throw new KernelError(
            "requirement_cycle",
            `plugins require each other: ${[...path, id].join(" -> ")}`,
          );
        mark.set(id, "visiting");
        for (const r of byId.get(id)!.manifest.requires ?? []) visit(r, [...path, id]);
        mark.set(id, "done");
        sorted.push(id);
      };
      for (const plugin of list) visit(plugin.manifest.id, []);

      for (const plugin of list) plugins.set(plugin.manifest.id, plugin);
      order = sorted;
      loaded = true;

      const host: HostContext = {
        services: trackedServices(services, (d) => loadDisposers.push(d)),
        events,
        log,
        env: deps.env ?? {},
      };
      // A host part that cannot load is a boot failure. A plugin that cannot load is switched off.
      for (const part of hostParts) await part.load?.(host);
      for (const id of order) {
        const plugin = plugins.get(id)!;
        try {
          await plugin.load?.({ ...host, log: log.child({ plugin: id }) });
        } catch (err) {
          loadErrors.set(id, errorMessage(err));
          log.error({ plugin: id, err: errorMessage(err) }, "plugin load failed");
        }
      }
    },

    manifests() {
      return [...plugins.values()].map((p) => p.manifest);
    },

    async openSpace(space) {
      assertUsable();
      if (spaces.has(space.id))
        throw new KernelError("space_already_open", `space "${space.id}" is already open`);
      const state: SpaceState = { space, host: null, slots: new Map(), tail: Promise.resolve() };
      spaces.set(space.id, state);
      try {
        await locked(state, async () => {
          const stored = new Map((await store.list(space)).map((s) => [s.pluginId, s]));
          for (const [id, plugin] of plugins) {
            const row = stored.get(id);
            const slot: Slot = {
              plugin,
              enabled: row ? row.enabled : (plugin.manifest.defaultEnabled ?? false),
              config: row ? row.config : {},
              scope: null,
            };
            state.slots.set(id, slot);
            // First sight of this plugin in this space: the default becomes the stored state.
            if (!row) await save(state, slot);
          }
          const host = buildScope(state, HOST_PLUGIN_ID, {});
          state.host = host;
          for (const part of hostParts) await part.enable?.(host.ctx);
          host.live = true;
          for (const id of order) {
            const slot = state.slots.get(id)!;
            if (slot.enabled) await startPlugin(state, slot);
          }
        });
      } catch (err) {
        await closeState(state);
        spaces.delete(space.id);
        throw err;
      }
    },

    async closeSpace(spaceId) {
      const state = stateOf(spaceId);
      await locked(state, () => closeState(state));
      spaces.delete(spaceId);
    },

    async enable(spaceId, pluginId) {
      assertUsable();
      const state = stateOf(spaceId);
      await locked(state, async () => {
        const slot = slotOf(state, pluginId);
        const off = (slot.plugin.manifest.requires ?? []).find((r) => !state.slots.get(r)?.enabled);
        if (off)
          throw new KernelError(
            "requirement_disabled",
            `plugin "${pluginId}" requires "${off}", which is switched off in this space`,
          );
        if (slot.enabled && slot.scope) return;
        if (!slot.enabled) {
          slot.enabled = true;
          await save(state, slot);
        }
        if (!(await startPlugin(state, slot))) return;
        events.emit("plugin.enabled", { spaceId, pluginId });
        await startDependents(state, pluginId);
      });
    },

    async disable(spaceId, pluginId) {
      assertUsable();
      const state = stateOf(spaceId);
      await locked(state, async () => {
        const slot = slotOf(state, pluginId);
        if (!slot.enabled) return;
        // Dependents first, the furthest one first.
        const targets = [...dependentsOf(pluginId).reverse(), pluginId]
          .map((id) => state.slots.get(id)!)
          .filter((s) => s.enabled);
        for (const target of targets) {
          await stopPlugin(target);
          target.enabled = false;
          delete target.error;
          await save(state, target);
          events.emit("plugin.disabled", { spaceId, pluginId: target.plugin.manifest.id });
        }
      });
    },

    async reconfigure(spaceId, pluginId, config) {
      assertUsable();
      const state = stateOf(spaceId);
      await locked(state, async () => {
        const slot = slotOf(state, pluginId);
        const checked = validatePluginConfig(slot.plugin.manifest.settings, config);
        if (!checked.ok) throw new PluginConfigError(pluginId, checked.issues);
        slot.config = checked.config;
        await save(state, slot);
        if (slot.enabled) {
          const running = dependentsOf(pluginId)
            .map((id) => state.slots.get(id)!)
            .filter((s) => s.scope);
          for (const dep of [...running].reverse()) await stopPlugin(dep);
          await stopPlugin(slot);
          await startPlugin(state, slot);
          await startDependents(state, pluginId);
        }
        events.emit("plugin.reconfigured", { spaceId, pluginId });
      });
    },

    status(spaceId) {
      const state = stateOf(spaceId);
      return [...state.slots.values()].map((slot): PluginStatus => ({
        pluginId: slot.plugin.manifest.id,
        enabled: slot.enabled,
        ...(slot.error ? { error: slot.error } : {}),
        ...(slot.health ? { health: slot.health } : {}),
        requiredBy: [],
        state: pluginState(slot),
      }));
    },

    async health(spaceId, pluginId) {
      const state = stateOf(spaceId);
      const slot = slotOf(state, pluginId);
      let health: PluginHealth;
      const loadError = loadErrors.get(pluginId);
      if (loadError) {
        health = { status: "unavailable", message: `load failed: ${loadError}` };
      } else if (!slot.plugin.health) {
        health = slot.error
          ? { status: "unavailable", message: slot.error }
          : { status: "ok", message: "" };
      } else {
        try {
          health = await withContext(state, slot, (ctx) => slot.plugin.health!(ctx));
        } catch (err) {
          health = { status: "unavailable", message: errorMessage(err) };
        }
      }
      slot.health = health;
      return health;
    },

    async action(spaceId, pluginId, actionId) {
      const state = stateOf(spaceId);
      const slot = slotOf(state, pluginId);
      const declared = (slot.plugin.manifest.settings?.actions ?? []).some(
        (a) => a.id === actionId,
      );
      if (!declared || !slot.plugin.action)
        throw new KernelError("unknown_action", `plugin "${pluginId}" has no action "${actionId}"`);
      try {
        return await withContext(state, slot, (ctx) => slot.plugin.action!(ctx, actionId));
      } catch (err) {
        return { ok: false, message: errorMessage(err) };
      }
    },

    registry(spaceId) {
      return registryFor(stateOf(spaceId));
    },

    async dispose() {
      if (disposed) return;
      for (const state of [...spaces.values()].reverse()) {
        await locked(state, () => closeState(state));
      }
      spaces.clear();
      while (loadDisposers.length > 0) {
        try {
          await loadDisposers.pop()!.dispose();
        } catch (err) {
          log.error({ err: errorMessage(err) }, "disposer failed");
        }
      }
      disposed = true;
    },
  };
  return kernel;
}
