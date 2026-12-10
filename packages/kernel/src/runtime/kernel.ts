// The plugin runtime (architecture section 2): loads the plugin objects it is handed, keeps one
// scope per (space, plugin), and answers registry lookups from the scopes that are live.
//
// Robustness (design K1–K8): every call into plugin code runs under `guard` (a deadline and an
// error boundary), failures land in the ledger behind `status`, a lifecycle lock is never held by
// a hung plugin, `health` and `action` drop results from a scope that changed under them, and a
// scope's services, events and jobs are scoped to its (space, plugin).
import { KernelError, PluginConfigError, errorMessage } from "../errors.js";
import { PLUGIN_DEADLINE_MS, PluginTimeout, guard, type PluginOp } from "../guard.js";
import type {
  Disposable,
  Kernel,
  KernelDeps,
  Registered,
  Registry,
  SpaceRef,
} from "../kernel.js";
import { validateManifest } from "../manifest.js";
import {
  HOST_PLUGIN_ID,
  type HostContext,
  type JobRegistrar,
  type Plugin,
  type PluginData,
  type PluginHealth,
  type Registrar,
  type SettingLock,
  type SpaceContext,
} from "../plugin.js";
import { checkBundle, type Bundle } from "../points/bundle.js";
import { CHANNEL_ID_RE, checkChannel, type Channel } from "../points/channel.js";
import { HARNESS_ID_RE, checkHarness, type Harness } from "../points/harness.js";
import { NODE_TYPE_RE, checkNode, type NodeType } from "../points/node.js";
import { TOOL_NAME_RE, checkTool, type ToolDef } from "../points/tool.js";
import { resolvePluginConfig, validatePluginConfig } from "../points/ui.js";
import type { PluginStatus } from "../types.js";
import { createEventBus, spaceEvents } from "./events.js";
import { createFailureLedger } from "./failures.js";
import { createJobScope, realJobClock, type InflightMap, type JobScope } from "./jobs.js";
import { scopedServices } from "./scoped-services.js";
import { createServices, trackedServices } from "./services.js";

export { validateManifest } from "../manifest.js";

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
  /** Null for a throwaway scope (`health` or `action` of a plugin that is off). */
  jobs: JobScope | null;
  ctx: SpaceContext;
}

type ScopeMap = "harnesses" | "tools" | "channels" | "nodeTypes";

