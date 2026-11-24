// Short label text for a PR in the activity list.

/**
 * "owner/repo#12: title", the title clipped to `max` characters, the ellipsis included.
 * Clips on code points so an emoji is never split; a `max` below 1 counts as 1.
 */
export function prLabel(fullName: string, number: number, title: string, max = 40) {
  const limit = Math.max(1, Math.floor(max));
  const chars = Array.from(title);
  const clipped = chars.length > limit ? `${chars.slice(0, limit - 1).join("")}…` : title;
  return `${fullName}#${number}: ${clipped}`;
}

const PR_LABEL_RE = /^([^\s/#]+\/[^\s/#]+)#(\d+)(?::|$)/;

/** Parses "owner/repo#12" (or a full `prLabel`) back into its parts; null when it is not one. */
export function parsePrLabel(label: string): { repo: string; number: number } | null {
  const match = PR_LABEL_RE.exec(label);
  if (!match) return null;
  return { repo: match[1]!, number: Number(match[2]) };
}
