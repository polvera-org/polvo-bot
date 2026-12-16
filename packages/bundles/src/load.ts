// Reads the content files in `content/` once, when the package loads. The files are the source of
// truth and ship with the package; nothing is generated.
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { AutomationGraph, Bundle, BundledAgent, BundledAutomation, BundledSkill } from "@polvo/kernel";

import { bool, list, num, parseFrontmatter, str, type Meta } from "./frontmatter.js";
import type { AgentTraits, EntryKind, StarterPick, SuggestedCaps, TeamEdge } from "./types.js";

const contentRoot = fileURLToPath(new URL("../content/", import.meta.url));

/** Largest file a skill may ship beside its SKILL.md, in bytes. */
export const SKILL_FILE_MAX_BYTES = 256 * 1024;
/** Largest total of a skill's files, in bytes. They are stored with every install and written for every run. */
export const SKILL_FILES_MAX_BYTES = 1024 * 1024;
/** Most files a skill may ship beside its SKILL.md. */
export const SKILL_FILES_MAX = 64;
/** Longest path of a file in a skill's folder, in characters: the skills API's cap (`@polvo/shared`). */
export const SKILL_FILE_PATH_MAX = 255;

/** One file or folder name: no `..`, no separators, no spaces; a leading dot is skipped before this. */
const FILE_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
/**
 * Names `.dockerignore` leaves out of the image build (secrets, build output, local data): a skill
 * file by one of them would ship in the repository's catalog but not in the image's.
 */
const IMAGE_EXCLUDED_RE =
  /^(auth\.json|coverage|dist|node_modules|test-results|playwright-report)$|^id_(rsa|dsa|ecdsa|ed25519)|\.(env|pem|key|p12|pfx|log|sqlite3?|tsbuildinfo)$/;
// `ignoreBOM`: a byte order mark stays in the content instead of being dropped without a word.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Every file in a skill's folder except its top-level SKILL.md, nested folders included, sorted by
 * path (the order is part of the source hash). Names starting with a dot are left out. Throws on a
 * symlink (file or folder, wherever it points), an unusual name, a name the image build leaves
 * out, two names in one folder that differ only in case (one file on a file system that ignores
 * case), a file that is not UTF-8 text, or one over the caps above.
 */
function skillFiles(root: string, dir: string): { path: string; content: string }[] {
  const files: { path: string; content: string }[] = [];
  let total = 0;
  const walk = (rel: string) => {
    const lowered = new Set<string>();
    for (const name of readdirSync(root + dir + rel).sort()) {
      if (name.startsWith(".")) continue;
      const path = rel + name;
      const source = `${dir}${path}`;
      if (lowered.has(name.toLowerCase())) throw new Error(`${source}: another name in this folder differs from it only in case`);
      lowered.add(name.toLowerCase());
      if (path.length > SKILL_FILE_PATH_MAX) throw new Error(`${source}: path longer than ${SKILL_FILE_PATH_MAX} characters`);
      if (!FILE_NAME_RE.test(name)) throw new Error(`${source}: file and folder names may only use letters, digits, ".", "-" and "_"`);
      if (IMAGE_EXCLUDED_RE.test(name)) throw new Error(`${source}: this name is left out of the image build (.dockerignore)`);
      const stat = lstatSync(root + source);
      if (stat.isSymbolicLink()) throw new Error(`${source}: symlinks are not allowed in a skill`);
      if (stat.isDirectory()) {
        walk(path + "/");
        continue;
      }
      if (!stat.isFile()) throw new Error(`${source}: not a regular file`);
      if (path === "SKILL.md") continue;
      const bytes = readFileSync(root + source);
      if (bytes.byteLength > SKILL_FILE_MAX_BYTES) throw new Error(`${source}: larger than ${SKILL_FILE_MAX_BYTES} bytes`);
      total += bytes.byteLength;
      if (total > SKILL_FILES_MAX_BYTES) throw new Error(`${dir.slice(0, -1)}: files add up to more than ${SKILL_FILES_MAX_BYTES} bytes`);
      let content: string;
      try {
        content = utf8.decode(bytes);
      } catch {
        throw new Error(`${source}: not UTF-8 text`);
      }
      files.push({ path, content });
      if (files.length > SKILL_FILES_MAX) throw new Error(`${dir.slice(0, -1)}: more than ${SKILL_FILES_MAX} files`);
    }
  };
  walk("");
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export interface RawListing {
  pitch: string;
  needsPlugins: string[];
  tags: string[];
  traits?: AgentTraits;
  suggested?: SuggestedCaps;
  canLead?: boolean;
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

/** Reads a content folder (`root` ends with a separator); the package's own `content/` by default. */
export function loadContent(root: string = contentRoot): Loaded {
  const read = (path: string): string => readFileSync(root + path, "utf8");
  const names = (dir: string): string[] => readdirSync(root + dir).sort();
  const raw: Loaded["raw"] = new Map();
  const bundle: Required<Bundle> = { agents: [], skills: [], automations: [] };

  for (const dir of names("skills")) {
    if (dir.startsWith(".")) continue;
    const stat = lstatSync(`${root}skills/${dir}`);
    if (stat.isSymbolicLink()) throw new Error(`skills/${dir}: a skill must be a folder, not a symlink`);
    if (!stat.isDirectory()) throw new Error(`skills/${dir}: a skill must be a folder`);
    const source = `skills/${dir}/SKILL.md`;
    const { meta, body } = parseFrontmatter(read(source), source);
    const skill: BundledSkill = {
      ...base(meta, source),
      description: str(meta, "description", source),
      body,
      files: skillFiles(root, `skills/${dir}/`),
    };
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
      // Optional: left out is off.
      ...(meta.canLead !== undefined && bool(meta, "canLead", source) ? { canLead: true } : {}),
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
