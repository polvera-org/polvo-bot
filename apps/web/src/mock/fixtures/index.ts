import type { Seed } from "../store";
import { T } from "../types";
import { agents } from "./agents";
import { automationRuns, automations } from "./automations";
import { chat } from "./chat";
import { marketInstalls } from "./market";
import { pages } from "./pages";
import { pluginStates } from "./plugins";
import { credentials, workspaces } from "./settings";
import { skills } from "./skills";
import { spaces } from "./spaces";
import { edges } from "./team";

/** Every table, freshly built (timestamps relative to now). */
export function seed(): Seed {
  const c = chat();
  return {
    [T.spaces]: spaces(),
    [T.agents]: agents(),
    [T.skills]: skills(),
    [T.workspaces]: workspaces(),
    [T.credentials]: credentials(),
    [T.edges]: edges(),
    [T.automations]: automations(),
    [T.automationRuns]: automationRuns(),
    [T.pages]: pages(),
    [T.sessions]: c.sessions,
    [T.messages]: c.messages,
    [T.runs]: c.runs,
    [T.events]: c.events,
    [T.diffs]: c.diffs,
    [T.pluginStates]: pluginStates(),
    [T.marketInstalls]: marketInstalls(),
    [T.playback]: [],
  };
}

export { OWNER } from "./ids";
