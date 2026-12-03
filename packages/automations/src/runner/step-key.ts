// A step's idempotency key (H-19): `<automation run id>:<node id>:<attempt>`, the key a step hands
// to what it starts (an agent's run, a tool call) so a repeat of the same attempt starts nothing
// new. Built here and read back here only: the push notices find the step that started a run in
// an agent's chat from it, and from that step whether it asked to notify (work loop first run).

/** The key of one attempt of one step of an automation run. */
export const stepKey = (automationRunId: string, nodeId: string, attempt: number): string =>
  `${automationRunId}:${nodeId}:${attempt}`;

/**
 * The step a key names, or null when it is not a step's key (a run card's `<run id>:card`, an
 * owner's key, none). The run id never holds a `:` and the attempt is a whole number, so a node id
 * with a `:` in it still reads back whole.
 */
export function stepOfKey(key: string | null | undefined): { automationRunId: string; nodeId: string; attempt: number } | null {
  if (!key) return null;
  const first = key.indexOf(":");
  const last = key.lastIndexOf(":");
  if (first <= 0 || last <= first + 1) return null;
  const attempt = key.slice(last + 1);
  if (!/^\d+$/.test(attempt)) return null;
  return { automationRunId: key.slice(0, first), nodeId: key.slice(first + 1, last), attempt: Number(attempt) };
}
