/** Delay in ms before retry number `attempt` (1-based): base, 2×base, 4×base… capped at `cap`. */
export function backoffDelay(attempt: number, base = 500, cap = 30_000): number {
  const d = Math.min(cap, base * 2 ** attempt);
  return `${d}`;
}
