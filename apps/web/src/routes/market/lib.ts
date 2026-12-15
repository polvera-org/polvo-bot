import { formatMoney } from "@polvo/ui";

import type {
  MarketAddItem,
  MarketEntry,
  MarketKind,
  MarketRemoval,
  MarketTraits,
} from "../../api";

/** The three groups on the shelf, in order. */
export const KINDS: MarketKind[] = ["agent", "skill", "automation"];

/** Plural headings and counts: "Routines" is the owner's word for an automation that reports in. */
export const KIND_PLURAL: Record<MarketKind, string> = {
  agent: "Agents",
  skill: "Skills",
  automation: "Routines",
};
export const KIND_ONE: Record<MarketKind, string> = {
  agent: "agent",
  skill: "skill",
  automation: "routine",
};

/** The group needs 10 or more entries before a search box earns its place. */
export const SEARCH_FROM = 10;

/** The marketplace's section on the Plugins page: its anchor, and where a link to it scrolls. */
export const CATALOG_ID = "marketplace";

/** Which group of the shelf `?show=` opens: the owner's words in the address, not the API's. */
export const SHOW_OF: Record<MarketKind, string> = {
  agent: "agents",
  skill: "skills",
  automation: "routines",
};

/**
 * The marketplace lives on the Plugins page, under Installed: a link to it opens one group of
 * the shelf (`?show=`) and the page scrolls down to it.
 */
export const catalogPath = (kind: MarketKind = "agent"): string => `/plugins?show=${SHOW_OF[kind]}`;

/**
 * `/plugins/catalog/core/juno`: the id is a bundle key with a slash, so the listing path uses a
 * splat. Old `/market` and `/market/*` links redirect here (`index.tsx`).
 */
export const listingPath = (id: string): string => `/plugins/catalog/${id}`;

/** The id out of the splat (which may arrive percent-encoded). */
export function idFromSplat(splat: string | undefined): string {
  const raw = splat ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Where to open the thing once it is in the space. */
export function recordPath(kind: MarketKind, id: string): string {
  return kind === "agent"
    ? `/agents/${id}`
    : kind === "skill"
      ? `/skills/${id}`
      : `/automations/${id}`;
}

/** What shows on a shelf row, in one word. */
export type EntryState = "new" | "added" | "edited" | "update" | "blocked";

/** The plugin that is off and has to be on first (and will not bring the entry by itself). */
export function blockedBy(e: MarketEntry): string | null {
  const need = e.needs.find((n) => !n.enabled);
  return need ? need.name : null;
}

export function stateOf(e: MarketEntry): EntryState {
  if (e.installed) return e.updateAvailable ? "update" : e.edited ? "edited" : "added";
  return blockedBy(e) ? "blocked" : "new";
}

/** Plain words for the shelf row's mark. */
export const STATE_WORDS: Record<Exclude<EntryState, "new" | "blocked">, string> = {
  added: "Added",
  edited: "Added, you changed it",
  update: "Newer version",
};

const ROLE: Record<string, string> = {
  builder: "Builds things",
  researcher: "Looks things up",
  writer: "Writes",
  reviewer: "Checks work",
  operator: "Keeps things moving",
  planner: "Plans the work",
};
const TONE: Record<string, string> = { plain: "Plain-spoken", warm: "Warm", terse: "Brief" };
const AUTONOMY: Record<string, string> = {
  "ask-first": "Asks first",
  "act-and-report": "Gets on with it, then reports",
};
const DETAIL: Record<string, string> = { short: "Short answers", thorough: "Thorough" };

/** The chips that say how an agent behaves. */
export function traitChips(t: MarketTraits | null): string[] {
  if (!t) return [];
  return [
    ROLE[t.role] ?? t.role,
    TONE[t.tone] ?? t.tone,
    AUTONOMY[t.autonomy] ?? t.autonomy,
    DETAIL[t.detail] ?? t.detail,
  ];
}

const usd = (microusd: number) => formatMoney(String(microusd / 1_000_000), "USD");

/** "About $1 for one task and $10 a week, unless you set other limits." */
export function limitsLine(e: MarketEntry): string | null {
  if (!e.suggested) return null;
  return `Suggested limits: ${usd(e.suggested.runCapMicrousd)} for one task and ${usd(e.suggested.weeklyCapMicrousd)} a week. You can change them.`;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "this agent, and 3 skills it uses (1 you already have)" — the sentence above the exact list. */
export function addsSummary(e: MarketEntry): string {
  const rest = e.adds.filter((a) => a.entryId !== e.id);
  const lead =
    e.kind === "agent"
      ? "This agent"
      : e.kind === "skill"
        ? "This skill"
        : "This routine, switched off until you turn it on";
  const parts: string[] = [];
  for (const kind of ["agent", "skill"] as const) {
    const of = rest.filter((a) => a.kind === kind);
    if (of.length === 0) continue;
    const had = of.filter((a) => a.inSpace).length;
    const tail =
      had === 0
        ? ""
        : had === of.length
          ? of.length === 1
            ? ", which you already have"
            : ", all of which you already have"
          : `, ${had === 1 ? "one" : String(had)} of which you already have`;
    parts.push(`${count(of.length, kind)}${tail}`);
  }
  return parts.length === 0 ? `${lead}.` : `${lead}, and ${parts.join(" and ")}.`;
}

/** Items adding would create (not the ones already in the space). */
export const newItems = (e: MarketEntry): MarketAddItem[] => e.adds.filter((a) => !a.inSpace);

/** "A, B and C". */
export function sentence(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1] ?? ""}`;
}

export function removalLines(r: MarketRemoval): { goes: string[]; stays: string[] } {
  return { goes: r.goes, stays: r.stays };
}

/** Matches a search box: name, summary and tags, any case. */
export function matches(e: MarketEntry, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return [e.name, e.summary, e.pitch, ...e.tags].some((x) => x.toLowerCase().includes(s));
}

/** The steps of a routine in the order they run: from the trigger, following the lines. */
export function orderedSteps<N extends { id: string }>(
  nodes: readonly N[],
  edges: readonly { source: string; target: string }[],
): N[] {
  const targets = new Set(edges.map((e) => e.target));
  const first = nodes.filter((n) => !targets.has(n.id));
  const out: N[] = [];
  const seen = new Set<string>();
  const walk = (n: N) => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    out.push(n);
    for (const e of edges.filter((x) => x.source === n.id)) {
      const next = nodes.find((x) => x.id === e.target);
      if (next) walk(next);
    }
  };
  first.forEach(walk);
  nodes.forEach(walk);
  return out;
}

/**
 * A skill or an agent's instructions as the page shows them. The screen already has its one `h1`
 * (the name), so a leading "# Title" line is dropped and any other top-level heading drops to a
 * second-level one.
 */
export function docBody(text: string): string {
  const lines = text.replace(/^\s*# .*\n+/, "").split("\n");
  let fence = false;
  return lines
    .map((l) => {
      if (l.trimStart().startsWith("```")) fence = !fence;
      return !fence && /^# /.test(l) ? `#${l}` : l;
    })
    .join("\n");
}
