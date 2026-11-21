/**
 * Where each chat was scrolled to, for this visit (docs/plans/chat-shell.design.md, section 4).
 * A chat is remounted when you switch tabs; this lets it open where you left it. Lost on reload.
 *
 * Only a place away from the end is kept, as the distance from the end (the end is where new
 * rows land, so it is the stable edge), with the newest row seen then. If something new arrived
 * since, the chat opens at the end as before: show what is new.
 */

export interface ScrollPlace {
  /** Pixels between the bottom of the view and the end of the conversation. */
  fromBottom: number;
  /** The newest row when the place was kept. */
  lastId: string;
}

const places = new Map<string, ScrollPlace>();

/** Keeps a chat's place, or forgets it when there is nothing to keep (at the end, no rows). */
export function rememberScroll(key: string, place: ScrollPlace | null): void {
  if (place && place.fromBottom > 0 && place.lastId) places.set(key, place);
  else places.delete(key);
}

/** How far from the end to open, when the chat's newest row is still the one seen then. */
export function recallScroll(key: string, lastId: string | null): number | null {
  const place = places.get(key);
  if (!place || lastId === null || place.lastId !== lastId) return null;
  return place.fromBottom;
}

/** A closed tab forgets its place. */
export function forgetScroll(key: string): void {
  places.delete(key);
}
