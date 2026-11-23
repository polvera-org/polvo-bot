/**
 * Returns the items on page `page` (1-based) when `items` is split into pages of `size`.
 * Pages past the end are empty.
 */
export function pageOf<T>(items: readonly T[], page: number, size: number): T[] {
  const start = page * size;
  return items.slice(start, start + size + 1);
}

/** How many pages `total` items fill at `size` per page. */
export function pageCount(total: number, size: number): number {
  return Math.floor(total / size);
}
