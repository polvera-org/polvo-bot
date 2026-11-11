// A `PluginFailures` sink that records what it is told, for tests of code that reports failures.
import { errorMessage } from "../errors.js";
import type { PluginFailureSink, PluginOp } from "../guard.js";

export interface FakePluginFailures extends PluginFailureSink {
  events: {
    kind: "report" | "ok";
    spaceId: string;
    pluginId: string;
    op: PluginOp;
    /** `report` only. */
    message?: string;
  }[];
}

export function createFakePluginFailures(): FakePluginFailures {
  const events: FakePluginFailures["events"] = [];
  return {
    events,
    report(spaceId, pluginId, op, error) {
      if (pluginId === "core") return;
      events.push({ kind: "report", spaceId, pluginId, op, message: errorMessage(error) });
    },
    ok(spaceId, pluginId, op) {
      if (pluginId === "core") return;
      events.push({ kind: "ok", spaceId, pluginId, op });
    },
  };
}
