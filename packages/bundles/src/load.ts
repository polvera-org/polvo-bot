// Reads the content files in `content/` once, when the package loads. The files are the source of
// truth and ship with the package; nothing is generated.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { AutomationGraph, Bundle, BundledAgent, BundledAutomation, BundledSkill } from "@polvo/kernel";

import { bool, list, num, parseFrontmatter, str, type Meta } from "./frontmatter.js";
import type { AgentTraits, EntryKind, StarterPick, SuggestedCaps, TeamEdge } from "./types.js";

const root = fileURLToPath(new URL("../content/", import.meta.url));
const read = (path: string): string => readFileSync(root + path, "utf8");
const names = (dir: string): string[] => readdirSync(root + dir).sort();

export interface RawListing {
  pitch: string;
  needsPlugins: string[];
  tags: string[];
  traits?: AgentTraits;
  suggested?: SuggestedCaps;
  whenOn?: string;
}

export interface Loaded {
  bundle: Required<Bundle>;
  raw: Map<string, RawListing & { kind: EntryKind }>;
  team: TeamEdge[];
  starters: StarterPick[];
  lead: StarterPick | null;
}

function oneOf<T extends string>(meta: Meta, key: string, allowed: readonly T[], source: string): T {
  const v = str(meta, key, source);
  if (!(allowed as readonly string[]).includes(v)) throw new Error(`${source}: "${key}" must be one of ${allowed.join(", ")}`);
  return v as T;
}

function base(meta: Meta, source: string) {
  return {
    key: str(meta, "key", source),
    version: num(meta, "version", source),
    name: str(meta, "name", source),
    summary: str(meta, "summary", source),
    tags: list(meta, "tags", source),
  };
}

export function loadContent(): Loaded {
  const raw: Loaded["raw"] = new Map();
  const bundle: Required<Bundle> = { agents: [], skills: [], automations: [] };

  for (const dir of names("skills")) {
    const source = `skills/${dir}/SKILL.md`;
    const { meta, body } = parseFrontmatter(read(source), source);
    const skill: BundledSkill = { ...base(meta, source), description: str(meta, "description", source), body };
    bundle.skills.push(skill);
    raw.set(skill.key, { kind: "skill", pitch: str(meta, "pitch", source), needsPlugins: list(meta, "needs", source), tags: skill.tags ?? [] });
  }

  for (const file of names("agents")) {
    const source = `agents/${file}`;
    const { meta, body } = parseFrontmatter(read(source), source);
    const agent: BundledAgent = {
      ...base(meta, source),
      description: str(meta, "description", source),
      instructions: body,
      avatarSeed: str(meta, "avatarSeed", source),
      tools: list(meta, "tools", source),
      skills: list(meta, "skills", source),
      directChat: bool(meta, "directChat", source),
    };
    bundle.agents.push(agent);
    raw.set(agent.key, {
      kind: "agent",
      pitch: str(meta, "pitch", source),
      needsPlugins: list(meta, "needs", source),
      tags: agent.tags ?? [],
      traits: {
        role: oneOf(meta, "role", ["builder", "researcher", "writer", "reviewer", "operator", "planner"], source),
        tone: oneOf(meta, "tone", ["plain", "warm", "terse"], source),
        autonomy: oneOf(meta, "autonomy", ["ask-first", "act-and-report"], source),
        detail: oneOf(meta, "detail", ["short", "thorough"], source),
        expertise: list(meta, "expertise", source),
      },
      suggested: { runCapMicrousd: num(meta, "runCapMicrousd", source), weeklyCapMicrousd: num(meta, "weeklyCapMicrousd", source) },
    });
  }

  for (const file of names("automations")) {
    const source = `automations/${file}`;
    const j = JSON.parse(read(source)) as {
      key: string; version: number; name: string; summary: string; pitch: string; whenOn: string;
      tags: string[]; needs: string[]; agents: string[]; skills: string[]; graph: AutomationGraph;
    };
    const automation: BundledAutomation = {
      key: j.key, version: j.version, name: j.name, summary: j.summary, tags: j.tags,
      graph: j.graph, agents: j.agents, skills: j.skills,
    };
    bundle.automations.push(automation);
    raw.set(j.key, { kind: "automation", pitch: j.pitch, needsPlugins: j.needs, tags: j.tags, whenOn: j.whenOn });
  }

  const team = (JSON.parse(read("team.json")) as { edges: TeamEdge[] }).edges;
  const picks = JSON.parse(read("starters.json")) as { lead?: StarterPick; picks: StarterPick[] };
  return { bundle, raw, team, starters: picks.picks, lead: picks.lead ?? null };
}
