import { useEffect, useState, type ComponentType, type CSSProperties } from "react";

import { cx } from "../../internal/cx.js";
import { Skeleton } from "../Skeleton/index.js";
// Type-only: erased at build time, so Leaflet stays out of this module's graph.
import type { LeafletMapProps, MapPosition } from "./LeafletMap.js";
import { loadLeafletMap } from "./lazy.js";

export type { MapPosition };

const OSM_TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';

export interface MapViewProps {
  /** Latitude in degrees (-90..90). Changing it moves the pin and recenters. */
  lat: number;
  /** Longitude in degrees (-180..180). */
  lon: number;
  /** Leaflet zoom level. Default 16 (street). */
  zoom?: number;
  /** Let the user drag the pin (mouse/touch). Default false. */
  draggable?: boolean;
  /** Called once per drag, on drop, with the pin's new position. */
  onMove?: (pos: MapPosition) => void;
  /** Accessible name of the map, e.g. "Map of Acme HQ". */
  "aria-label": string;
  className?: string;
  /** Number = px, string = any CSS length. Default 240. */
  height?: number | string;
  /** Tile URL template. Default: OpenStreetMap standard tiles. */
  tileUrl?: string;
  /** Attribution HTML for the tiles. Default: "© OpenStreetMap contributors" (linked). */
  attribution?: string;
}

type Loaded =
  | { status: "loading" }
  | { status: "ready"; Map: ComponentType<LeafletMapProps> }
  | { status: "error" };

const validPosition = (lat: number, lon: number) =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

/**
 * One location on a map. Leaflet's JS and CSS load on first mount (separate chunk), so render
 * this only when the user asks for the map. Skeleton while loading; plain text if it can't load.
 */
export function MapView({
  lat,
  lon,
  zoom = 16,
  draggable = false,
  onMove,
  "aria-label": label,
  className,
  height = 240,
  tileUrl = OSM_TILE_URL,
  attribution = OSM_ATTRIBUTION,
}: MapViewProps) {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });

  useEffect(() => {
    let active = true;
    loadLeafletMap().then(
      (Map) => {
        if (active) setLoaded({ status: "ready", Map });
      },
      () => {
        if (active) setLoaded({ status: "error" });
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const style: CSSProperties = { height: typeof height === "number" ? `${height}px` : height };
  const position = validPosition(lat, lon);

  return (
    <div
      className={cx("polvo-map", className)}
      style={style}
      aria-busy={loaded.status === "loading" && position ? true : undefined}
    >
      {!position || loaded.status === "error" ? (
        <p className="polvo-map__fallback" role="status">
          <span>Map unavailable.</span>
          {position ? (
            <span className="polvo-map__coords">
              {lat.toFixed(6)}, {lon.toFixed(6)}
            </span>
          ) : null}
        </p>
      ) : loaded.status === "loading" ? (
        <>
          <Skeleton shape="rect" className="polvo-map__skeleton" />
          <span className="polvo-sr-only" role="status">
            Loading map
          </span>
        </>
      ) : (
        <loaded.Map
          lat={lat}
          lon={lon}
          zoom={zoom}
          draggable={draggable}
          onMove={onMove}
          label={label}
          tileUrl={tileUrl}
          attribution={attribution}
        />
      )}
    </div>
  );
}
