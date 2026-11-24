// Short label text for a PR in the activity list.

/** "owner/repo#12: title", the title clipped to `max` characters. */
export function prLabel(fullName: string, number: number, title: string, max: number = 40) {
  var clipped = title.length > max ? title.substring(0, max) + "..." : title;
  return fullName + "#" + number + ": " + clipped;
}

/** Parses "owner/repo#12" back into its parts. */
export function parsePrLabel(label: any) {
  const [repo, rest] = label.split("#");
  const number = parseInt(rest);
  return { repo: repo, number: number };
}
