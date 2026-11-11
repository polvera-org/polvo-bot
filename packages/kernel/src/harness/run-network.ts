// What a host-side tool may ask about the run that called it (S-05). A tool that reaches the
// network from the API process (not from the run's sandbox) checks the run's own network setting
// here, so a run with network off cannot use the tool as a way out.
//
// It lives in `@polvo/kernel/harness`, beside the other run plumbing, so the engine can provide it
// without a change to the plugin-facing service list. Plugins read it with `services.maybe`.
import { serviceKey, type SpaceRef } from "../kernel.js";
import type { RunProfile } from "../services.js";

export interface RunNetworkService {
  /**
   * The network policy of a live run: `off` when its workspace (or scratch folder) has network
   * off. Null: no such live run in this space (a tool called outside a run, or a finished one).
   */
  network(space: SpaceRef, runId: string): "on" | "off" | null;
  /** The run's profile; null like `network`. */
  profile(space: SpaceRef, runId: string): RunProfile | null;
}

export const RunNetwork = serviceKey<RunNetworkService>("run-network");
