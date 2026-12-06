// Bundled content (architecture 3.5): agents, skills and automations as data. Installing an entry
// copies it into the space's tables; the copy is then ordinary, editable content.
import { sha256Hex } from "@polvo/base/node";

import { z } from "zod";

import { automationGraphSchema, type AutomationGraph } from "./graph.js";
import { TOOL_NAME_RE } from "./tool.js";

/** Stable across versions: `research/digest`. */
export const BUNDLE_KEY_RE = /^[a-z][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*$/;

interface BundledBase {
  /** Stable identity of the entry. Never reused for something else. */
  key: string;
  /** Goes up by one on every published change. */
  version: number;
  name: string;
  summary: string;
  tags?: string[];
}

export interface BundledSkill extends BundledBase {
  /** When to use the skill; shown to the model. */
  description: string;
  /** The SKILL.md body. */
  body: string;
  files?: { path: string; content: string }[];
}

export interface BundledAgent extends BundledBase {
  description: string;
  instructions: string;
  avatarSeed: string;
  /** Tool names granted on install. */
  tools: string[];
  /** Skill keys, installed along with the agent. */
  skills: string[];
  directChat: boolean;
}

export interface BundledAutomation extends BundledBase {
  graph: AutomationGraph;
  /** Agent and skill keys installed along with it. */
  agents?: string[];
  skills?: string[];
  /** Install when the plugin is enabled. Installed switched off (AUTO-19, N-4). */
  installOnEnable?: boolean;
  /**
   * Values for `$param` slots an instance's params may lack: a slot added in a later version,
   * which copies installed before it have no stored value for. Applied under the instance's own
   * params whenever the graph is rendered (install, update, its preview and reset).
   */
  paramDefaults?: Record<string, unknown>;
}

export interface Bundle {
  agents?: BundledAgent[];
  skills?: BundledSkill[];
  automations?: BundledAutomation[];
}

const key = z.string().regex(BUNDLE_KEY_RE).max(96);
const base = {
  key,
  version: z.number().int().positive(),
  name: z.string().min(1),
  summary: z.string().min(1),
  tags: z.array(z.string().min(1)).optional(),
};
const file = z.strictObject({ path: z.string().min(1), content: z.string() });

export const bundledSkillSchema = z.strictObject({
  ...base,
  description: z.string().min(1),
  body: z.string().min(1),
  files: z.array(file).optional(),
});
export const bundledAgentSchema = z.strictObject({
  ...base,
  description: z.string().min(1),
  instructions: z.string().min(1),
  avatarSeed: z.string().min(1),
  tools: z.array(z.string().regex(TOOL_NAME_RE)),
  skills: z.array(key),
  directChat: z.boolean(),
});
export const bundledAutomationSchema = z.strictObject({
  ...base,
  graph: automationGraphSchema,
  agents: z.array(key).optional(),
  skills: z.array(key).optional(),
  installOnEnable: z.boolean().optional(),
  paramDefaults: z.record(z.string(), z.unknown()).optional(),
});
export const bundleSchema = z.strictObject({
  agents: z.array(bundledAgentSchema).optional(),
  skills: z.array(bundledSkillSchema).optional(),
  automations: z.array(bundledAutomationSchema).optional(),
});

/** Problems in a bundle, as readable lines. Empty: the bundle is well formed. `kernel.load` runs this. */
export function checkBundle(bundle: Bundle): string[] {
  const parsed = bundleSchema.safeParse(bundle);
  if (!parsed.success)
    return parsed.error.issues.map((i) => `${i.path.join(".") || "bundle"}: ${i.message}`);
  const problems: string[] = [];
  for (const kind of ["agents", "skills", "automations"] as const) {
    const seen = new Set<string>();
    for (const entry of bundle[kind] ?? []) {
      if (seen.has(entry.key)) problems.push(`${kind}: duplicate key "${entry.key}"`);
      seen.add(entry.key);
    }
  }
  for (const skill of bundle.skills ?? []) {
    for (const f of skill.files ?? []) {
      if (f.path.startsWith("/") || f.path.split(/[\\/]/).includes(".."))
        problems.push(`skills.${skill.key}: file path "${f.path}" must stay inside the skill`);
    }
  }
  return problems;
}

/** JSON with object keys sorted at every level and no whitespace. Undefined members are dropped. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const parts = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${parts.join(",")}}`;
}

/**
 * sha-256 (hex) of the canonical JSON. `source_hash` and `content_hash` are both computed with
 * this over the same projection of an entry, so "edited" is `content_hash <> source_hash`.
 */
export const contentHash = (value: unknown): string =>
  sha256Hex(canonicalJson(value));
