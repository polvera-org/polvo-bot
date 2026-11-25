// The kernel's plugin state store, over the space's `plugin_state` table.
import { listPluginStates, savePluginData, savePluginState } from "@polvo/db";
import type { PluginStateStore } from "@polvo/kernel";

/** The kernel's plugin state (settings and each plugin's own data) in the space's `plugin_state` table. */
export const dbPluginStore: PluginStateStore = {
  async list(space) {
    const rows = await listPluginStates(space);
    return rows.map((r) => ({
      pluginId: r.pluginId,
      enabled: r.enabled,
      config: (r.config as Record<string, unknown>) ?? {},
      data: (r.data as Record<string, unknown>) ?? {},
    }));
  },
  async save(space, s) {
    await savePluginState(space, s);
  },
  async saveData(space, pluginId, data) {
    await savePluginData(space, pluginId, data);
  },
};
