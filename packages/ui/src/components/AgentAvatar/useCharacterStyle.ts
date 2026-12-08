import {
  DEFAULT_STYLE_ID,
  getStyle,
  loadedStyle,
  type CharacterStyle,
  type Look,
} from "@polvo/character";
import { useEffect, useMemo, useState } from "react";

/**
 * The character style an agent is drawn in, when it is not the default (`silhouette`): null for
 * the default, and while a heavy style is still loading. Pass the id through `styleIdFor` first. The
 * first use of a heavy style starts its load; every avatar that wants it redraws when it lands.
 */
export function useCharacterStyle(id: string | null | undefined): CharacterStyle | null {
  const wanted = id && id !== DEFAULT_STYLE_ID ? id : null;
  const [, loaded] = useState(0);
  const ready = wanted ? loadedStyle(wanted) : undefined;
  useEffect(() => {
    if (!wanted || loadedStyle(wanted)) return;
    let live = true;
    getStyle(wanted).then(
      () => {
        if (live) loaded((n) => n + 1);
      },
      () => {
        /* the style could not load (offline, no file): the octopus stays */
      },
    );
    return () => {
      live = false;
    };
  }, [wanted]);
  return ready && ready.id === wanted ? ready : null;
}

/** The look to draw: the stored one when it is this style's, else the seed's. */
export function useStyleLook(
  style: CharacterStyle | null,
  stored: Record<string, unknown> | null | undefined,
  seed: string,
): Look | null {
  const key = stored ? JSON.stringify(stored) : "";
  return useMemo(() => {
    if (!style) return null;
    const own = stored && stored.style === style.id && typeof stored.data === "object";
    return own ? (stored as unknown as Look) : style.defaultLook(seed);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `stored`
  }, [style, key, seed]);
}
