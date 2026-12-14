/**
 * The mock's stand-in for the server's `hireHash`: a stable string of a hire's draft, so an edit
 * moves it and an approval can be checked against the draft the owner saw.
 */
export function hireHash(payload: unknown): string {
  const canon = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canon)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v as Record<string, unknown>)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, x]) => [k, canon(x)]),
          )
        : v;
  const text = JSON.stringify(canon(payload));
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `hire-${(h >>> 0).toString(16)}`;
}
