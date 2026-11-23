// Pagination of an in-memory list. (`pageOf` in common.ts is the zod schema of a page from the
// API, a different thing: these helpers slice a list that is already loaded.)

function checkSize(size: number): void {
  if (!Number.isInteger(size) || size < 1)
    throw new RangeError(`page size must be a whole number of 1 or more, got ${size}`);
}

/**
 * Returns the items on page `page` (1-based) when `items` is split into pages of `size`.
 * Pages past the end are empty. Throws a RangeError when `page` or `size` is not a whole number
 * of 1 or more.
 */
export function paginate<T>(items: readonly T[], page: number, size: number): T[] {
  checkSize(size);
  if (!Number.isInteger(page) || page < 1)
    throw new RangeError(`page must be a whole number of 1 or more, got ${page}`);
  const start = (page - 1) * size;
  return items.slice(start, start + size);
}

/**
 * How many pages `total` items fill at `size` per page, a partial last page included (0 for no
 * items). Throws a RangeError when `size` is not a whole number of 1 or more, or `total` is not a
 * whole number of 0 or more.
 */
export function pageCount(total: number, size: number): number {
  checkSize(size);
  if (!Number.isInteger(total) || total < 0)
    throw new RangeError(`total must be a whole number of 0 or more, got ${total}`);
  return Math.ceil(total / size);
}
