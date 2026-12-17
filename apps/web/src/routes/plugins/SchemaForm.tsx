import { modelIdsFromSetting, modelPriceLines, providerSettingsKeys } from "@polvo/base";
import { MODEL_CATALOG_PROVIDERS, type ModelCatalogProvider, type SettingsField } from "@polvo/shared";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { Badge, Button, FormField, FormStack, Icon, Input, Select, Switch } from "@polvo/ui";
import { Fragment, useState, type FormEvent } from "react";

import { useAgents, useWorkspaces, type Plugin } from "../../api";
import { AdvancedDisclosure, Disclosure } from "../../components/Disclosure";
import { WarnLine } from "../../components/WarnLine";
import { useModelCatalog } from "../../api/plugins";
import { AddModel } from "./AddModel";
import { Rich } from "./model";
import { changedKeys, type SchemaFormState } from "./formState";

/**
 * The settings of any plugin, drawn from its settings schema: text, secret, choice, toggle and
 * number. Server problems arrive as `form.issues` and sit next to the field they are about.
 * Built here for now; it moves to shared code when a second screen needs it.
 */
export function SchemaForm({
  plugin,
  form,
  onSubmit,
  tucked,
}: {
  plugin: Plugin;
  form: SchemaFormState;
  onSubmit: () => void;
  /**
   * Fields another way fills (a sign-in fills the token): kept, but behind a toggle with this
   * summary, so the page leads with the easier way.
   */
  tucked?: { keys: string[]; summary: string };
}) {
  const isTucked = (f: SettingsField) => tucked?.keys.includes(f.key) ?? false;
  const provider = String(form.values.provider ?? "");
  const crabagent = plugin.id === "crabagent";
  const pi = plugin.id === "pi";
  const modelKeys = crabagent
    ? providerSettingsKeys(provider)
    : { models: "models", prices: "modelPrices" };
  const hasAddModel = (crabagent && provider !== "anthropic") || (pi && provider === "openrouter");
  const legacyProvider =
    plugin.state.config.apiKeyProvider ?? plugin.state.config.provider ?? "openrouter";
  const legacyKey =
    crabagent &&
    provider === legacyProvider &&
    plugin.state.secretsSet.includes("apiKey") &&
    !plugin.state.secretsSet.includes(providerSettingsKeys(provider).apiKey);
  const main = form.fields.filter(
    (f) => !f.advanced && !isTucked(f) && shownSetting(f.key, crabagent, pi, provider, legacyKey),
  );
  const advanced = form.fields.filter((f) => f.advanced && !isTucked(f));
  const aside = form.fields.filter(isTucked);
  const changed = new Set(changedKeys(advanced, form.values));
  // Open "Advanced" the first time a problem is inside it, and leave it open after that.
  const [opened, setOpened] = useState(false);
  if (!opened && advanced.some((f) => form.issues[f.key])) setOpened(true);
  // The same for the tucked fields.
  const [asideOpened, setAsideOpened] = useState(false);
  if (!asideOpened && aside.some((f) => form.issues[f.key])) setAsideOpened(true);
  return (
    <FormStack
      className="schema-form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {main.map((f) => (
        <Fragment key={f.key}>
          {f.key === modelKeys.models && hasAddModel && (
            <CatalogModelField
              key={provider}
              plugin={plugin}
              form={form}
              keys={modelKeys}
              provider={provider}
            />
          )}
          <Field field={f} plugin={plugin} form={form} />
        </Fragment>
      ))}
      {aside.length > 0 && tucked ? (
        <Disclosure
          key={asideOpened ? "aside-open" : "aside-closed"}
          summary={tucked.summary}
          defaultOpen={asideOpened}
        >
          <div className="schema-form__advanced">
            {aside.map((f) => (
              <Field key={f.key} field={f} plugin={plugin} form={form} />
            ))}
          </div>
        </Disclosure>
      ) : null}
      {advanced.length > 0 ? (
        <AdvancedDisclosure
          key={opened ? "open" : "closed"}
          changed={changed.size}
          defaultOpen={opened}
        >
          <div className="schema-form__advanced">
            {advanced.map((f) => (
              <Field
                key={f.key}
                field={f}
                plugin={plugin}
                form={form}
                changed={changed.has(f.key)}
              />
            ))}
          </div>
        </AdvancedDisclosure>
      ) : null}
      {/* So Enter in a text box saves, without a second Save button on the page. */}
      <button type="submit" hidden tabIndex={-1} aria-hidden />
    </FormStack>
  );
}

