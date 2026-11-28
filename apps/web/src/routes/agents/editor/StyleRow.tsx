import { AgentAvatar, DEFAULT_STYLE_ID, SegmentedControl, listStyles } from "@polvo/ui";

import { styleName } from "./form";

/**
 * How it is drawn: one of the character styles this build has (the octopus, the portrait), with
 * the chosen one previewed at avatar size from the agent's seed. A style saved earlier that this
 * build does not have stays chosen, named by its id.
 */
export function StyleRow({
  value,
  seed,
  name,
  onChange,
}: {
  /** A style id; `polvo` is the default. */
  value: string;
  /** The seed the look is drawn from (the hero's). */
  seed: string;
  name: string;
  onChange: (id: string) => void;
}) {
  const styles = listStyles();
  const options = styles.map((s) => ({ value: s.id, label: s.name }));
  if (!styles.some((s) => s.id === value))
    options.push({ value, label: `${value} (not in this version)` });

  return (
    <div className="agent-editor__style">
      <AgentAvatar
        seed={seed}
        size={64}
        characterStyle={value}
        name={`${name.trim() || "It"}, drawn as ${styleName(value)}`}
        className="agent-editor__style-preview"
      />
      <div className="agent-editor__style-pick">
        <p className="agent-editor__trait-label" aria-hidden="true">
          Drawn as
        </p>
        <SegmentedControl
          aria-label="Drawn as"
          size="sm"
          options={options}
          value={value}
          onValueChange={onChange}
        />
        <p className="agent-editor__trait-meaning" aria-live="polite">
          {value === DEFAULT_STYLE_ID
            ? "The octopus, everywhere it appears."
            : "Shown here, and wherever the app draws it in this style. Lists and chats still show the octopus."}
        </p>
      </div>
    </div>
  );
}
