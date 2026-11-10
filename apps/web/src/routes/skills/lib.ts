/** Pure helpers for the skills list and the skill page: no React, so they test without a browser. */
import type { Agent, MarketEntry, Skill } from "../../api";
import { skillTitle } from "../../lib/skills";

/** Who made the skill, in the owner's words. */
export type Origin = "yours" | "market" | "agent";

export function originOf(s: Pick<Skill, "isBundled" | "createdByKind">): Origin {
  if (s.isBundled) return "market";
  return s.createdByKind === "agent" ? "agent" : "yours";
}

export const ORIGIN_LABEL: Record<Origin, string> = {
  yours: "Written by you",
  agent: "Written by an agent",
  market: "From the marketplace",
};

/** Agents that have this skill, in the order the agents list gives them. */
export function usersOf(skillId: string, agents: readonly Agent[]): Agent[] {
  return agents.filter((a) => a.skills.includes(skillId));
}

/** "Use this when…" line trimmed for a row. Whole words, ends with an ellipsis. */
export function trimLine(text: string, max = 110): string {
  const t = text.trim().replace(/\s+/g, " ");
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,.;:-]+$/, "")}…`;
}

/** Search over name and line; empty query keeps everything. */
export function matchesSkill(s: Pick<Skill, "name" | "description">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  // The name as the owner reads it ("Fact check") and as it is stored ("fact-check").
  return `${skillTitle(s.name)} ${s.name} ${s.description}`
    .toLowerCase()
    .includes(q.replace(/\s+/g, " "));
}

/** More than this many skills and the list gets a search box. */
export const SEARCH_FROM = 8;

export interface Heading {
  level: number;
  text: string;
}

/** The `#` headings of a markdown page, skipping fenced code. Inline marks are removed. */
export function headingsOf(body: string): Heading[] {
  const out: Heading[] = [];
  let fence: string | null = null;
  for (const line of body.split("\n")) {
    const f = line.match(/^\s*(```+|~~~+)/);
    if (f) {
      if (fence === null) fence = f[1]![0]!;
      else if (f[1]![0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const m = line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (!m) continue;
    const text = m[2]!
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*_`~]/g, "")
      .trim();
    if (text) out.push({ level: m[1]!.length, text });
  }
  return out;
}

/** A page long enough to want a way around: several headings and a few screens of text. */
export function wantsOutline(body: string): boolean {
  return headingsOf(body).length >= 4 && body.length >= 1800;
}

/** `name-copy`, `name-copy-2`, … the first that no skill has, within the 64 letters a name may have. */
export function copyName(name: string, taken: ReadonlySet<string>): string {
  for (let i = 1; i < 100; i++) {
    const tail = i === 1 ? "-copy" : `-copy-${i}`;
    const candidate = `${name.slice(0, 64 - tail.length).replace(/-+$/, "")}${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${name.slice(0, 50)}-copy-${Date.now() % 100000}`;
}

/** Dotted versions compared number by number; anything that is not a number counts as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The marketplace listing a skill came from, if the catalogue has it. */
export function listingOf(skill: Skill, market: readonly MarketEntry[]): MarketEntry | null {
  if (!skill.isBundled) return null;
  return (
    market.find((e) => e.kind === "skill" && e.installedId === skill.id) ??
    market.find(
      (e) => e.kind === "skill" && (e.name === skill.name || e.name === skillTitle(skill.name)),
    ) ??
    null
  );
}

/** The listing, when the catalogue now has a newer version than the one the owner installed. */
export function updateFor(skill: Skill, market: readonly MarketEntry[]): MarketEntry | null {
  const listing = listingOf(skill, market);
  if (!listing || !skill.bundledVersion) return null;
  return compareVersions(skill.bundledVersion, listing.version) < 0 ? listing : null;
}

/** "Lesson Writer", "Lesson Writer and Zine Editor", "A, B and 2 more". */
export function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}
