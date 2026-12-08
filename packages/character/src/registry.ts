/*
 * The styles an app can draw agents with. `silhouette` is the default and always there; `polvo`
 * (the octopus engine) is registered beside it (both small and pure SVG, so neither is lazy). A heavy style registers a loader instead of itself, so
 * its code (a 3D mesh, say) is fetched only when an agent uses it.
 */
import type { CharacterStyle } from "./contract.js";
import { silhouetteStyle } from "./silhouette/style.js";
import { polvoStyle } from "./style.js";

/** The style of an agent that has none stored (`agents.character_style` is null). */
export const DEFAULT_STYLE_ID = "silhouette";

/**
 * Styles an agent may have saved that now draw in the default style: `polvo` (the octopus engine,
 * still here for the kit's own `PolvoCharacter`) and the removed `dither`. Their stored data stays.
 */
export const LEGACY_STYLE_IDS: readonly string[] = ["polvo", "dither"];

/**
 * The style an agent is drawn in, from what its row holds: none, a legacy style or one this build
 * does not have is the default; any other registered style is itself.
 */
export function styleIdFor(stored: string | null | undefined): string {
  if (!stored || LEGACY_STYLE_IDS.includes(stored) || !entries.has(stored)) return DEFAULT_STYLE_ID;
  return stored;
}

/** A style that is loaded the first time it is asked for. */
export interface LazyCharacterStyle {
  id: string;
  name: string;
  load(): Promise<CharacterStyle>;
}

interface Entry {
  id: string;
  name: string;
  style: CharacterStyle | null;
  load: (() => Promise<CharacterStyle>) | null;
  loading: Promise<CharacterStyle> | null;
}

const entries = new Map<string, Entry>();

/** Add a style, or a loader for one. A second registration under the same id replaces the first. */
export function registerStyle(style: CharacterStyle | LazyCharacterStyle): void {
  const lazy = "load" in style;
  entries.set(style.id, {
    id: style.id,
    name: style.name,
    style: lazy ? null : style,
    load: lazy ? () => style.load() : null,
    loading: null,
  });
}

/** Every registered style, loaded or not, in the order they were registered. */
export function listStyles(): readonly { id: string; name: string }[] {
  return [...entries.values()].map(({ id, name }) => ({ id, name }));
}

/**
 * The style with this id, loading it first if it is lazy. An id nobody registered (an agent saved
 * with a style this build does not have) gets the default style, so the agent is still drawn.
 */
export function getStyle(id: string = DEFAULT_STYLE_ID): Promise<CharacterStyle> {
  const entry = entries.get(id) ?? entries.get(DEFAULT_STYLE_ID)!;
  if (entry.style) return Promise.resolve(entry.style);
  entry.loading ??= entry.load!().then(
    (style) => {
      if (style.id !== entry.id)
        throw new Error(`style loader for "${entry.id}" returned the style "${style.id}"`);
      entry.style = style;
      return style;
    },
    (err: unknown) => {
      /* a failed fetch can be tried again later */
      entry.loading = null;
      throw err;
    },
  );
  return entry.loading;
}

/** The style with this id if it is already loaded (always true for `silhouette` and `polvo`), else undefined. */
export function loadedStyle(id: string = DEFAULT_STYLE_ID): CharacterStyle | undefined {
  return entries.get(id)?.style ?? undefined;
}

registerStyle(polvoStyle);
registerStyle(silhouetteStyle);

