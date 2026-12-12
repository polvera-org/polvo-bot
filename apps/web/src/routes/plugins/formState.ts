import { providerSettingsKeys } from "@polvo/base";
import type { PluginPatchInput, SettingsField } from "@polvo/shared";
import { useCallback, useState } from "react";

import type { Plugin } from "../../api";

/** What the form holds for each non-secret field: text, number and choice as text; a toggle as a boolean. */
export type FieldValue = string | boolean;
export type Values = Record<string, FieldValue>;

const isSecret = (f: SettingsField) => f.kind === "secret";
export const plainFields = (fields: SettingsField[]) => fields.filter((f) => !isSecret(f));

/** The saved settings with each field's default filled in, as the form shows them. */
export function initialValues(fields: SettingsField[], config: Record<string, unknown>): Values {
  const out: Values = {};
  for (const f of fields) {
    if (f.kind === "secret") continue;
    const raw = config[f.key] ?? ("default" in f ? f.default : undefined);
    if (f.kind === "toggle") out[f.key] = raw === true;
    else out[f.key] = typeof raw === "string" || typeof raw === "number" ? String(raw) : "";
  }
  return out;
}

/**
 * The keys whose value differs from the field's declared default (an "Advanced · N changed"
 * count). A secret is never counted, nor a field with no default; an empty value means the default.
 */
export function changedKeys(fields: SettingsField[], values: Partial<Values>): string[] {
  return fields
    .filter((f) => {
      if (f.kind === "secret" || !("default" in f) || f.default === undefined) return false;
      const v = values[f.key];
      if (f.kind === "toggle") return (v === true) !== (f.default === true);
      if (typeof v !== "string" || v.trim() === "") return false;
      if (f.kind === "number") return Number(v.trim().replace(",", ".")) !== Number(f.default);
      return v.trim() !== String(f.default);
    })
    .map((f) => f.key);
}

export interface BuiltPatch {
  patch: Pick<PluginPatchInput, "config" | "secrets">;
  /** Problems found before asking the server (a number that is not a number). */
  issues: Record<string, string>;
}

/** The request for a save: the whole non-secret set, and only the secrets the owner typed. */
export function buildPatch(
  fields: SettingsField[],
  values: Values,
  secrets: Record<string, string>,
): BuiltPatch {
  const config: Record<string, unknown> = {};
  const issues: Record<string, string> = {};
  for (const f of fields) {
    if (f.kind === "secret") continue;
    const v = values[f.key];
    if (f.kind === "toggle") {
      config[f.key] = v === true;
    } else if (typeof v === "string" && v.trim() !== "") {
      if (f.kind === "number") {
        const n = Number(v.trim().replace(",", "."));
        if (Number.isFinite(n)) config[f.key] = n;
        else issues[f.key] = "Enter a number, like 20.";
      } else {
        config[f.key] = v.trim();
      }
    }
  }
  const typed = Object.fromEntries(
    Object.entries(secrets)
      .filter(([, v]) => v.trim() !== "")
      .map(([k, v]) => [k, v.trim()]),
  );
  return { patch: { config, secrets: typed }, issues };
}

const same = (a: Values, b: Values) => Object.keys(a).every((k) => a[k] === b[k]);

/** The form's state: values, typed secrets, which saved secrets are being replaced, and the problems to show. */
export function useSchemaForm(plugin: Plugin) {
  const fields =
    plugin.id === "crabagent"
      ? plugin.settings.fields.filter(
          (f) => !legacyFields.includes(f.key) && f.key !== "apiKeyProvider",
        )
      : plugin.settings.fields;
  const config =
    plugin.id === "crabagent" ? crabagentConfig(plugin.state.config) : plugin.state.config;
  const stored = initialValues(fields, config);
  const storedKey = JSON.stringify(stored);
  const [baseline, setBaseline] = useState(stored);
  const [baselineKey, setBaselineKey] = useState(storedKey);
  const [values, setValues] = useState<Values>(stored);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [replacing, setReplacing] = useState<Set<string>>(new Set());
  const [issues, setIssues] = useState<Record<string, string>>({});

  const typedSecrets = Object.values(secrets).some((v) => v.trim() !== "");
  const dirty = typedSecrets || !same(values, baseline);

  // What is stored changed (a save, or another tab): show it, unless the owner is mid-edit.
  if (baselineKey !== storedKey) {
    setBaselineKey(storedKey);
    setBaseline(stored);
    if (!dirty) setValues(stored);
  }

  const setValue = useCallback((key: string, value: FieldValue) => {
    setValues((v) => ({ ...v, [key]: value }));
    setIssues((i) => (key in i ? omit(i, key) : i));
  }, []);
  const setSecret = useCallback((key: string, value: string) => {
    setSecrets((s) => ({ ...s, [key]: value }));
    setIssues((i) => (key in i ? omit(i, key) : i));
  }, []);
  const startReplacing = useCallback((key: string) => setReplacing((r) => new Set(r).add(key)), []);
  const stopReplacing = useCallback((key: string) => {
    setReplacing((r) => {
      const next = new Set(r);
      next.delete(key);
      return next;
    });
    setSecrets((s) => omit(s, key));
  }, []);

  /** Back to what is stored. */
  const discard = useCallback(() => {
    setValues(baseline);
    setSecrets({});
    setReplacing(new Set());
    setIssues({});
  }, [baseline]);

  /** After a save: the typed secrets are gone (saved or refused), the rest stays. */
  const afterSave = useCallback(() => {
    setSecrets({});
    setReplacing(new Set());
    setIssues({});
  }, []);

  const build = () => {
    const result = buildPatch(fields, values, secrets);
    // Keep the legacy slot bound to the saved provider when switching providers.
    if (
      plugin.id === "crabagent" &&
      plugin.state.secretsSet.includes("apiKey") &&
      result.patch.config
    ) {
      const saved = plugin.state.config;
      result.patch.config.apiKeyProvider = saved.apiKeyProvider ?? saved.provider ?? "openrouter";
    }
    return result;
  };

  return {
    fields,
    values,
    secrets,
    replacing,
    issues,
    setIssues,
    dirty,
    setValue,
    setSecret,
    startReplacing,
    stopReplacing,
    discard,
    afterSave,
    build,
  };
}

const legacyFields = ["models", "modelPrices", "baseUrl"];

function crabagentConfig(config: Record<string, unknown>): Record<string, unknown> {
  const provider = typeof config.provider === "string" ? config.provider : "openrouter";
  const scoped = providerSettingsKeys(provider);
  const keys = [scoped.models, scoped.prices, scoped.baseUrl];
  const next = { ...config };
  for (const [index, legacy] of legacyFields.entries()) {
    const key = keys[index]!;
    if (typeof config[legacy] === "string" && !Object.hasOwn(config, key))
      next[key] = config[legacy];
    delete next[legacy];
  }
  return next;
}

export type SchemaFormState = ReturnType<typeof useSchemaForm>;

function omit<T extends Record<string, unknown>>(o: T, key: string): T {
  const { [key]: _gone, ...rest } = o;
  return rest as T;
}
