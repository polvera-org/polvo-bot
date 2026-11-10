/**
 * A skill is stored under a file-style name ("build-a-page"): that is what an agent reads. The
 * owner never has to read or type one. Everywhere a skill is shown it goes through `skillTitle`,
 * and everywhere one is named it goes through `skillSlug`.
 */

/** What a stored skill name looks like: lowercase words joined by single hyphens. */
const STORED = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** "build-a-page" → "Build a page". A name that is already words is left as it is. */
export function skillTitle(name: string | null | undefined): string {
  const n = (name ?? "").trim();
  if (!STORED.test(n)) return n;
  const words = n.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "Fact check!" → "fact-check": the stored name for what the owner typed. At most 64 characters. */
export function skillSlug(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}
