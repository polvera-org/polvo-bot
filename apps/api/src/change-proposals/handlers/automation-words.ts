// What an automation proposal says in plain words: the lines the owner reads before the diff.
// Pure: the same two snapshots always give the same lines.
import { graphDiff } from "@polvo/automations";
import { CORE_CATALOG_SOURCE } from "@polvo/engine";
import { describeSchedule } from "@polvo/shared";
import type { AutomationGraph } from "@polvo/shared";

export interface AutomationSnapshot {
  name: string;
  description: string;
  enabled: boolean;
  dailyCapMicrousd: number | null;
  graph: AutomationGraph;
  /** Where a saved automation came from (a plugin, the core catalog); null for one made by hand. */
  sourcePlugin?: string | null;
}

const SCHEDULE = "core.schedule";

/** Said when the saved routine would be on with a schedule: it then runs as the owner. */
export const SCHEDULED_AS_OWNER = "Runs on a schedule as you, with your computer access";

/** The same test as `isOwnerRoutine` (engine runs/computer.ts), as far as a proposal can know it. */
export const runsOnSchedule = (
  s: Pick<AutomationSnapshot, "enabled" | "graph">,
  sourcePlugin: string | null,
): boolean =>
  s.enabled &&
  (sourcePlugin === null || sourcePlugin === CORE_CATALOG_SOURCE) &&
  s.graph.nodes.some((n) => n.type === SCHEDULE);

function scheduleOf(graph: AutomationGraph): string | null {
  const at = graph.nodes.find((n) => n.type === SCHEDULE)?.config.at;
  return typeof at === "string" && at.trim() ? describeSchedule(at) : null;
}

function capWords(cap: number | null): string {
  return cap === null ? "space default" : `$${(cap / 1_000_000).toFixed(2)}`;
}

function stepName(graph: AutomationGraph, id: string): string {
  const node = graph.nodes.find((n) => n.id === id);
  return `"${node?.label || node?.type || id}"`;
}

function settingLines(before: AutomationSnapshot | null, after: AutomationSnapshot): string[] {
  const lines: string[] = [];
  if (before === null) {
    lines.push(`New automation: "${after.name}"`);
    if (after.description) lines.push(`Description: ${after.description}`);
  } else {
    lines.push(`Change to "${before.name}"`);
    if (before.name !== after.name) lines.push(`Name: "${before.name}" → "${after.name}"`);
    if (before.description !== after.description)
      lines.push(after.description ? `Description: ${after.description}` : "Description removed");
  }
  const was = before ? scheduleOf(before.graph) : null;
  const now = scheduleOf(after.graph);
  if (was !== now)
    lines.push(
      was === null
        ? `Schedule: ${now}`
        : now === null
          ? `Schedule removed (was ${was})`
          : `Schedule: ${was} → ${now}`,
    );
  if (before === null ? after.enabled : before.enabled !== after.enabled)
    lines.push(after.enabled ? "Switch on" : "Switch off");
  if (runsOnSchedule(after, before?.sourcePlugin ?? null)) lines.push(SCHEDULED_AS_OWNER);
  if ((before?.dailyCapMicrousd ?? null) !== after.dailyCapMicrousd)
    lines.push(
      `Daily limit: ${capWords(before?.dailyCapMicrousd ?? null)} → ${capWords(after.dailyCapMicrousd)}`,
    );
  return lines;
}

/** `before` is null for a new automation. */
export function automationSummary(before: AutomationSnapshot | null, after: AutomationSnapshot) {
  const empty: AutomationGraph = { nodes: [], edges: [] };
  const was = before?.graph ?? empty;
  const diff = graphDiff(was, after.graph);
  const lines = settingLines(before, after);
  // In the order the owner wrote the steps, not the sorted order `graphDiff` answers in.
  const inOrder = (g: AutomationGraph, ids: string[]) =>
    g.nodes.map((n) => n.id).filter((id) => ids.includes(id));
  for (const id of inOrder(after.graph, diff.added)) lines.push(`Step added: ${stepName(after.graph, id)}`);
  for (const id of inOrder(was, diff.removed)) lines.push(`Step removed: ${stepName(was, id)}`);
  for (const id of inOrder(after.graph, diff.changed)) lines.push(`Step edited: ${stepName(after.graph, id)}`);
  return { lines, diff };
}
