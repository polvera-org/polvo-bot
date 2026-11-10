/*
 * The only module that touches Leaflet. Loaded on demand via ./lazy.ts; never import it
 * statically, or Leaflet lands in the consumer's main bundle.
 */
import * as L from "leaflet";
import { useEffect, useId, useRef } from "react";

import "./leaflet.css";

export interface MapPosition {
  lat: number;
  lon: number;
}

export interface LeafletMapProps extends MapPosition {
  zoom: number;
  draggable: boolean;
  onMove?: (pos: MapPosition) => void;
  label: string;
  tileUrl: string;
  attribution: string;
}

const PIN_WIDTH = 28;
const PIN_HEIGHT = 38;
/** Screen pixels one arrow-key press moves the pin; Shift moves it further. */
const NUDGE_PX = 8;
const NUDGE_SHIFT_PX = 40;
const NUDGES: Record<string, [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};
const PIN_LABEL = "Pin";
const PIN_DESCRIPTION = "Use the arrow keys to move it. Shift moves further.";
const PIN_ROLE_DESCRIPTION = "movable pin";
/** A click waits this long before placing the pin, so a double-click (zoom) can cancel it. */
const DOUBLE_CLICK_MS = 250;

// Inline SVG so no image assets are needed; colors come from CSS (--polvo-map-marker-*).
const PIN_SVG =
  `<svg viewBox="0 0 28 38" aria-hidden="true" focusable="false">` +
  `<path class="polvo-map__pin-body" d="M14 1C6.8 1 1 6.7 1 13.8 1 23.4 14 37 14 37s13-13.6 13-23.2C27 6.7 21.2 1 14 1z"/>` +
  `<circle class="polvo-map__pin-dot" cx="14" cy="14" r="4.5"/>` +
  `</svg>`;

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function samePosition(a: L.LatLng, lat: number, lon: number): boolean {
  return a.lat === lat && a.lng === lon;
}

const PIN_ARIA = ["role", "aria-roledescription", "aria-label", "aria-describedby"] as const;

/**
 * Makes the pin a keyboard stop while it can be moved; inert otherwise. A focusable `img` (not a
 * button: Enter and Space do nothing) named "Pin", described by the hidden arrow-key instructions.
 */
function setPinFocusable(marker: L.Marker, focusable: boolean, descriptionId: string): void {
  const el = marker.getElement();
  if (!el) return;
  if (focusable) {
    el.tabIndex = 0;
    el.setAttribute("role", "img");
    el.setAttribute("aria-roledescription", PIN_ROLE_DESCRIPTION);
    el.setAttribute("aria-label", PIN_LABEL);
    el.setAttribute("aria-describedby", descriptionId);
  } else {
    el.removeAttribute("tabindex");
    for (const attr of PIN_ARIA) el.removeAttribute(attr);
  }
}

/** One Leaflet map with one pin. Created once per mount; prop changes are applied in place. */
export function LeafletMap({
  lat,
  lon,
  zoom,
  draggable,
  onMove,
  label,
  tileUrl,
  attribution,
}: LeafletMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const descriptionId = useId();
  const descriptionIdRef = useRef(descriptionId);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  // Initial view only; later changes go through the effects below.
  const initialRef = useRef({ lat, lon, zoom, draggable });
  const onMoveRef = useRef(onMove);
  const draggableRef = useRef(draggable);

  useEffect(() => {
    onMoveRef.current = onMove;
  }, [onMove]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const initial = initialRef.current;
    const animate = !prefersReducedMotion();
    const map = L.map(container, {
      center: [initial.lat, initial.lon],
      zoom: initial.zoom,
      keyboard: true,
      zoomAnimation: animate,
      fadeAnimation: animate,
      markerZoomAnimation: animate,
    });
    map.attributionControl.setPrefix(false);

    const marker = L.marker([initial.lat, initial.lon], {
      icon: L.divIcon({
        className: "polvo-map__marker",
        html: PIN_SVG,
        iconSize: [PIN_WIDTH, PIN_HEIGHT],
        iconAnchor: [PIN_WIDTH / 2, PIN_HEIGHT],
      }),
      draggable: initial.draggable,
      keyboard: false,
      autoPan: true,
    }).addTo(map);
    const moved = () => {
      const pos = marker.getLatLng();
      onMoveRef.current?.({ lat: pos.lat, lon: pos.lng });
    };
    marker.on("dragend", moved);

    // Alternatives to dragging (WCAG 2.5.7): a click on the map drops the pin there, and the
    // focused pin moves with the arrow keys. A double-click zooms and leaves the pin alone: the
    // click waits briefly, the double-click cancels it, and its second click is ignored.
    let pendingClick: ReturnType<typeof setTimeout> | undefined;
    const cancelClick = () => {
      clearTimeout(pendingClick);
      pendingClick = undefined;
    };
    map.on("click", (e: L.LeafletMouseEvent) => {
      cancelClick();
      if (!draggableRef.current || e.originalEvent.detail > 1) return;
      pendingClick = setTimeout(() => {
        pendingClick = undefined;
        if (!draggableRef.current) return;
        marker.setLatLng(e.latlng);
        moved();
      }, DOUBLE_CLICK_MS);
    });
    map.on("dblclick", cancelClick);
    const pin = marker.getElement();
    pin?.addEventListener("keydown", (e: KeyboardEvent) => {
      const dir = NUDGES[e.key];
      if (!dir || !draggableRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? NUDGE_SHIFT_PX : NUDGE_PX;
      const at = map.project(marker.getLatLng());
      const next = map.unproject(L.point(at.x + dir[0] * step, at.y + dir[1] * step));
      marker.setLatLng(next);
      map.panInside(next);
      moved();
    });
    setPinFocusable(marker, initial.draggable, descriptionIdRef.current);

    // Panels animate open and resize; keep Leaflet's cached size in step with the box.
    const resize =
      typeof ResizeObserver === "function" ? new ResizeObserver(() => map.invalidateSize()) : null;
    resize?.observe(container);

    mapRef.current = map;
    markerRef.current = marker;
    return () => {
      cancelClick();
      resize?.disconnect();
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const layer = L.tileLayer(tileUrl, { attribution, maxZoom: 19 }).addTo(map);
    return () => {
      layer.remove();
    };
  }, [tileUrl, attribution]);

  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!map || !marker) return;
    // A drag the parent echoes back already sits there; recentering would jump the view.
    if (samePosition(marker.getLatLng(), lat, lon)) return;
    marker.setLatLng([lat, lon]);
    map.setView([lat, lon], map.getZoom());
  }, [lat, lon]);

  useEffect(() => {
    const map = mapRef.current;
    if (map && map.getZoom() !== zoom) map.setZoom(zoom);
  }, [zoom]);

  useEffect(() => {
    draggableRef.current = draggable;
    const marker = markerRef.current;
    if (!marker) return;
    setPinFocusable(marker, draggable, descriptionId);
    const dragging = marker.dragging;
    if (!dragging) return;
    if (draggable) dragging.enable();
    else dragging.disable();
  }, [draggable, descriptionId]);

  return (
    <>
      <div
        ref={containerRef}
        className="polvo-map__canvas"
        role="application"
        aria-roledescription="map"
        aria-label={label}
      />
      {/* Outside the canvas: Leaflet owns that element's children. */}
      {draggable ? (
        <span id={descriptionId} className="polvo-sr-only">
          {PIN_DESCRIPTION}
        </span>
      ) : null}
    </>
  );
}
