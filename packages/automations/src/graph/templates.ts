// Templates (architecture 9.1, AUTO-2). Any string in a node's config may hold references to
// earlier results:
//
//   {{trigger.<path>}}             the trigger's payload
//   {{nodes.<id>.output.<path>}}   an upstream step's output    (short form: {{<id>.output.<path>}})
//   {{automation.name}}  {{run.id}}  {{now}}
//
// A reference is a dotted path and nothing else. There is no expression language and nothing is
// ever evaluated: resolving is a property lookup over stored JSON, own properties only.

export type TemplateRef =
  | { kind: "trigger"; path: string[] }
  | { kind: "node"; nodeId: string; path: string[] }
  | { kind: "automation"; path: string[] }
  | { kind: "run"; path: string[] }
  | { kind: "now" };

export interface TemplatePart {
  /** The text as written, braces included. */
  raw: string;
  /** What is between the braces, trimmed. */
  expr: string;
  ref: TemplateRef | null;
  /** Why `expr` is not a reference, for a person. Set exactly when `ref` is null. */
  problem?: string;
}

const TEMPLATE_RE = /\{\{([^{}]*)\}\}/g;
const SEGMENT_RE = /^(?:[A-Za-z_][A-Za-z0-9_-]*|\d+)$/;
const FORBIDDEN = new Set(["__proto__", "prototype", "constructor"]);
const ROOTS = "trigger, nodes.<step>.output, automation.name, run.id or now";

/** Parses what is between `{{` and `}}`. */
export function parseRef(expr: string): { ref: TemplateRef } | { problem: string } {
  const text = expr.trim();
  if (text === "") return { problem: "It is empty." };
  const segments = text.split(".").map((s) => s.trim());
  for (const s of segments) {
    if (!SEGMENT_RE.test(s))
      return {
        problem: `"${s}" is not a valid name. A reference is names joined by dots, like nodes.collect.output.count.`,
      };
    if (FORBIDDEN.has(s)) return { problem: `"${s}" cannot be used in a reference.` };
  }
  const [root, ...rest] = segments as [string, ...string[]];
  switch (root) {
    case "trigger":
      return { ref: { kind: "trigger", path: rest } };
    case "now":
      return rest.length === 0
        ? { ref: { kind: "now" } }
        : { problem: "{{now}} takes nothing after it." };
    case "automation":
      return rest.length === 1 && rest[0] === "name"
        ? { ref: { kind: "automation", path: rest } }
        : { problem: "Only {{automation.name}} exists." };
    case "run":
      return rest.length === 1 && rest[0] === "id"
        ? { ref: { kind: "run", path: rest } }
        : { problem: "Only {{run.id}} exists." };
    case "nodes": {
      const [nodeId, output, ...path] = rest;
      if (!nodeId || output !== "output")
        return { problem: "Write it as nodes.<step id>.output, optionally followed by a field." };
      return { ref: { kind: "node", nodeId, path } };
    }
    default:
      // Short form from the requirements: {{collect.output.count}}.
      if (rest[0] === "output") return { ref: { kind: "node", nodeId: root, path: rest.slice(1) } };
      return { problem: `It has to start with ${ROOTS}.` };
  }
}

/** Every `{{...}}` in a string, in order. */
export function findTemplates(text: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  for (const m of text.matchAll(TEMPLATE_RE)) {
    const parsed = parseRef(m[1] ?? "");
    parts.push(
      "ref" in parsed
        ? { raw: m[0], expr: (m[1] ?? "").trim(), ref: parsed.ref }
        : { raw: m[0], expr: (m[1] ?? "").trim(), ref: null, problem: parsed.problem },
    );
  }
  return parts;
}

export const hasTemplate = (value: unknown): boolean =>
  typeof value === "string" && value.includes("{{") && findTemplates(value).length > 0;

/** True when the whole string is one reference: its value then keeps its JSON type. */
export function isWholeTemplate(text: string): boolean {
  const t = text.trim();
  const parts = findTemplates(t);
  return parts.length === 1 && parts[0]!.raw === t;
}

export interface ConfigTemplate extends TemplatePart {
  /** Where in the config the string sits: `["input", "query"]`. */
  field: (string | number)[];
}

/** Every template in every string of a config value, with the field it sits in. */
export function collectTemplates(config: unknown): ConfigTemplate[] {
  const out: ConfigTemplate[] = [];
  const walk = (value: unknown, field: (string | number)[]): void => {
    if (typeof value === "string") {
      for (const part of findTemplates(value)) out.push({ ...part, field });
    } else if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, [...field, i]));
    } else if (value !== null && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) walk(v, [...field, k]);
    }
  };
  walk(config, []);
  return out;
}

