// A kernel with everything it needs faked, so a plugin's tests start from one call.
import { randomUUID } from "node:crypto";

import type {
  JobClock,
  Kernel,
  KernelDeps,
  PluginStateStore,
  Registry,
  SpaceRef,
  StoredPluginState,
} from "../kernel.js";
import type { HostContribution, Plugin } from "../plugin.js";
import type { SecretValue } from "../points/secrets.js";
import { createKernel } from "../runtime/kernel.js";
import { createFakeSecrets, type FakeSecrets } from "./fake-secrets.js";
import { createFakeServices, type FakeServices } from "./fake-services.js";
import { createMemoryLogger, type MemoryLogger } from "./logger.js";

/** A SpaceRef with a fresh id. */
export function testSpace(over: Partial<SpaceRef> = {}): SpaceRef {
  const id = over.id ?? randomUUID();
  return {
    id,
    schemaName: `space_${id.replaceAll("-", "").slice(0, 12)}`,
    slug: `space-${id.slice(0, 8)}`,
    timezone: "UTC",
    ...over,
  };
}

export interface MemoryPluginStateStore extends PluginStateStore {
  /** Stored rows by space id. */
  rows: Map<string, StoredPluginState[]>;
  /** Every save, in order. */
  saves: { spaceId: string; state: StoredPluginState }[];
  /** Every `saveData`, in order. */
  dataSaves: { spaceId: string; pluginId: string; data: Record<string, unknown> }[];
  /** Makes the next `saveData` calls reject with this error (null: store again). */
  failDataWith: Error | null;
}

export function createMemoryPluginStateStore(
  initial: Record<string, StoredPluginState[]> = {},
): MemoryPluginStateStore {
  const rows = new Map(Object.entries(initial).map(([k, v]) => [k, v.map((s) => ({ ...s }))]));
  const saves: MemoryPluginStateStore["saves"] = [];
  const dataSaves: MemoryPluginStateStore["dataSaves"] = [];
  const put = (
    spaceId: string,
    pluginId: string,
    change: (row: StoredPluginState) => StoredPluginState,
  ) => {
    const list = rows.get(spaceId) ?? [];
    const row = list.find((s) => s.pluginId === pluginId) ?? {
      pluginId,
      enabled: false,
      config: {},
    };
    rows.set(spaceId, [...list.filter((s) => s.pluginId !== pluginId), change(row)]);
  };
  const store: MemoryPluginStateStore = {
    rows,
    saves,
    dataSaves,
    failDataWith: null,
    list: (space) => Promise.resolve((rows.get(space.id) ?? []).map((s) => structuredClone(s))),
    save(space, state) {
      put(space.id, state.pluginId, (row) => ({ ...row, ...state, data: row.data }));
      saves.push({ spaceId: space.id, state: { ...state } });
      return Promise.resolve();
    },
    saveData(space, pluginId, data) {
      if (store.failDataWith) return Promise.reject(store.failDataWith);
      put(space.id, pluginId, (row) => ({ ...row, data: structuredClone(data) }));
      dataSaves.push({ spaceId: space.id, pluginId, data: structuredClone(data) });
      return Promise.resolve();
    },
  };
  return store;
}

export interface TestHostOptions {
  plugins: Plugin[];
  /** Host contributions, registered as plugin `core`. */
  host?: HostContribution[];
  /** Stored settings by plugin id. */
  config?: Record<string, Record<string, unknown>>;
  /** What each plugin kept for itself (`SpaceContext.data`), by plugin id. */
  data?: Record<string, Record<string, unknown>>;
  /** Secret settings by plugin id, then slot. */
  secrets?: Record<string, Record<string, SecretValue | string>>;
  /** Which plugins are switched on. `all` (default), `defaults` (each manifest's `defaultEnabled`), or ids. */
  enable?: "all" | "defaults" | string[];
  space?: Partial<SpaceRef>;
  env?: Record<string, string | undefined>;
  /** Short deadlines for hang tests. */
  deadlines?: KernelDeps["deadlines"];
  /** A fake clock for `ctx.jobs` (see `createFakeJobClock`). */
  jobClock?: JobClock;
  /** Refuse undeclared services instead of auditing them. */
  strictPlugins?: boolean;
}

export interface TestHost {
  kernel: Kernel;
  space: SpaceRef;
  /** The registry of `space`. */
  registry: Registry;
  /** In-memory `Runs`, `Tools`, `Approvals`, ... already provided on `kernel.services`. */
  fakes: FakeServices;
  log: MemoryLogger;
  store: MemoryPluginStateStore;
  /** The fake secrets of one plugin in `space`. */
  secrets(pluginId: string): FakeSecrets;
  /** Opens another space with the same stored settings. */
  openSpace(over?: Partial<SpaceRef>): Promise<SpaceRef>;
  dispose(): Promise<void>;
}

/**
 * Loads the plugins into a real kernel with a memory store, fake secrets and fake services, opens
 * one space and enables the plugins in it.
 */
export async function createTestHost(o: TestHostOptions): Promise<TestHost> {
  const log = createMemoryLogger();
  const store = createMemoryPluginStateStore();
  const secretStores = new Map<string, FakeSecrets>();
  const secretsFor = (spaceId: string, pluginId: string): FakeSecrets => {
    const k = `${spaceId}:${pluginId}`;
    let s = secretStores.get(k);
    if (!s) secretStores.set(k, (s = createFakeSecrets(o.secrets?.[pluginId] ?? {})));
    return s;
  };
  const kernel = createKernel({
    store,
    log,
    secrets: (space, pluginId) => secretsFor(space.id, pluginId),
    ...(o.host ? { host: o.host } : {}),
    ...(o.env ? { env: o.env } : {}),
    ...(o.deadlines ? { deadlines: o.deadlines } : {}),
    ...(o.jobClock ? { jobClock: o.jobClock } : {}),
    ...(o.strictPlugins !== undefined ? { strictPlugins: o.strictPlugins } : {}),
  });
  const fakes = createFakeServices({ into: kernel.services, events: kernel.events });
  await kernel.load(o.plugins);

  const seed = (space: SpaceRef) => {
    const mode = o.enable ?? "all";
    store.rows.set(
      space.id,
      o.plugins.map((p) => ({
        pluginId: p.manifest.id,
        enabled:
          mode === "all"
            ? true
            : mode === "defaults"
              ? (p.manifest.defaultEnabled ?? false)
              : mode.includes(p.manifest.id),
        config: { ...(o.config?.[p.manifest.id] ?? {}) },
        ...(o.data?.[p.manifest.id] ? { data: structuredClone(o.data[p.manifest.id]) } : {}),
      })),
    );
  };
  const openSpace = async (over: Partial<SpaceRef> = {}) => {
    const space = testSpace(over);
    seed(space);
    await kernel.openSpace(space);
    return space;
  };
  const space = await openSpace(o.space);

  return {
    kernel,
    space,
    registry: kernel.registry(space.id),
    fakes,
    log,
    store,
    secrets: (pluginId) => secretsFor(space.id, pluginId),
    openSpace,
    dispose: () => kernel.dispose(),
  };
}
