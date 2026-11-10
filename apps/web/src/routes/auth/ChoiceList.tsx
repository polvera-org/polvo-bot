import { Check } from "lucide-react";
import { useId, type ReactNode } from "react";

export interface Choice {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  /** An avatar or icon at the start of the row. */
  leading?: ReactNode;
}

/**
 * Pick one of a few rows: a radio group drawn as roomy rows with a check on the chosen one.
 * Native radios underneath (visually hidden), so arrow keys, Tab and screen readers behave as
 * they should. Built here because the kit has no radio yet; a candidate for `@polvo/ui`.
 */
export function ChoiceList({
  label,
  value,
  onChange,
  choices,
  name,
}: {
  /** Accessible name of the group. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  choices: Choice[];
  name?: string;
}) {
  const auto = useId();
  const group = name ?? `choice-${auto}`;
  return (
    <div role="radiogroup" aria-label={label} className="auth-choices">
      {choices.map((c) => {
        const id = `${group}-${c.value}`;
        const checked = c.value === value;
        return (
          <label
            key={c.value}
            htmlFor={id}
            className="auth-choice"
            data-checked={checked || undefined}
          >
            <input
              id={id}
              type="radio"
              name={group}
              value={c.value}
              checked={checked}
              onChange={() => onChange(c.value)}
              className="auth-choice__input"
              aria-describedby={c.description ? `${id}-d` : undefined}
            />
            {c.leading ? <span className="auth-choice__leading">{c.leading}</span> : null}
            <span className="auth-choice__text">
              <span className="auth-choice__label">{c.label}</span>
              {c.description ? (
                <span id={`${id}-d`} className="auth-choice__description">
                  {c.description}
                </span>
              ) : null}
            </span>
            <span className="auth-choice__mark" aria-hidden="true">
              {checked ? <Check /> : null}
            </span>
          </label>
        );
      })}
    </div>
  );
}