// ---------- resolving ----------

export interface TemplateScope {
  trigger: unknown;
  /** Outputs of the steps that succeeded. A step that did not run is absent. */
  nodes: ReadonlyMap<string, { output: unknown }>;
  /** Why an absent step has no output, for the error: "was skipped", "failed". */
  absent?: (nodeId: string) => string | undefined;
  automation: { name: string };
  run: { id: string };
  now: Date;
}

/** A reference with no value. The message is written for the owner. */
export class TemplateError extends Error {
  readonly raw: string;
  constructor(raw: string, message: string) {
    super(message);
    this.name = "TemplateError";
    this.raw = raw;
  }
}

const NONE = Symbol("no value");

/** Own properties only; an array takes an index. */
function dig(value: unknown, path: string[]): unknown {
  let cur = value;
  for (const key of path) {
    if (cur === null || typeof cur !== "object") return NONE;
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(key) || Number(key) >= cur.length) return NONE;
      cur = cur[Number(key)] as unknown;
    } else {
      if (!Object.hasOwn(cur, key)) return NONE;
      cur = (cur as Record<string, unknown>)[key];
    }
    if (cur === undefined) return NONE;
  }
  return cur;
}

function lookup(part: TemplatePart, scope: TemplateScope): unknown {
  const ref = part.ref;
  if (!ref) throw new TemplateError(part.raw, `${part.raw} is not a reference. ${part.problem}`);
  switch (ref.kind) {
    case "now":
      return scope.now.toISOString();
    case "automation":
      return scope.automation.name;
    case "run":
      return scope.run.id;
    case "trigger": {
      const v = dig(scope.trigger, ref.path);
      if (v === NONE)
        throw new TemplateError(
          part.raw,
          `${part.raw} has no value: what started this run carries no "${ref.path.join(".")}".`,
        );
      return v;
    }
    case "node": {
      const node = scope.nodes.get(ref.nodeId);
      if (!node) {
        const why = scope.absent?.(ref.nodeId) ?? "has not produced a result";
        throw new TemplateError(
          part.raw,
          `${part.raw} has no value: the step "${ref.nodeId}" ${why}.`,
        );
      }
      const v = dig(node.output, ref.path);
      if (v === NONE)
        throw new TemplateError(
          part.raw,
          `${part.raw} has no value: the result of "${ref.nodeId}" has no "${ref.path.join(".")}".`,
        );
      return v;
    }
  }
}

/** How a value reads inside a longer string. */
export function stringifyValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint")
    return String(value);
  return JSON.stringify(value);
}

/**
 * Resolves one string. A string that is exactly one reference becomes the referenced value with
 * its JSON type (a number stays a number); anything else becomes text. Throws `TemplateError`
 * for a reference with no value.
 */
export function resolveString(text: string, scope: TemplateScope): unknown {
  if (!text.includes("{{")) return text;
  const parts = findTemplates(text);
  if (parts.length === 0) return text;
  if (parts.length === 1 && parts[0]!.raw === text.trim()) return lookup(parts[0]!, scope);
  let i = 0;
  return text.replace(TEMPLATE_RE, () => stringifyValue(lookup(parts[i++]!, scope)));
}

/** Resolves every string in a config value. Returns a copy; keys are left alone. */
export function resolveConfig<T>(config: T, scope: TemplateScope): T {
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return resolveString(value, scope);
    if (Array.isArray(value)) return value.map(walk);
    if (value !== null && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
    return value;
  };
  return walk(config) as T;
}

/** Reads the value at a field path, or undefined. */
export function valueAt(config: unknown, field: readonly PropertyKey[]): unknown {
  let cur = config;
  for (const key of field) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<PropertyKey, unknown>)[key];
  }
  return cur;
}

/** Sets the value at a field path on a plain JSON value, in place. */
export function setAt(config: unknown, field: readonly PropertyKey[], value: unknown): void {
  let cur = config;
  for (const key of field.slice(0, -1)) {
    if (cur === null || typeof cur !== "object") return;
    cur = (cur as Record<PropertyKey, unknown>)[key];
  }
  const last = field.at(-1);
  if (last !== undefined && cur !== null && typeof cur === "object")
    (cur as Record<PropertyKey, unknown>)[last] = value;
}