function shownSetting(
  key: string,
  crabagent: boolean,
  pi: boolean,
  provider: string,
  legacyKey: boolean,
) {
  if (pi && (key === "models" || key === "modelPrices")) return provider === "openrouter";
  if (!crabagent) return true;
  if (key === "apiKey") return legacyKey;
  const active = providerSettingsKeys(provider);
  if (key.startsWith("apiKey_")) return key === active.apiKey && !legacyKey;
  if (/^(models|modelPrices|baseUrl)_/.test(key))
    return key === active.models || key === active.prices || key === active.baseUrl;
  return true;
}

/** The providers with a model list, by the name the owner knows (#766). */
const CATALOG_SOURCES: Record<ModelCatalogProvider, string> = {
  openrouter: "OpenRouter",
  "opencode-go": "OpenCode Go",
  opencode: "OpenCode Console",
  subq: "SubQ",
  openai: "OpenAI",
};

/** The lists the API reads with the provider's saved key (model-catalog.ts `isKeyedProvider`). */
const KEYED_CATALOGS: ReadonlySet<ModelCatalogProvider> = new Set(["openai"]);

function catalogProviderOf(provider: string): ModelCatalogProvider | null {
  return (MODEL_CATALOG_PROVIDERS as readonly string[]).includes(provider)
    ? (provider as ModelCatalogProvider)
    : null;
}

function CatalogModelField({
  plugin,
  form,
  keys,
  provider,
}: {
  plugin: Plugin;
  form: SchemaFormState;
  keys: { models: string; prices: string };
  provider: string;
}) {
  const source = catalogProviderOf(provider);
  const showCatalog = source !== null;
  const keySaved = plugin.state.secretsSet.includes(providerSettingsKeys(provider).apiKey);
  const catalog = useModelCatalog(plugin.id, source, keySaved);
  const ids = modelIdsFromSetting(form.values[keys.models]);
  return (
    <AddModel
      catalog={
        showCatalog
          ? (catalog.data ?? (catalog.isError ? { available: false, items: [] } : undefined))
          : undefined
      }
      ids={ids}
      showCatalog={showCatalog}
      source={source ? CATALOG_SOURCES[source] : ""}
      needsKey={source !== null && KEYED_CATALOGS.has(source) && !keySaved}
      onAdd={(id, price) => {
        form.setValue(keys.models, [...ids, id].join(", "));
        if (!price) return;
        const lines = modelPriceLines(form.values[keys.prices]);
        if (lines.some((line) => line.split("=")[0]?.trim() === id)) return;
        const rates = [
          price.inputMicrousdPerMTok,
          price.outputMicrousdPerMTok,
          price.cacheReadMicrousdPerMTok,
          price.cacheWriteMicrousdPerMTok,
        ];
        const usd = rates
          .filter((rate) => rate !== undefined)
          .map((rate) => String(rate / 1_000_000));
        form.setValue(keys.prices, [...lines, `${id} = ${usd.join(" / ")}`].join("; "));
      }}
    />
  );
}

