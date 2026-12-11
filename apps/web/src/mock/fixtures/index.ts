import { changeProposals } from "./changeProposals";
import { CHANGE_PROPOSALS } from "../domains/changeProposals";
import { PROMPT_VERSIONS } from "../domains/promptVersions";
import { promptVersions } from "./promptVersions";
import type { Seed } from "../store";
import { T, type InstallRow } from "../types";
import { agents } from "./agents";
import { automationRuns, automations } from "./automations";
import { chat } from "./chat";
import { ORCH } from "../domains/orchestration";
import { marketInstalls } from "./market";
import { OFFICE } from "../domains/office";
import { office } from "./office";
import { orchestration } from "./orchestration";
import { PROPOSALS } from "../domains/proposals";
import { proposals } from "./proposals";
import { pages } from "./pages";
import { pluginStates } from "./plugins";
import { budgets, credentials, workspaces } from "./settings";
import { skills } from "./skills";
import { spaces } from "./spaces";
import { edges } from "./team";
import { threads } from "./threads";
import { MEMORY } from "../domains/memory";
import { memory } from "./memory";
import { WORK } from "../domains/work";
import { runEgress, work, workLoopGoals } from "./work";

/**
 * Every table, freshly built (timestamps relative to now).
 *
 * A table a domain invents later needs no line here: `ctx.db.table("name")` creates it empty on
 * first use, and a handler can fill it lazily the first time it is read (see `ensureThreads` in
 * `domains/threads.ts`). Only data that must exist before the first request is seeded.
 */
export function seed(): Seed {
  const c = chat();
  // Many chats per agent, a lead and its children: adds its sessions to `c` (see the file).
  const o = orchestration(c);
  const a = agents();
  const autos = automations();
  // Sets `memory` on the runs that changed their agent's memory.
  const mem = memory(c.runs);
  // The demo starts set up and signed in (see `domains/auth.ts`).
  const install: InstallRow = { id: "install", setupDone: true, signedIn: true };
  return {
    [T.spaces]: spaces(),
    [T.install]: [install],
    [T.agents]: a,
    [T.skills]: skills(),
    [T.workspaces]: workspaces(),
    [T.credentials]: credentials(),
    [T.budgets]: budgets(),
    [T.edges]: edges(),
    [T.automations]: autos,
    [T.automationRuns]: automationRuns(),
    [T.pages]: pages(),
    [T.threads]: [...threads(a, autos, c.sessions), ...o.threads],
    [ORCH.children]: o.children,
    [ORCH.reviews]: o.reviews,
    [ORCH.notes]: o.notes,
    [ORCH.capacity]: o.capacity,
    [PROPOSALS]: proposals(),
    [CHANGE_PROPOSALS]: changeProposals(),
    [PROMPT_VERSIONS]: promptVersions(),
    [WORK.sessions]: work(o.threads, o.children),
    [WORK.egress]: runEgress(c.runs, o.threads),
    [WORK.goals]: workLoopGoals(),
    [OFFICE]: office(),
    [MEMORY.runs]: mem.runs,
    [MEMORY.folders]: mem.folders,
    [T.sessions]: c.sessions,
    [T.messages]: c.messages,
    [T.runs]: c.runs,
    [T.events]: c.events,
    [T.diffs]: c.diffs,
    [T.pluginStates]: pluginStates(),
    [T.marketInstalls]: marketInstalls(),
    [T.playback]: c.playback,
  };
}

export { OWNER } from "./ids";
