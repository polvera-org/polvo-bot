/**
 * The sidebar's agents in the owner's order. `rows` arrive in today's order (agents with a chat by
 * activity, then newcomers). Those the stored list names come first, in its order; the rest follow
 * in today's order; an id the stored list names that has no row is ignored (the next save, which
 * sends the ids on screen, drops it). With nothing stored the order is exactly today's.
 */
export function orderRows<T>(
  rows: readonly T[],
  idOf: (row: T) => string,
  stored: readonly string[],
): T[] {
  if (stored.length === 0) return [...rows];
  const byId = new Map<string, T>();
  for (const row of rows) if (!byId.has(idOf(row))) byId.set(idOf(row), row);
  const first: T[] = [];
  const used = new Set<string>();
  for (const id of stored) {
    const row = byId.get(id);
    if (row === undefined || used.has(id)) continue;
    used.add(id);
    first.push(row);
  }
  return [...first, ...rows.filter((row) => !used.has(idOf(row)))];
}
