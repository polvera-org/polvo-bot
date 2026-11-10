import { AgentAvatar, Icon } from "@polvo/ui";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { useId, type ReactNode } from "react";

export interface Choice {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  /** An avatar or icon at the start of the row. */
  leading?: ReactNode;
}

/** The mark at the end of a row: empty, or ink with a check once chosen. */
function Mark({ checked, square = false }: { checked: boolean; square?: boolean }) {
  return (
    <span
      className={square ? "auth-choice__mark auth-choice__mark--square" : "auth-choice__mark"}
      aria-hidden="true"
    >
      {checked ? <Icon icon={CheckIcon} size={14} /> : null}
    </span>
  );
}

/**
 * Pick one of a few rows: a radio group printed on the page as rows ruled by hairlines, with a
 * check on the chosen one. Native radios underneath (visually hidden), so arrow keys, Tab and
 * screen readers behave as they should. Built here because the kit has no radio yet; a candidate
 * for `@polvo/ui`.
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
            <Mark checked={checked} />
          </label>
        );
      })}
    </div>
  );
}

/**
 * Pick one look: a radio group of characters drawn from avatar seeds by the Polvo engine, each
 * printed on the page with no tile behind it. The chosen one gets the sky fill and an ink edge,
 * and it is the only one that moves. Native radios underneath (visually hidden), so arrows
 * choose. `labelFor` names each look for screen readers ("Look 3: moss with a beret").
 */
export function LookPicker({
  label,
  seeds,
  value,
  onChange,
  labelFor = (_seed, i) => `Look ${i + 1}`,
}: {
  label: string;
  seeds: string[];
  value: string;
  onChange: (seed: string) => void;
  labelFor?: (seed: string, index: number) => string;
}) {
  const group = `look-${useId()}`;
  return (
    <div role="radiogroup" aria-label={label} className="auth-looks">
      {seeds.map((seed, i) => {
        const id = `${group}-${i}`;
        const checked = seed === value;
        return (
          <label key={seed} htmlFor={id} className="auth-look" data-checked={checked || undefined}>
            <input
              id={id}
              type="radio"
              name={group}
              value={seed}
              checked={checked}
              onChange={() => onChange(seed)}
              className="auth-choice__input"
              aria-label={labelFor(seed, i)}
            />
            <AgentAvatar
              seed={seed}
              size={60}
              animated={checked}
              {...(checked ? { mood: "happy" as const } : {})}
            />
          </label>
        );
      })}
    </div>
  );
}

/**
 * Pick any of a few rows: the same rows as `ChoiceList`, with a square check, over native
 * checkboxes (visually hidden) so Space, Tab and screen readers behave as they should.
 */
export function CheckList({
  label,
  values,
  onChange,
  choices,
  name,
}: {
  /** Accessible name of the group. */
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  choices: Choice[];
  name?: string;
}) {
  const auto = useId();
  const group = name ?? `check-${auto}`;
  const toggle = (v: string) =>
    onChange(
      values.includes(v)
        ? values.filter((x) => x !== v)
        : choices.map((c) => c.value).filter((x) => x === v || values.includes(x)),
    );
  return (
    <div role="group" aria-label={label} className="auth-choices">
      {choices.map((c) => {
        const id = `${group}-${c.value}`;
        const checked = values.includes(c.value);
        return (
          <label
            key={c.value}
            htmlFor={id}
            className="auth-choice"
            data-checked={checked || undefined}
          >
            <input
              id={id}
              type="checkbox"
              name={group}
              value={c.value}
              checked={checked}
              onChange={() => toggle(c.value)}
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
            <Mark checked={checked} square />
          </label>
        );
      })}
    </div>
  );
}
