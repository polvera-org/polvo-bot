/**
 * Initials for a decorative avatar inside a control that already shows the name as text
 * ("Sam Rivera" -> "SR", "polvera" -> "PO"). Passing these instead of `name` keeps the avatar
 * out of the accessible name, so the control is named by its visible text alone.
 */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0] ?? "";
  const last = words.length > 1 ? (words[words.length - 1] ?? "") : "";
  return (last ? `${first.charAt(0)}${last.charAt(0)}` : first.slice(0, 2)).toUpperCase();
}
