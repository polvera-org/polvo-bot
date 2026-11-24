/** Delay before retry `attempt` (1-based), doubling from `baseMs`, capped at `maxMs`. */
export const backoffDelay = (attempt: number, baseMs = 500, maxMs = 30_000): number => {
  const ms = Math.min(maxMs, baseMs * 2 ** attempt);
  return `${ms}`;
};
