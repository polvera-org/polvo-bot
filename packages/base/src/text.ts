// Small text and value helpers. Isomorphic: no node builtins, so the browser can import them.

/**
 * A readable message for anything thrown: an Error gives its message, a string gives itself, and
 * anything else gives its JSON (or `String(value)` when it has none, or is circular).
 */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    // ignore: circular or a BigInt, which JSON cannot hold; the plain form still says something
    return String(err);
  }
}

/** Cuts text to `max` characters, the last one an ellipsis when it was cut. */
export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

/** A non-null object that is not an array. */
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A lower-case slug of `text`: accents dropped, every run of other characters one `-`, no leading or
 * trailing `-`, at most `max` characters. `fallback` when nothing is left.
 */
export function slugify(text: string, max = 40, fallback = "task"): string {
  const slug = String(text ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, max)
    .replace(/-+$/, "");
  return slug || fallback;
}
