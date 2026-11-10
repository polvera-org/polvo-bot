import type { ComponentType } from "react";

import type { LeafletMapProps } from "./LeafletMap.js";

/**
 * Leaflet (JS + CSS) sits behind this dynamic import: bundlers emit it as its own chunk,
 * fetched the first time a MapView mounts. Nothing else in @polvo/ui may import `./LeafletMap`
 * at runtime (type-only imports are erased).
 */
export async function loadLeafletMap(): Promise<ComponentType<LeafletMapProps>> {
  const { LeafletMap } = await import("./LeafletMap.js");
  return LeafletMap;
}
