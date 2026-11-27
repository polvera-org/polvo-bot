import type { ReactNode } from "react";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** Decorative visual before the label, in the list and the trigger (e.g. an avatar). */
  icon?: ReactNode;
  /** Secondary text under the label, in the list only. A search matches it too. */
  description?: string;
}

/** Step to the next enabled option from `from` in `dir`, clamped (no wrap). */
export function step(options: readonly SelectOption[], from: number, dir: 1 | -1): number {
  for (let i = from + dir; i >= 0 && i < options.length; i += dir) {
    if (!options[i]?.disabled) return i;
  }
  return from;
}

/** The first (`1`) or last (`-1`) enabled option, or -1 when there is none. */
export function edge(options: readonly SelectOption[], dir: 1 | -1): number {
  const idxs = options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);
  return (dir === 1 ? idxs.at(0) : idxs.at(-1)) ?? -1;
}

/** The options a search keeps: the label or the description contains it, any case. */
export function filtered(options: readonly SelectOption[], query: string): readonly SelectOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return options;
  return options.filter(
    (o) => o.label.toLowerCase().includes(q) || (o.description ?? "").toLowerCase().includes(q),
  );
}

/**
 * The first enabled option whose label starts with `typed` (any case), looking from `start` and
 * wrapping round; undefined when none does.
 */
export function typeaheadMatch(
  options: readonly SelectOption[],
  typed: string,
  start: number,
): number | undefined {
  const q = typed.toLowerCase();
  const ordered = [...options.keys()].map((_, k) => (start + k) % options.length);
  return ordered.find((i) => {
    const o = options[i];
    return o && !o.disabled && o.label.toLowerCase().startsWith(q);
  });
}
