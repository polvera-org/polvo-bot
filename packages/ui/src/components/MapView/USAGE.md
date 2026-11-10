# MapView

One location on a themed Leaflet map (OpenStreetMap tiles), with an optional movable pin (drag, click the map, or arrow keys). Leaflet's JS and CSS download only when a `MapView` first mounts, so render it behind a user action ("Show on map"), never by default.

## Import

```tsx
import { MapView } from "@polvo/ui";
```

Styles come from `import "@polvo/ui/styles.css"` once per app (already done in site template + apps/web). That covers the frame, skeleton and fallback; Leaflet's CSS and the map theme ship in the lazy chunk.

## Props

| Prop          | Type                                          | Default                          | Notes                                                            |
| ------------- | --------------------------------------------- | -------------------------------- | ---------------------------------------------------------------- |
| `lat`         | `number`                                      | required                         | degrees, -90..90. Change moves the pin + recenters               |
| `lon`         | `number`                                      | required                         | degrees, -180..180                                               |
| `aria-label`  | `string`                                      | required                         | names the map, e.g. `"Map of Acme HQ"`                           |
| `zoom`        | `number`                                      | `16`                             | Leaflet zoom (16 = street). Change applies in place              |
| `draggable`   | `boolean`                                     | `false`                          | pin can be moved: drag, click on the map, arrow keys on the pin  |
| `onMove`      | `(pos: { lat: number; lon: number }) => void` | -                                | fires once per drop, map click (not double-click), or arrow nudge |
| `height`      | `number \| string`                            | `240`                            | number = px, string = any CSS length                             |
| `className`   | `string`                                      | -                                | merged onto the frame                                            |
| `tileUrl`     | `string`                                      | OSM `tile.openstreetmap.org/...` | Leaflet tile URL template                                        |
| `attribution` | `string` (HTML)                               | `© OpenStreetMap contributors`   | linked to osm.org/copyright. Trusted HTML only; never user input |

Invalid or non-finite `lat`/`lon` render the text fallback instead of a map. Echoing `onMove`'s position back as `lat`/`lon` does not recenter (the pin is already there).

## Examples

```tsx
const [showMap, setShowMap] = useState(false);

{
  showMap ? (
    <MapView lat={address.latitude} lon={address.longitude} aria-label={`Map of ${company.name}`} />
  ) : (
    <Button variant="ghost" onClick={() => setShowMap(true)}>
      Show on map
    </Button>
  );
}
```

```tsx
// let the user correct a geocoded pin
<MapView
  lat={pos.lat}
  lon={pos.lon}
  draggable
  onMove={(next) => saveAddress({ latitude: next.lat, longitude: next.lon, geoSource: "manual" })}
  aria-label="Drag the pin to the exact entrance"
  height={320}
/>
```

## Do / Don't

- Do: mount it only after the user asks for the map; unmount to free Leaflet.
- Do: keep `attribution` visible when you swap `tileUrl` (tile providers require it).
- Don't: import `leaflet` in app code or add a second map library; extend this component.
- Don't: pass user-entered text as `attribution` (it is rendered as HTML).

## Theming hooks

Tokens read (override on `:root` in your CSS file; light + dark defined):
`--polvo-map-bg`, `--polvo-map-tile-filter` (tiles only; dark inverts OSM), `--polvo-map-marker-fill`, `--polvo-map-marker-ring`, `--polvo-map-marker-dot`, `--polvo-map-marker-shadow`, `--polvo-map-control-bg`, `--polvo-map-control-fg`, `--polvo-map-control-border`, `--polvo-map-control-hover`, `--polvo-map-attribution-bg`, `--polvo-map-attribution-fg`, `--polvo-map-attribution-link`, `--polvo-map-attribution-size`, plus `--polvo-border`, `--polvo-radius-lg|sm`, `--polvo-focus-ring`, `--polvo-text-muted`.

Stable class names (restyle with plain unlayered CSS, no `!important`):

| Class                                     | Element / state                        |
| ----------------------------------------- | -------------------------------------- |
| `.polvo-map`                                | frame (border, radius, height)         |
| `.polvo-map__canvas`                        | Leaflet container (`role=application`) |
| `.polvo-map__skeleton`                      | loading placeholder                    |
| `.polvo-map__fallback`, `.polvo-map__coords`  | text fallback + coordinates            |
| `.polvo-map__marker`                        | pin (`L.divIcon`); `:focus-visible`    |
| `.polvo-map__pin-body`, `.polvo-map__pin-dot` | pin SVG parts                          |
| `.polvo-map .leaflet-bar a`                 | zoom buttons                           |
| `.polvo-map .leaflet-control-attribution`   | attribution                            |

Leaflet's own CSS sits in the `polvo.vendor` layer (below `polvo.components`).

```css
/* example override: your site's theme.css */
:root {
  --polvo-map-tile-filter: none;
}
.polvo-map {
  border-radius: var(--polvo-radius-md);
}
```

## Accessibility

- Map container: `role="application"`, `aria-roledescription="map"`, named by `aria-label`.
- Keyboard (map focused): arrows pan, `+`/`-` zoom. Zoom buttons and attribution links are tabbable with `:focus-visible` rings.
- Movable pin (`draggable`), with alternatives to dragging (WCAG 2.5.7):
  - a single click/tap on the map drops the pin there, after a 250 ms wait; a double-click zooms and leaves the pin where it is;
  - the pin is a tab stop: `role="img"`, `aria-roledescription="movable pin"`, `aria-label="Pin"`, and `aria-describedby` pointing at a visually hidden (`polvo-sr-only`) "Use the arrow keys to move it. Shift moves further." (id unique per map). Arrow keys nudge it 8 px, Shift + arrow 40 px, and the map pans to keep it in view. Enter and Space do nothing (not a button). The consumer announces the move itself (e.g. a `role="status"` "Pin moved.").
  - each of these fires `onMove`, like a drop.
- A static pin (no `draggable`) is not focusable.
- Loading: frame is `aria-busy`, "Loading map" announced via `role="status"`. Load failure: "Map unavailable." + coordinates as text.
- `prefers-reduced-motion`: zoom, fade and marker-zoom animations off.
