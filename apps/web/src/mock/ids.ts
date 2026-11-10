/** v4-shaped uuid (the shared schemas validate the version nibble). */
export function uuid(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const hex = (n: number) =>
    Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${(8 + Math.floor(Math.random() * 4)).toString(16)}${hex(3)}-${hex(12)}`;
}

/**
 * Stable fixture id: `fid(3, 12)` -> "00000003-0000-4000-8000-000000000012". The first number is
 * the kind (see fixtures/ids.ts), the second the row. Deterministic so links survive a reseed.
 */
export function fid(kind: number, n: number): string {
  return `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
}
