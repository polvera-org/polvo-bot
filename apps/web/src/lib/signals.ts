import type { ReactNode } from "react";

/** ListRow takes at most two signals; drops empties and caps the rest. */
export function signals(
  ...nodes: (ReactNode | false | null | undefined)[]
): readonly [ReactNode] | readonly [ReactNode, ReactNode] | undefined {
  const kept = nodes.filter((n): n is ReactNode => n !== false && n !== null && n !== undefined);
  const [a, b] = kept;
  if (a === undefined) return undefined;
  return b === undefined ? [a] : [a, b];
}