interface Slot {
  plugin: Plugin;
  enabled: boolean;
  config: Record<string, unknown>;
  /** What the plugin keeps for itself (`SpaceContext.data`), as stored. Outlives every scope. */
  data: Record<string, unknown>;
  /** Serialises `data` writes, so they are stored in the order they were made. */
  dataTail: Promise<unknown>;
  scope: Scope | null;
  /** Bumped on every start and stop: a `health` or `action` result from an older scope is dropped. */
  gen: number;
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

const notAvailable = (what: string) => () => {
  throw new KernelError("not_implemented", `${what} is not available outside enable`);
};

/** A throwaway scope's registrar: `health` and `action` of a plugin that is off register nothing. */
const inertRegistrar: Registrar = {
  harness: notAvailable("register"),
  tool: notAvailable("register"),
  channel: notAvailable("register"),
  node: notAvailable("register"),
};
const inertJobs: JobRegistrar = { poller: notAvailable("jobs"), run: notAvailable("jobs") };

/** The host's own scope keeps nothing: its code has the database itself. */
const noData: PluginData = {
  get: () => undefined,
  set: () => Promise.reject(new KernelError("invalid_data", "the host keeps no plugin data")),
};

/** `PluginData` keys: short names. */
const DATA_KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
/** All of one plugin's data in one space, as JSON. */
const PLUGIN_DATA_MAX_BYTES = 64 * 1024;

/** The reason on every toggle of a plugin whose `settingLocks` failed. */
const UNCHECKED_LOCK = "Polvo could not check this switch, so it shows off. Try again in a moment.";

/** A stored `data` column as the kernel uses it: a plain object, or nothing. */
const storedData = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? { ...(v as Record<string, unknown>) }
    : {};

const seconds = (ms: number) => (ms >= 1000 ? `${Math.round(ms / 100) / 10} s` : `${ms} ms`);

/** "enable timed out after 15 s", or the plugin's own message. */
const failureText = (op: PluginOp, err: unknown): string =>
  err instanceof PluginTimeout ? `${op} timed out after ${seconds(err.ms)}` : errorMessage(err);

export function createKernel(deps: KernelDeps): Kernel {
  const { store, log } = deps;
  const hostParts = deps.host ?? [];
  const services = createServices();
  const events = createEventBus(log);
  const ledger = createFailureLedger({ log });
  const clock = deps.jobClock ?? realJobClock;
  const inflight: InflightMap = new Map();
  const strict = deps.strictPlugins ?? false;
  const deadline = (op: PluginOp): number | undefined =>
    deps.deadlines?.[op] ?? PLUGIN_DEADLINE_MS[op] ?? undefined;
  const guardOpts = (op: PluginOp) => {
    const ms = deadline(op);
    return ms === undefined ? {} : { ms };
  };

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
    state.tail = next.catch(() => undefined); // ignore: the caller awaits `next` and sees the failure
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

  /** `SpaceContext.data` of one (space, plugin): reads the slot, writes through the store. */
  function dataOf(state: SpaceState, slot: Slot): PluginData {
    const pluginId = slot.plugin.manifest.id;
    const bad = (why: string) => new KernelError("invalid_data", `plugin "${pluginId}": ${why}`);
    return {
      get(key) {
        const v = slot.data[key];
        return v === undefined ? undefined : structuredClone(v);
      },
      set(key, value) {
        const write = async () => {
          if (typeof key !== "string" || !DATA_KEY_RE.test(key))
            throw bad(`invalid data key ${JSON.stringify(key)}`);
          const next = { ...slot.data };
          if (value === undefined) delete next[key];
          else {
            let json: string | undefined;
            try {
              json = JSON.stringify(value);
            } catch {
              // ignore: not serializable; refused just below as not JSON
              json = undefined;
            }
            if (json === undefined) throw bad(`the value of "${key}" is not JSON`);
            next[key] = JSON.parse(json) as unknown;
          }
          if (new TextEncoder().encode(JSON.stringify(next)).length > PLUGIN_DATA_MAX_BYTES)
            throw bad(`data over ${PLUGIN_DATA_MAX_BYTES} bytes`);
          await store.saveData(state.space, pluginId, next);
          slot.data = next;
        };
        const done = slot.dataTail.then(write, write);
        slot.dataTail = done.catch(() => undefined); // ignore: the caller awaits `done` and sees the failure
        return done;
      },
    };
  }

  const save = (state: SpaceState, slot: Slot) =>
    store.save(state.space, {
      pluginId: slot.plugin.manifest.id,
      enabled: slot.enabled,
      config: slot.config,
    });

  // --- names ---------------------------------------------------------------------------------

  /** The loaded plugin whose namespace a tool name or node type falls in (the longest match). */
  function namespaceOf(kind: "tool" | "node", name: string): string | null {
    if (kind === "node") {
      const ns = name.slice(0, name.indexOf("."));
      return ns === HOST_PLUGIN_ID || plugins.has(ns) ? ns : null;
    }
    let best: string | null = null;
    for (const id of plugins.keys()) {
      const prefix = `${id.replaceAll("-", "_")}_`;
      if (name.startsWith(prefix) && (!best || id.length > best.length)) best = id;
    }
    return best;
  }

  const warnedNames = new Set<string>();
  /** H-08: a plugin may not register in another plugin's (or the host's) namespace. */
  function prefixProblem(pluginId: string, kind: "tool" | "node", name: string): string | null {
    if (pluginId === HOST_PLUGIN_ID) return null;
    const owner = namespaceOf(kind, name);
    if (owner === pluginId) return null;
    const expected = kind === "tool" ? `${pluginId.replaceAll("-", "_")}_` : `${pluginId}.`;
    if (owner !== null)
      return `the name is in ${owner === HOST_PLUGIN_ID ? "the host's" : `plugin "${owner}"'s`} namespace; ${kind}s of "${pluginId}" start with "${expected}"`;
    if (!warnedNames.has(`${pluginId}:${name}`)) {
      warnedNames.add(`${pluginId}:${name}`);
      log.warn(
        { pluginId, name, kind, expected },
        "name does not start with the plugin's prefix (the conformance suite requires it)",
      );
    }
    return null;
  }

  // --- scopes --------------------------------------------------------------------------------

  function buildScope(
    state: SpaceState,
    pluginId: string,
    config: Record<string, unknown>,
    o: { throwaway?: boolean } = {},
  ): Scope {
    const { space } = state;
    const isHost = pluginId === HOST_PLUGIN_ID;
    const manifest = plugins.get(pluginId)?.manifest;
    const scopeLog = log.child({ pluginId, spaceId: space.id });
    const track = (d: Disposable) => {
      scope.disposers.push(d);
    };
    const closed = () =>
      new KernelError(
        "scope_disposed",
        `plugin "${pluginId}" is not enabled in space "${space.id}" any more`,
      );

    const add = <T>(
      kind: string,
      map: ScopeMap,
      id: string,
      value: T,
      pattern: RegExp,
      check: () => string[],
    ): Disposable => {
      if (scope.disposed) throw closed();
      if (typeof id !== "string" || !pattern.test(id))
        throw new KernelError("invalid_registration", `invalid ${kind} id ${JSON.stringify(id)}`);
      const problems = check();
      if (problems.length)
        throw new KernelError("invalid_registration", `${kind} "${id}": ${problems.join("; ")}`);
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
    const withPrefix = (kind: "tool" | "node", name: string, rest: () => string[]) => () => {
      const p = typeof name === "string" ? prefixProblem(pluginId, kind, name) : null;
      return p ? [p, ...rest()] : rest();
    };

    const register: Registrar = o.throwaway
      ? inertRegistrar
      : {
          harness: (h) => add("harness", "harnesses", h?.id, h, HARNESS_ID_RE, () => checkHarness(h)),
          tool: (t) =>
            add("tool", "tools", t?.name, t, TOOL_NAME_RE, withPrefix("tool", t?.name, () => checkTool(t))),
          channel: (c) => add("channel", "channels", c?.id, c, CHANNEL_ID_RE, () => checkChannel(c)),
          node: (n) =>
            add("node type", "nodeTypes", n?.type, n, NODE_TYPE_RE, withPrefix("node", n?.type, () => checkNode(n))),
        };

    const jobScope = o.throwaway
      ? null
      : createJobScope({
          spaceId: space.id,
          pluginId,
          clock,
          log: scopeLog,
          failures: ledger,
          inflight,
        });

    const scope: Scope = {
      pluginId,
      live: false,
      disposed: false,
      disposers: [],
      harnesses: new Map(),
      tools: new Map(),
      channels: new Map(),
      nodeTypes: new Map(),
      jobs: jobScope,
      ctx: {
        space,
        pluginId,
        config: Object.freeze({ ...config }),
        secrets: deps.secrets(space, pluginId),
        data: isHost ? noData : dataOf(state, state.slots.get(pluginId)!),
        // The host's own contributions are trusted: the process-wide services, unscoped.
        services: isHost
          ? trackedServices(services, track)
          : scopedServices(services, {
              space,
              pluginId,
              declared: manifest?.uses?.services,
              strict,
              log: scopeLog,
              toolEffect: (name) => registryFor(state).tool(name)?.value.effect,
            }),
        events: spaceEvents(events, space.id, {
          pluginId,
          track,
          failures: ledger,
          log,
          emits: isHost ? null : (manifest?.uses?.emits ?? []),
          ...(deps.deadlines?.event !== undefined ? { deadlineMs: deps.deadlines.event } : {}),
        }),
        log: scopeLog,
        register,
        jobs: jobScope?.jobs ?? inertJobs,
        locksChanged() {
          if (isHost || !scope.live || spaces.get(space.id) !== state) return;
          const slot = state.slots.get(pluginId);
          // settleLocks never throws; it takes the space lock itself.
          if (slot?.scope === scope) void settleLocks(state, slot);
        },
        onDispose(d) {
          if (scope.disposed) throw closed();
          track(toDisposable(d));
        },
      },
    };
    return scope;
  }

  /**
   * Jobs first (nothing may tick while the rest is torn down), then the disposers in reverse
   * registration order, each under the `dispose` deadline. A failing or hung disposer is logged
   * and recorded, and the rest still run.
   */
  async function disposeScope(scope: Scope, spaceId: string): Promise<void> {
    if (scope.disposed) return;
    scope.live = false;
    scope.disposed = true;
    const run = async (fn: () => void | Promise<void>) => {
      try {
        await guard(scope.pluginId, "dispose", fn, guardOpts("dispose"));
      } catch (err) {
        ledger.report(spaceId, scope.pluginId, "dispose", err);
        log.error(
          { pluginId: scope.pluginId, spaceId, err },
          "disposer failed",
        );
      }
    };
    if (scope.jobs) await run(() => scope.jobs!.dispose());
    while (scope.disposers.length > 0) {
      const d = scope.disposers.pop()!;
      await run(() => d.dispose());
    }
    scope.harnesses.clear();
    scope.tools.clear();
    scope.channels.clear();
    scope.nodeTypes.clear();
  }

  /**
   * Builds the scope and runs `enable` under its deadline. On failure or timeout nothing stays
   * registered, the error is recorded, and the lock is released: a hung `enable` cannot freeze
   * the space. What a timed-out `enable` registers later is refused (the scope is disposed).
   */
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
    slot.gen += 1;
    try {
      await guard(manifest.id, "enable", () => slot.plugin.enable?.(scope.ctx), guardOpts("enable"));
    } catch (err) {
      await disposeScope(scope, state.space.id);
      slot.error = failureText("enable", err);
      ledger.report(state.space.id, manifest.id, "enable", err);
      log.error(
        { pluginId: manifest.id, spaceId: state.space.id, err },
        "plugin enable failed",
      );
      return false;
    }
    scope.live = true;
    slot.scope = scope;
    delete slot.error;
    return true;
  }

  async function stopPlugin(state: SpaceState, slot: Slot): Promise<void> {
    const scope = slot.scope;
    slot.scope = null;
    slot.gen += 1;
    if (scope) await disposeScope(scope, state.space.id);
  }

  /** Starts enabled plugins that were waiting on `pluginId`. */
  async function startDependents(state: SpaceState, pluginId: string): Promise<void> {
    for (const id of dependentsOf(pluginId)) {
      const dep = state.slots.get(id)!;
      if (dep.enabled && !dep.scope) await startPlugin(state, dep);
    }
  }

  /**
   * Runs `health` or `action` under its deadline, on the live context or a throwaway one for a
   * plugin that is off. `stale` is true when the plugin was started or stopped meanwhile.
   */
  async function withContext<T>(
    state: SpaceState,
    slot: Slot,
    op: "health" | "action" | "settings.locks",
    fn: (ctx: SpaceContext) => Promise<T>,
  ): Promise<{ value: T; stale: boolean }> {
    const gen = slot.gen;
    const { manifest } = slot.plugin;
    if (slot.scope?.live) {
      const ctx = slot.scope.ctx;
      const value = await guard(manifest.id, op, () => fn(ctx), guardOpts(op));
      return { value, stale: slot.gen !== gen };
    }
    const scope = buildScope(
      state,
      manifest.id,
      resolvePluginConfig(manifest.settings, slot.config),
      { throwaway: true },
    );
    try {
      const value = await guard(manifest.id, op, () => fn(scope.ctx), guardOpts(op));
      return { value, stale: slot.gen !== gen };
    } finally {
      await disposeScope(scope, state.space.id);
    }
  }

  async function closeState(state: SpaceState): Promise<void> {
    for (const id of [...order].reverse()) await stopPlugin(state, state.slots.get(id)!);
    if (state.host) await disposeScope(state.host, state.space.id);
    state.host = null;
  }

  /** The one-word state the plugins page shows. */
  function stateOfSlot(spaceId: string, slot: Slot): PluginStatus["state"] {
    if (!slot.enabled) return "off";
    if (slot.error || !slot.scope || slot.health?.status === "unavailable") return "error";
    if (slot.health?.status === "degraded") return "degraded";
    if (ledger.of(spaceId, slot.plugin.manifest.id)?.degradedSince) return "degraded";
    return "ok";
  }

  // --- setting locks -------------------------------------------------------------------------

  /**
   * The plugin's locks that hold now (`Plugin.settingLocks`). A failure is recorded and locks
   * every toggle with a lock that is not final: a switch the plugin could not vouch for never
   * shows on, and the stored value is kept for when the plugin answers again.
   */
  async function locksOf(state: SpaceState, slot: Slot): Promise<Record<string, SettingLock>> {
    const { plugin } = slot;
    if (!plugin.settingLocks || loadErrors.has(plugin.manifest.id)) return {};
    const toggles = (plugin.manifest.settings?.fields ?? [])
      .filter((f) => f.kind === "toggle")
      .map((f) => f.key);
    try {
      const r = await withContext(state, slot, "settings.locks", (ctx) =>
        Promise.resolve(plugin.settingLocks!(ctx)),
      );
      const out: Record<string, SettingLock> = {};
      const known = new Set(toggles);
      for (const [key, lock] of Object.entries(r.value ?? {}))
        if (known.has(key) && lock && typeof lock.reason === "string")
          out[key] = { reason: lock.reason, final: lock.final === true };
      return out;
    } catch (err) {
      ledger.report(state.space.id, plugin.manifest.id, "settings.locks", err);
      log.warn(
        { pluginId: plugin.manifest.id, spaceId: state.space.id, err },
        "setting locks failed: every toggle of the plugin shows off",
      );
      return Object.fromEntries(
        toggles.map((key): [string, SettingLock] => [key, { reason: UNCHECKED_LOCK, final: false }]),
      );
    }
  }

  /** Stores settings and restarts the scope (and what requires it) when the plugin is on. Under the lock. */
  async function applyConfig(state: SpaceState, slot: Slot, config: Record<string, unknown>) {
    const pluginId = slot.plugin.manifest.id;
    slot.config = config;
    await save(state, slot);
    if (slot.enabled) {
      const running = dependentsOf(pluginId)
        .map((id) => state.slots.get(id)!)
        .filter((s) => s.scope);
      for (const dep of [...running].reverse()) await stopPlugin(state, dep);
      await stopPlugin(state, slot);
      await startPlugin(state, slot);
      await startDependents(state, pluginId);
    }
    events.emit("plugin.reconfigured", { spaceId: state.space.id, pluginId });
  }

  /**
   * After a `health` or an `action`: a stored "on" whose lock is final is switched off and saved,
   * so the setting never says on while the plugin cannot do it. Never throws.
   */
  async function settleLocks(state: SpaceState, slot: Slot): Promise<void> {
    const finalOn = (locks: Record<string, SettingLock>) =>
      Object.entries(locks)
        .filter(([key, lock]) => lock.final && slot.config[key] === true)
        .map(([key]) => key);
    try {
      // A first look outside the lock, so a check with nothing to switch off never waits on it.
      if (!finalOn(await locksOf(state, slot)).length || spaces.get(state.space.id) !== state)
        return;
      await locked(state, async () => {
        // Read again under the lock: a save queued ahead of this one may have cleared the lock.
        if (spaces.get(state.space.id) !== state) return;
        const off = finalOn(await locksOf(state, slot));
        if (!off.length) return;
        const next = { ...slot.config };
        for (const key of off) next[key] = false;
        log.info(
          { pluginId: slot.plugin.manifest.id, spaceId: state.space.id, keys: off },
          "setting switched off: the plugin says it cannot be on",
        );
        await applyConfig(state, slot, next);
      });
    } catch (err) {
      log.error(
        { pluginId: slot.plugin.manifest.id, spaceId: state.space.id, err },
        "could not switch a locked setting off",
      );
    }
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
    failures: ledger,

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
      // A host part that cannot load is a boot failure. A plugin that cannot load (or hangs past
      // its deadline) is switched off, and boot goes on.
      for (const part of hostParts) await part.load?.(host);
      for (const id of order) {
        const plugin = plugins.get(id)!;
        if (!plugin.load) continue;
        try {
          await guard(
            id,
            "load",
            () => plugin.load!({ ...host, log: log.child({ pluginId: id }) }),
            guardOpts("load"),
          );
        } catch (err) {
          loadErrors.set(id, failureText("load", err));
          log.error({ pluginId: id, err }, "plugin load failed");
        }
      }
    },

    manifests() {
      return [...plugins.values()].map((p) => p.manifest);
    },

    facts(pluginId) {
      return plugins.get(pluginId)?.facts;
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
              data: storedData(row?.data),
              dataTail: Promise.resolve(),
              scope: null,
              gen: 0,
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
      ledger.clear(spaceId);
    },

    async enable(spaceId, pluginId, o = {}) {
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
        events.emit("plugin.enabled", { spaceId, pluginId, ...(o.by ? { by: { ...o.by } } : {}) });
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
          await stopPlugin(state, target);
          target.enabled = false;
          delete target.error;
          delete target.health;
          ledger.clear(spaceId, target.plugin.manifest.id);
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
        // A locked toggle cannot be switched on. One already on stays while its lock is not final.
        const locks = await locksOf(state, slot);
        const refused = Object.entries(locks)
          .filter(([key, lock]) => checked.config[key] === true && (lock.final || slot.config[key] !== true))
          .map(([key, lock]) => ({ key, message: lock.reason }));
        if (refused.length) throw new PluginConfigError(pluginId, refused);
        await applyConfig(state, slot, checked.config);
      });
    },

    status(spaceId) {
      const state = stateOf(spaceId);
      return [...state.slots.values()].map((slot): PluginStatus => {
        const id = slot.plugin.manifest.id;
        const failures = slot.enabled ? ledger.of(spaceId, id) : undefined;
        const jobs = slot.scope?.jobs?.status();
        return {
          pluginId: id,
          enabled: slot.enabled,
          ...(slot.error ? { error: slot.error } : {}),
          ...(slot.health ? { health: slot.health } : {}),
          requiredBy: [],
          state: stateOfSlot(spaceId, slot),
          ...(failures ? { failures } : {}),
          ...(jobs && jobs.length ? { jobs } : {}),
        };
      });
    },

    async health(spaceId, pluginId) {
      const state = stateOf(spaceId);
      const slot = slotOf(state, pluginId);
      let health: PluginHealth;
      let stale = false;
      const loadError = loadErrors.get(pluginId);
      if (loadError) {
        health = { status: "unavailable", message: `load failed: ${loadError}` };
      } else if (!slot.plugin.health) {
        health = slot.error
          ? { status: "unavailable", message: slot.error }
          : { status: "ok", message: "" };
      } else {
        const gen = slot.gen;
        try {
          const r = await withContext(state, slot, "health", (ctx) => slot.plugin.health!(ctx));
          health = r.value;
          stale = r.stale;
          ledger.ok(spaceId, pluginId, "health");
        } catch (err) {
          health = { status: "unavailable", message: failureText("health", err) };
          stale = slot.gen !== gen;
          if (!stale) ledger.report(spaceId, pluginId, "health", err);
        }
      }
      // A result from a scope that was replaced meanwhile describes nothing that exists now.
      if (!stale && spaces.get(spaceId) === state) slot.health = health;
      // A probe may have learnt that a setting cannot be on (another CLI version, say).
      await settleLocks(state, slot);
      return health;
    },

    async settingLocks(spaceId, pluginId) {
      const state = stateOf(spaceId);
      const locks = await locksOf(state, slotOf(state, pluginId));
      return Object.fromEntries(Object.entries(locks).map(([key, lock]) => [key, lock.reason]));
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
        const r = await withContext(state, slot, "action", (ctx) =>
          slot.plugin.action!(ctx, actionId),
        );
        if (r.stale)
          return {
            ok: false,
            message: "The plugin restarted while this ran (its settings changed). Try again.",
          };
        if (
          !r.value ||
          typeof r.value.ok !== "boolean" ||
          typeof r.value.message !== "string"
        )
          return { ok: false, message: "The plugin gave no answer." };
        return r.value;
      } catch (err) {
        ledger.report(spaceId, pluginId, "action", err);
        return { ok: false, message: failureText("action", err) };
      } finally {
        // A button may have changed what the plugin knows (a check that failed, say).
        await settleLocks(state, slot);
      }
    },

    registry(spaceId) {
      return registryFor(stateOf(spaceId));
    },

    diagnostics() {
      let scopes = 0;
      let registrations = 0;
      let jobs = inflight.size;
      for (const state of spaces.values())
        for (const s of scopesOf(state)) {
          if (!s.live) continue;
          scopes += 1;
          registrations += s.harnesses.size + s.tools.size + s.channels.size + s.nodeTypes.size;
          jobs += s.jobs?.status().length ?? 0;
        }
      return { listeners: events.listenerCount(), scopes, registrations, jobs };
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
          log.error({ err }, "disposer failed");
        }
      }
      disposed = true;
    },
  };
  return kernel;
}
