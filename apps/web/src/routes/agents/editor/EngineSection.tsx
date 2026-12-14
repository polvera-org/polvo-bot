import { FormField, Select } from "@polvo/ui";

import { useAgentEditorOptions, useHarnesses } from "../../../api";
import type { EditorForm } from "./form";

const AUTO = "Let polvo choose";

/**
 * The two choices owners change most, first on the page: the engine (the harness the agent runs
 * on) and its model. Side by side on a wide screen, stacked on a phone. The model list follows
 * the engine; with no engine chosen there is no model to pick.
 */
export function EngineSection({
  form,
  onChange,
}: {
  form: EditorForm;
  onChange: (patch: Partial<EditorForm>) => void;
}) {
  const harnesses = useHarnesses().data ?? [];
  const options = useAgentEditorOptions().data;
  // Harnesses as this machine has them (switched on, installed, signed in), from the editor's
  // options; the space's harness list is the fallback while those load.
  const programs =
    options?.programs && options.programs.length > 0
      ? options.programs.filter((p) => p.enabled || p.id === form.harness)
      : harnesses.map((h) => ({ ...h, enabled: true, ready: true, reason: null }));
  const harness = programs.find((h) => h.id === form.harness);

  return (
    <div id="agent-engine" className="agent-editor__engine">
      <FormField
        label="Engine"
        description={
          harness && !harness.ready && harness.reason
            ? harness.reason
            : "What it runs on, like Claude Code or Cursor."
        }
      >
        {(ids) => (
          <Select
            aria-label="Engine"
            aria-describedby={ids.describedBy}
            value={form.harness}
            onChange={(v) => {
              // An engine that cannot work without asking takes that setting off with it;
              // "What changed" lists it.
              const next = options?.programs.find((p) => p.id === v);
              onChange({
                harness: v,
                model: "",
                ...(form.autonomy && v && next?.autonomy !== true ? { autonomy: false } : {}),
              });
            }}
            options={[
              { value: "", label: AUTO },
              ...programs.map((h) => ({
                value: h.id,
                label: h.ready ? h.name : `${h.name} (not ready)`,
              })),
            ]}
          />
        )}
      </FormField>
      {harness ? (
        <FormField label="Model" description="Leave it and polvo picks one that fits the job.">
          {(ids) => (
            <Select
              aria-label="Model"
              aria-describedby={ids.describedBy}
              value={form.model}
              onChange={(v) => onChange({ model: v })}
              options={[
                { value: "", label: AUTO },
                ...harness.models.map((m) => ({ value: m.id, label: m.name })),
              ]}
            />
          )}
        </FormField>
      ) : null}
    </div>
  );
}
