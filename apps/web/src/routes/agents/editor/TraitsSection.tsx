import { FilterChip } from "@polvo/ui";

import { Section } from "../../../components/Section";
import { TRAIT_GROUPS, TRAITS, toggleTrait, traitById } from "./traits";

/** Style: three small groups of chips. Each chosen chip adds one line to the instructions. */
export function TraitsSection({
  traits,
  onChange,
}: {
  traits: string[];
  onChange: (next: string[]) => void;
}) {
  return (
    <Section
      id="agent-style"
      title="Its style"
      description="Pick a few, or none. Each one adds a line to the instructions below, which you can still edit."
    >
      <div className="agent-editor__traits">
        {TRAIT_GROUPS.map((g) => {
          const chosen = traits.map(traitById).find((t) => t?.group === g.id);
          return (
            <div key={g.id} className="agent-editor__trait-group" role="group" aria-label={g.label}>
              <p className="agent-editor__trait-label">{g.label}</p>
              <div className="agent-editor__chips">
                {TRAITS.filter((t) => t.group === g.id).map((t) => (
                  <FilterChip
                    key={t.id}
                    selected={traits.includes(t.id)}
                    onSelectedChange={() => onChange(toggleTrait(traits, t.id))}
                  >
                    {t.label}
                  </FilterChip>
                ))}
              </div>
              <p className="agent-editor__trait-meaning" aria-live="polite">
                {chosen ? chosen.meaning : g.help}
              </p>
            </div>
          );
        })}
      </div>
    </Section>
  );
}
