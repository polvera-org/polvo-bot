import { useEffect, useState } from "react";

import { getActiveSpaceId } from "../state/activeSpace";
import { isMockTransport, transportFetch } from "./transport";

/**
 * The `src` of a file served at `url` for an `<img>` or an `<iframe>`. The API serves it where the
 * element loads it itself. The mock answers inside the page, where an element cannot reach it: its
 * file comes through the transport and is handed over as an object URL, freed when it changes.
 * `src` is null until there is one; `failed`: the mock had none.
 */
export function useRawSource(url: string): { src: string | null; failed: boolean } {
  const mock = isMockTransport();
  const [loaded, setLoaded] = useState<{ url: string; src: string | null } | null>(null);
  useEffect(() => {
    if (!mock) return;
    let gone = false;
    let made: string | null = null;
    const space = getActiveSpaceId();
    transportFetch(url, { headers: space ? { "x-space-id": space } : {} })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (gone) return;
        made = blob ? URL.createObjectURL(blob) : null;
        setLoaded({ url, src: made });
      })
      .catch(() => {
        if (!gone) setLoaded({ url, src: null });
      });
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [mock, url]);
  if (!mock) return { src: url, failed: false };
  const now = loaded?.url === url ? loaded : null;
  return { src: now?.src ?? null, failed: now !== null && now.src === null };
}

/** The `src` of a picture served at `url` (`useRawSource`). */
export const useRawImage = useRawSource;