function Field({
  field,
  plugin,
  form,
  changed = false,
}: {
  field: SettingsField;
  plugin: Plugin;
  form: SchemaFormState;
  /** Differs from its default: badged, so the "N changed" on the toggle can be found. */
  changed?: boolean;
}) {
  const saved = plugin.state.secretsSet.includes(field.key);
  const shownError =
    form.issues[field.key] ??
    // A key the plugin cannot work without: say so on the field, not only in the status.
    (field.kind === "secret" && field.required && !saved && plugin.state.enabled
      ? "Not saved yet. polvo needs this one."
      : undefined);
  const common = {
    label: changed ? (
      <>
        {field.label}{" "}
        <Badge variant="accent" className="schema-form__changed">
          Changed
        </Badge>
      </>
    ) : (
      field.label
    ),
    description: field.help ? <Rich text={field.help} /> : undefined,
    error: shownError,
    optional: !field.required && field.kind !== "toggle",
  };

  if (field.kind === "toggle") {
    // The plugin keeps it off for now (Cursor's Continue chats before a passed check): off and
    // disabled, with why, so the switch never says on while it does not work.
    const locked = plugin.state.locked?.[field.key];
    return (
      <FormField
        {...common}
        description={
          locked ? (
            <>
              {field.help ? <Rich text={field.help} /> : null}{" "}
              <span className="schema-form__locked">
                Off for now. <Rich text={locked} />
              </span>
            </>
          ) : (
            common.description
          )
        }
        layout="row"
      >
        {(ids) => (
          <Switch
            aria-label={field.label}
            aria-describedby={ids.describedBy}
            checked={!locked && form.values[field.key] === true}
            disabled={Boolean(locked)}
            onCheckedChange={(v) => form.setValue(field.key, v)}
          />
        )}
      </FormField>
    );
  }

  if (field.kind === "select")
    return (
      <FormField {...common}>
        <ChoiceField field={field} form={form} />
      </FormField>
    );

  if (field.kind === "secret")
    return (
      <FormField {...common}>
        {(ids) => {
          const replacing = form.replacing.has(field.key);
          if (saved && !replacing)
            return (
              <div className="secret-saved">
                <span className="secret-saved__mark">
                  <Icon icon={CheckIcon} size={16} /> Saved
                </span>
                <span className="secret-saved__note">
                  polvo can use it, but never shows it again.
                </span>
                <Button
                  onClick={() => form.startReplacing(field.key)}
                  aria-label={`Replace ${field.label.toLowerCase()}`}
                >
                  Replace
                </Button>
              </div>
            );
          return (
            <div className="secret-entry">
              <Input
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                autoCapitalize="off"
                placeholder={saved ? "Paste the new value" : "Paste it here"}
                aria-labelledby={ids.labelId}
                aria-describedby={ids.describedBy}
                aria-invalid={ids.invalid || undefined}
                value={form.secrets[field.key] ?? ""}
                onChange={(e) => form.setSecret(field.key, e.target.value)}
              />
              {saved ? (
                <Button variant="ghost" onClick={() => form.stopReplacing(field.key)}>
                  Keep the saved one
                </Button>
              ) : null}
            </div>
          );
        }}
      </FormField>
    );

  // text and number
  return (
    <FormField {...common}>
      {(ids) => (
        <Input
          inputMode={field.kind === "number" ? "decimal" : undefined}
          autoComplete="off"
          spellCheck={false}
          aria-labelledby={ids.labelId}
          aria-describedby={ids.describedBy}
          aria-invalid={ids.invalid || undefined}
          placeholder={
            "default" in field && field.default !== undefined ? String(field.default) : undefined
          }
          value={String(form.values[field.key] ?? "")}
          onChange={(e) => form.setValue(field.key, e.target.value)}
        />
      )}
    </FormField>
  );
}

const NONE = "__none";

function ChoiceField({
  field,
  form,
}: {
  field: Extract<SettingsField, { kind: "select" }>;
  form: SchemaFormState;
}) {
  const from = Array.isArray(field.options) ? null : field.options.from;
  const agents = useAgents();
  const workspaces = useWorkspaces();
  const loaded =
    from === "agents"
      ? (agents.data ?? []).map((a) => ({ value: a.id, label: a.name }))
      : from === "workspaces"
        ? (workspaces.data ?? []).map((w) => ({ value: w.id, label: w.name }))
        : [];
  const options = Array.isArray(field.options) ? field.options : loaded;
  // A field with a default is never unset: no value means the default.
  const unsettable = !field.required && field.default === undefined;
  const withNone = unsettable ? [{ value: NONE, label: "Not set" }, ...options] : options;
  const current = String(form.values[field.key] ?? "");
  // What the chosen option costs, said as soon as it is picked and for as long as it stays
  // (approvals on automatic). No value yet means the default is the choice.
  const chosen = current === "" ? (field.default ?? "") : current;
  const warn = Array.isArray(field.options)
    ? field.options.find((o) => o.value === chosen)?.warn
    : undefined;
  return (
    <div className="schema-form__choice">
      <Select
        aria-label={field.label}
        options={withNone.map((o) => ({ value: o.value, label: o.label }))}
        value={current === "" ? (unsettable ? NONE : "") : current}
        placeholder="Choose one"
        onChange={(v) => form.setValue(field.key, v === NONE ? "" : v)}
      />
      {warn ? <WarnLine>{warn}</WarnLine> : null}
    </div>
  );
}
