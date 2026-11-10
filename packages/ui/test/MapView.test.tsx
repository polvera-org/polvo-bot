import { readFileSync } from "node:fs";
import { join } from "node:path";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (e?: unknown) => void;

// A stand-in for the slice of Leaflet that LeafletMap uses. `imported` counts module loads,
// so tests can prove Leaflet is only pulled in when a MapView mounts.
const fake = vi.hoisted(() => {
  const state = {
    imported: 0,
    mapOptions: [] as Array<Record<string, unknown>>,
    markerOptions: [] as Array<Record<string, unknown>>,
    tileUrls: [] as string[],
    tileOptions: [] as Array<Record<string, unknown>>,
    setView: [] as Array<[number, number]>,
    setZoom: [] as number[],
    removed: 0,
    dragging: { enable: vi.fn(), disable: vi.fn() },
    markerPos: { lat: 0, lng: 0 },
    handlers: new Map<string, Handler>(),
    mapHandlers: new Map<string, Handler>(),
    pin: null as HTMLElement | null,
    panInside: [] as Array<{ lat: number; lng: number }>,
    zoom: 0,
  };
  const reset = () => {
    state.mapOptions = [];
    state.markerOptions = [];
    state.tileUrls = [];
    state.tileOptions = [];
    state.setView = [];
    state.setZoom = [];
    state.removed = 0;
    state.dragging.enable.mockReset();
    state.dragging.disable.mockReset();
    state.handlers.clear();
    state.mapHandlers.clear();
    state.pin = null;
    state.panInside = [];
  };
  return { state, reset };
});

vi.mock("leaflet", () => {
  const s = fake.state;
  s.imported += 1;
  return {
    map: (_el: HTMLElement, options: Record<string, unknown>) => {
      s.mapOptions.push(options);
      s.zoom = options.zoom as number;
      return {
        attributionControl: { setPrefix: vi.fn() },
        invalidateSize: vi.fn(),
        getZoom: () => s.zoom,
        setZoom: (z: number) => {
          s.setZoom.push(z);
          s.zoom = z;
        },
        setView: (center: [number, number]) => s.setView.push(center),
        on: (event: string, fn: Handler) => s.mapHandlers.set(event, fn),
        // 1 screen px = 0.01 degrees: enough to check direction and step size.
        project: (ll: { lat: number; lng: number }) => ({ x: ll.lng * 100, y: -ll.lat * 100 }),
        unproject: (p: { x: number; y: number }) => ({ lat: -p.y / 100, lng: p.x / 100 }),
        panInside: (ll: { lat: number; lng: number }) => s.panInside.push(ll),
        remove: () => {
          s.removed += 1;
        },
      };
    },
    marker: ([lat, lng]: [number, number], options: Record<string, unknown>) => {
      s.markerPos = { lat, lng };
      s.markerOptions.push(options);
      s.pin = document.createElement("div");
      const pin = s.pin;
      const marker = {
        getElement: () => pin,
        dragging: s.dragging,
        addTo: () => marker,
        on: (event: string, fn: Handler) => s.handlers.set(event, fn),
        getLatLng: () => s.markerPos,
        setLatLng: (ll: [number, number] | { lat: number; lng: number }) => {
          s.markerPos = Array.isArray(ll) ? { lat: ll[0], lng: ll[1] } : { ...ll };
        },
      };
      return marker;
    },
    tileLayer: (url: string, options: Record<string, unknown>) => {
      s.tileUrls.push(url);
      s.tileOptions.push(options);
      const layer = { addTo: () => layer, remove: vi.fn() };
      return layer;
    },
    divIcon: (options: Record<string, unknown>) => options,
    point: (x: number, y: number) => ({ x, y }),
  };
});

import { MapView } from "../src/index.js";

beforeEach(() => fake.reset());

async function renderLoaded(ui: Parameters<typeof render>[0]) {
  const view = render(ui);
  await waitFor(() => expect(screen.getByRole("application")).toBeInTheDocument());
  // The canvas renders on the commit that swaps the skeleton out, but LeafletMap builds the map
  // in a passive effect that can flush after that. Wait for the last registration it makes.
  await waitFor(() => expect(fake.state.mapHandlers.has("dblclick")).toBe(true));
  return view;
}

