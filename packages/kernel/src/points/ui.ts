// UI contributions as data (architecture 2.4). A plugin never ships code to the browser: it
// declares a settings form here, and tools emit cards from the closed set in run-events.ts.
import { z } from "zod";

import { CREDENTIAL_TYPES, type CredentialType } from "../types.js";

export const SETTINGS_KEY_RE = /^[a-z][a-zA-Z0-9_]{0,47}$/;

export type SettingsField =
  | {
      key: string;
      kind: "text" | "number" | "toggle";
      label: string;
      help?: string;
      required?: boolean;
      /** Drawn under the page's "Advanced" disclosure: what most owners never change. */
      advanced?: boolean;
      default?: string | number | boolean;
    }
  | {
      key: string;
      kind: "select";
      label: string;
      help?: string;
      required?: boolean;
      /** Drawn under the page's "Advanced" disclosure: what most owners never change. */
      advanced?: boolean;
      /** A fixed list, or ids the web app loads from the space. */
      options: { value: string; label: string }[] | { from: "agents" | "workspaces" };
      /** The choice a missing value means; the form then offers no "Not set". */
      default?: string;
    }
  /** Stored as a credential row, never in the plugin's config, and write-only in the API (PLG-9). */
  | {
      key: string;
      kind: "secret";
      label: string;
      help?: string;
      required?: boolean;
      /** Drawn under the page's "Advanced" disclosure: what most owners never change. */
      advanced?: boolean;
      credentialType: CredentialType;
    };

export interface SettingsSchema {
  fields: SettingsField[];
  /** Buttons. Pressing one calls the plugin's `action(ctx, id)`. */
  actions?: { id: string; label: string }[];
}

const base = {
  key: z.string().regex(SETTINGS_KEY_RE),
  label: z.string().min(1),
  help: z.string().optional(),
  required: z.boolean().optional(),
  advanced: z.boolean().optional(),
};

export const settingsFieldSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, kind: z.literal("text"), default: z.string().optional() }),
  z.strictObject({ ...base, kind: z.literal("number"), default: z.number().optional() }),
  z.strictObject({ ...base, kind: z.literal("toggle"), default: z.boolean().optional() }),
  z.strictObject({
    ...base,
    kind: z.literal("select"),
    options: z.union([
      z.array(z.strictObject({ value: z.string(), label: z.string() })).min(1),
      z.strictObject({ from: z.enum(["agents", "workspaces"]) }),
    ]),
    default: z.string().optional(),
  }),
  z.strictObject({ ...base, kind: z.literal("secret"), credentialType: z.enum(CREDENTIAL_TYPES) }),
]);

export const settingsSchemaSchema = z.strictObject({
  fields: z.array(settingsFieldSchema),
  actions: z
    .array(z.strictObject({ id: z.string().regex(SETTINGS_KEY_RE), label: z.string().min(1) }))
    .optional(),
});

export interface ConfigIssue {
  key: string;
  message: string;
}

/**
 * Checks a settings save against the schema. Secret fields are not part of the config and are
 * rejected here; they are saved as credentials. Returns the config with defaults applied.
 */
export function validatePluginConfig(
  schema: SettingsSchema | undefined,
  input: Record<string, unknown>,
): { ok: true; config: Record<string, unknown> } | { ok: false; issues: ConfigIssue[] } {
  const issues: ConfigIssue[] = [];
  const config: Record<string, unknown> = {};
  const fields = schema?.fields ?? [];
  const known = new Map(fields.map((f) => [f.key, f]));

  for (const key of Object.keys(input)) {
    const field = known.get(key);
    if (!field) issues.push({ key, message: "unknown setting" });
    else if (field.kind === "secret")
      issues.push({ key, message: "secret settings are saved as credentials, not in the config" });
  }

  for (const field of fields) {
    if (field.kind === "secret") continue;
    const raw = input[field.key];
    const missing = raw === undefined || raw === null || raw === "";
    if (missing) {
      if ("default" in field && field.default !== undefined) config[field.key] = field.default;
      else if (field.required) issues.push({ key: field.key, message: "required" });
      continue;
    }
    const problem = checkValue(field, raw);
    if (problem) issues.push({ key: field.key, message: problem });
    else config[field.key] = raw;
  }
  return issues.length ? { ok: false, issues } : { ok: true, config };
}

/**
 * The lenient form used when a scope is built from stored state: defaults applied, unknown and
 * ill-typed values dropped, nothing required. A plugin's `enable` must cope with a missing value.
 */
export function resolvePluginConfig(
  schema: SettingsSchema | undefined,
  stored: Record<string, unknown>,
): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const field of schema?.fields ?? []) {
    if (field.kind === "secret") continue;
    const raw = stored[field.key];
    const usable = raw !== undefined && raw !== null && raw !== "" && !checkValue(field, raw);
    if (usable) config[field.key] = raw;
    else if ("default" in field && field.default !== undefined) config[field.key] = field.default;
  }
  return config;
}

function checkValue(
  field: Exclude<SettingsField, { kind: "secret" }>,
  raw: unknown,
): string | null {
  switch (field.kind) {
    case "text":
      return typeof raw === "string" ? null : "must be text";
    case "number":
      return typeof raw === "number" && Number.isFinite(raw) ? null : "must be a number";
    case "toggle":
      return typeof raw === "boolean" ? null : "must be on or off";
    case "select":
      if (typeof raw !== "string") return "must be one of the options";
      if (Array.isArray(field.options) && !field.options.some((o) => o.value === raw))
        return "must be one of the options";
      return null;
  }
}