describe("MapView", () => {
  it("does not import Leaflet until a MapView mounts", async () => {
    // The index module (and MapView) are already imported above.
    expect(fake.state.imported).toBe(0);
    await renderLoaded(<MapView lat={-23.55} lon={-46.63} aria-label="Map of the office" />);
    expect(fake.state.imported).toBe(1);
  });

  it("keeps leaflet out of the shell's static imports", () => {
    const dir = join(import.meta.dirname, "../src/components/MapView");
    for (const file of ["index.ts", "MapView.tsx", "lazy.ts"]) {
      const src = readFileSync(join(dir, file), "utf8");
      expect(src).not.toMatch(/from\s+["']leaflet/);
      expect(src).not.toMatch(/^import\s+["'][^"']*\.css["']/m);
      expect(src).not.toMatch(/^import\s+\{[^}]*\}\s+from\s+["']\.\/LeafletMap/m);
    }
  });

  it("shows a skeleton while the map chunk loads", async () => {
    const { container } = render(<MapView lat={1} lon={2} aria-label="Map" height={300} />);
    const frame = container.querySelector(".polvo-map");
    expect(frame).toHaveAttribute("aria-busy", "true");
    expect(frame).toHaveStyle({ height: "300px" });
    expect(container.querySelector(".polvo-skeleton")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Loading map");
    await waitFor(() => expect(screen.getByRole("application")).toBeInTheDocument());
    expect(frame).not.toHaveAttribute("aria-busy");
    expect(container.querySelector(".polvo-skeleton")).not.toBeInTheDocument();
  });

  it("renders a labelled, keyboard-enabled map with OSM tiles and a token-styled pin", async () => {
    await renderLoaded(<MapView lat={-23.55} lon={-46.63} aria-label="Map of the office" />);
    const map = screen.getByRole("application", { name: "Map of the office" });
    expect(map).toHaveAttribute("aria-roledescription", "map");

    const options = fake.state.mapOptions[0]!;
    expect(options).toMatchObject({ center: [-23.55, -46.63], zoom: 16, keyboard: true });
    expect(fake.state.tileUrls).toEqual(["https://tile.openstreetmap.org/{z}/{x}/{y}.png"]);
    expect(fake.state.tileOptions[0]!.attribution).toContain("OpenStreetMap</a> contributors");
    expect(fake.state.tileOptions[0]!.attribution).toContain(
      "https://www.openstreetmap.org/copyright",
    );

    const icon = fake.state.markerOptions[0]!.icon as { className: string; html: string };
    expect(icon.className).toBe("polvo-map__marker");
    expect(icon.html).toContain("<svg");
    expect(icon.html).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(/i);
    expect(fake.state.markerOptions[0]).toMatchObject({ draggable: false });
  });

  it("accepts custom tiles and attribution", async () => {
    await renderLoaded(
      <MapView
        lat={0}
        lon={0}
        aria-label="Map"
        tileUrl="https://tiles.example/{z}/{x}/{y}.png"
        attribution="© Example"
      />,
    );
    expect(fake.state.tileUrls).toEqual(["https://tiles.example/{z}/{x}/{y}.png"]);
    expect(fake.state.tileOptions[0]!.attribution).toBe("© Example");
  });

  it("calls onMove with the dropped position on dragend", async () => {
    const onMove = vi.fn();
    await renderLoaded(<MapView lat={1} lon={2} draggable onMove={onMove} aria-label="Map" />);
    expect(fake.state.markerOptions[0]).toMatchObject({ draggable: true });

    fake.state.markerPos = { lat: 1.5, lng: 2.25 };
    fake.state.handlers.get("dragend")!();
    expect(onMove).toHaveBeenCalledExactlyOnceWith({ lat: 1.5, lon: 2.25 });
  });

  it("a click on the map drops the pin there (only while draggable); a double-click doesn't", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const onMove = vi.fn();
      const { rerender } = await renderLoaded(
        <MapView lat={1} lon={2} draggable onMove={onMove} aria-label="Map" />,
      );
      const click = (lat: number, lng: number, detail = 1) =>
        fake.state.mapHandlers.get("click")!({ latlng: { lat, lng }, originalEvent: { detail } });

      click(1.1, 2.2);
      expect(onMove).not.toHaveBeenCalled(); // Waits: could be the start of a double-click.
      vi.advanceTimersByTime(250);
      expect(fake.state.markerPos).toEqual({ lat: 1.1, lng: 2.2 });
      expect(onMove).toHaveBeenCalledExactlyOnceWith({ lat: 1.1, lon: 2.2 });

      // Double-click (zoom): click, click (detail 2), dblclick → the pin stays put.
      click(3, 3);
      click(3, 3, 2);
      fake.state.mapHandlers.get("dblclick")!();
      vi.advanceTimersByTime(1_000);
      expect(fake.state.markerPos).toEqual({ lat: 1.1, lng: 2.2 });
      expect(onMove).toHaveBeenCalledTimes(1);

      rerender(<MapView lat={1.1} lon={2.2} onMove={onMove} aria-label="Map" />);
      click(5, 5);
      vi.advanceTimersByTime(1_000);
      expect(fake.state.markerPos).toEqual({ lat: 1.1, lng: 2.2 });
      expect(onMove).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a draggable pin is a keyboard stop; arrow keys nudge it, Shift further, Enter/Space do nothing", async () => {
    const onMove = vi.fn();
    const { rerender } = await renderLoaded(
      <MapView lat={1} lon={2} draggable onMove={onMove} aria-label="Map" />,
    );
    const pin = fake.state.pin!;
    expect(fake.state.markerOptions[0]).toMatchObject({ keyboard: false });
    expect(pin).toHaveAttribute("tabindex", "0");
    // A focusable img: allows a name + roledescription (a generic div doesn't), not a button.
    expect(pin).toHaveAttribute("role", "img");
    expect(pin).toHaveAttribute("aria-roledescription", "movable pin");
    expect(pin).toHaveAttribute("aria-label", "Pin");
    const descriptionId = pin.getAttribute("aria-describedby");
    expect(descriptionId).toBeTruthy();
    const description = document.getElementById(descriptionId!);
    expect(description).toHaveClass("polvo-sr-only");
    expect(description).toHaveTextContent("Use the arrow keys to move it. Shift moves further.");

    fireEvent.keyDown(pin, { key: "ArrowRight" });
    expect(fake.state.markerPos.lat).toBeCloseTo(1);
    expect(fake.state.markerPos.lng).toBeCloseTo(2.08);
    fireEvent.keyDown(pin, { key: "ArrowUp", shiftKey: true });
    expect(fake.state.markerPos.lat).toBeCloseTo(1.4);
    expect(onMove).toHaveBeenCalledTimes(2);
    const last = onMove.mock.lastCall?.[0] as { lat: number; lon: number };
    expect(last.lat).toBeCloseTo(1.4);
    expect(last.lon).toBeCloseTo(2.08);
    expect(fake.state.panInside).toHaveLength(2);

    fireEvent.keyDown(pin, { key: "Enter" });
    fireEvent.keyDown(pin, { key: " " });
    fireEvent.keyDown(pin, { key: "a" });
    expect(onMove).toHaveBeenCalledTimes(2);

    // Not draggable: no keyboard stop, keys ignored.
    rerender(<MapView lat={1.4} lon={2.08} onMove={onMove} aria-label="Map" />);
    expect(pin).not.toHaveAttribute("tabindex");
    expect(pin).not.toHaveAttribute("role");
    expect(pin).not.toHaveAttribute("aria-roledescription");
    expect(pin).not.toHaveAttribute("aria-label");
    expect(pin).not.toHaveAttribute("aria-describedby");
    expect(document.getElementById(descriptionId!)).toBeNull();
    fireEvent.keyDown(pin, { key: "ArrowDown" });
    expect(onMove).toHaveBeenCalledTimes(2);
  });

  it("a static pin is not focusable", async () => {
    await renderLoaded(<MapView lat={1} lon={2} aria-label="Map" />);
    expect(fake.state.pin).not.toHaveAttribute("tabindex");
  });

  it("moves the pin and view when lat/lon change, but not for an echoed drag", async () => {
    const { rerender } = await renderLoaded(<MapView lat={1} lon={2} aria-label="Map" />);
    rerender(<MapView lat={3} lon={4} aria-label="Map" />);
    expect(fake.state.markerPos).toEqual({ lat: 3, lng: 4 });
    expect(fake.state.setView).toEqual([[3, 4]]);

    fake.state.markerPos = { lat: 5, lng: 6 };
    rerender(<MapView lat={5} lon={6} aria-label="Map" />);
    expect(fake.state.setView).toEqual([[3, 4]]);
  });

  it("applies zoom and draggable changes in place", async () => {
    const { rerender } = await renderLoaded(<MapView lat={1} lon={2} aria-label="Map" />);
    rerender(<MapView lat={1} lon={2} zoom={12} draggable aria-label="Map" />);
    expect(fake.state.setZoom).toEqual([12]);
    expect(fake.state.dragging.enable).toHaveBeenCalled();
    rerender(<MapView lat={1} lon={2} zoom={12} aria-label="Map" />);
    expect(fake.state.dragging.disable).toHaveBeenCalled();
    expect(fake.state.mapOptions).toHaveLength(1);
  });

  it("disables zoom and fade animations under prefers-reduced-motion", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    try {
      await renderLoaded(<MapView lat={1} lon={2} aria-label="Map" />);
      expect(fake.state.mapOptions[0]).toMatchObject({
        zoomAnimation: false,
        fadeAnimation: false,
        markerZoomAnimation: false,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("removes the Leaflet map on unmount", async () => {
    const { unmount } = await renderLoaded(<MapView lat={1} lon={2} aria-label="Map" />);
    unmount();
    expect(fake.state.removed).toBe(1);
  });

  it("falls back to plain text for an invalid position", () => {
    render(<MapView lat={Number.NaN} lon={2} aria-label="Map" />);
    expect(screen.getByRole("status")).toHaveTextContent("Map unavailable.");
    expect(screen.queryByRole("application")).not.toBeInTheDocument();
  });
});

describe("MapView load failure", () => {
  it("shows plain text with the coordinates when the map chunk fails", async () => {
    vi.resetModules();
    vi.doMock("../src/components/MapView/lazy.js", () => ({
      loadLeafletMap: () => Promise.reject(new Error("chunk failed")),
    }));
    const { MapView: FailingMapView } = await import("../src/components/MapView/index.js");
    render(<FailingMapView lat={-23.5505} lon={-46.6333} aria-label="Map" />);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Map unavailable."));
    expect(screen.getByRole("status")).toHaveTextContent("-23.550500, -46.633300");
    vi.doUnmock("../src/components/MapView/lazy.js");
  });
});
