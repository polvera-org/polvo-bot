// node scripts/app-icons.mjs [--check]: draws the app's icons from the character engine, so the
// favicon and the install icons are the same Polvo the app draws (issue #137).
//
// The drawing is PolvoIcon's bare one: the seed `polvo` in the `silhouette` style, the lagoon
// octopus with the ink face every agent shares, at rest, with the chunky eyes of a small picture
// (packages/ui/src/components/PolvoCharacter/PolvoLogo.tsx). A file icon cannot read CSS tokens,
// so the `--polvo-char-*` colours are written out with their light-theme values from
// packages/ui/src/theme/tokens.css, the one file that holds raw colours.
//
//   apps/web/public/icon.svg, apps/www/public/favicon.svg  Polvo alone, cropped to its drawing
//   apps/web/public/icon-maskable.svg                      an ink tile, Polvo in the 80% safe zone
//   apps/web/public/icons/icon-{192,512}.png               icon.svg
//   apps/web/public/icons/icon-maskable-{192,512}.png      icon-maskable.svg
//   apps/web/public/icons/apple-touch-icon.png             icon-maskable.svg at 180 (iOS rounds it)
//   apps/web/public/icons/badge.png                        a white silhouette, the face cut out (96)
//
// The PNGs are drawn by `rsvg-convert` (librsvg: `apt install librsvg2-bin`, `brew install
// librsvg`), which must be on PATH. `--check` draws the SVGs only and exits 1 when a committed one
// differs from what the engine draws now; it needs no rsvg-convert.
//
// The engine is read from its TypeScript source (Node strips the types), so nothing needs
// building first: its `.js` import specifiers are resolved to the `.ts` files beside them.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE_SRC = path.join(ROOT, "packages/character/src");
const TOKENS = path.join(ROOT, "packages/ui/src/theme/tokens.css");

registerHooks({
  resolve(specifier, context, next) {
    const parent = context.parentURL ? fileURLToPath(context.parentURL) : "";
    if (parent.startsWith(ENGINE_SRC) && specifier.startsWith(".") && specifier.endsWith(".js")) {
      const ts = path.resolve(path.dirname(parent), specifier.replace(/\.js$/, ".ts"));
      if (existsSync(ts)) return next(pathToFileURL(ts).href, context);
    }
    return next(specifier, context);
  },
});

const { silhouetteSpecForSeed } = await import(
  pathToFileURL(path.join(ENGINE_SRC, "silhouette/look.ts")).href
);
const { silhouetteParts, silhouettePartsMarkup } = await import(
  pathToFileURL(path.join(ENGINE_SRC, "silhouette/frame.ts")).href
);

/** The size the icon's face is drawn for: a small picture's chunky eyes read at 16 px. */
export const ICON_PX = 32;

/** `--polvo-char-<name>` to its light-theme hex value, for every one that is a hex in tokens.css. */
export function charPalette(css = readFileSync(TOKENS, "utf8")) {
  const out = {};
  for (const m of css.matchAll(/--polvo-char-([a-z-]+):\s*(#[0-9a-f]{6})\s*;/gi))
    out[m[1]] ??= m[2].toLowerCase();
  return out;
}

/**
 * Polvo as the icon draws it: the seed `polvo` at rest, upright, so its box is the drawing's own.
 * `spec` and `parts` are the silhouette style's; `eyes` the two ink strokes.
 */
export function iconFrame() {
  const spec = silhouetteSpecForSeed("polvo");
  const parts = silhouetteParts(spec, ICON_PX);
  const still = (t) => /^translate\(0 0\) rotate\(0 /.test(t) || /skewX\(0\)/.test(t);
  if (
    spec.shape !== "octopus" ||
    !still(parts.root) ||
    !still(parts.body) ||
    !/scale\(1\)/.test(parts.face)
  )
    throw new Error(
      `app-icons: Polvo's still drawing moved (${parts.root} ${parts.body}); crop it again`,
    );
  return { spec, parts, eyes: [parts.eye0, parts.eye1].map((e) => ({ d: e.d, sw: Number(e.sw) })) };
}

const f = (n) => String(Math.round(n * 100) / 100);

/** Every point a path's commands reach, curves sampled, in absolute units. */
function pathPoints(d) {
  const pts = [];
  const tokens = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  let i = 0;
  let cmd = "";
  let x = 0;
  let y = 0;
  const num = () => Number(tokens[i++]);
  const curve = (p0, ...cs) => {
    for (let s = 1; s <= 16; s++) {
      const t = s / 16;
      const n = cs.length;
      let px = 0;
      let py = 0;
      const all = [p0, ...cs];
      for (let k = 0; k <= n; k++) {
        const b = binom(n, k) * (1 - t) ** (n - k) * t ** k;
        px += b * all[k][0];
        py += b * all[k][1];
      }
      pts.push([px, py]);
    }
  };
  while (i < tokens.length) {
    if (/[A-Za-z]/.test(tokens[i])) cmd = tokens[i++];
    switch (cmd) {
      case "M":
      case "L":
        x = num();
        y = num();
        pts.push([x, y]);
        break;
      case "h":
        x += num();
        pts.push([x, y]);
        break;
      case "v":
        y += num();
        pts.push([x, y]);
        break;
      case "Q": {
        const c = [num(), num()];
        const e = [num(), num()];
        curve([x, y], c, e);
        [x, y] = e;
        break;
      }
      case "C": {
        const c1 = [num(), num()];
        const c2 = [num(), num()];
        const e = [num(), num()];
        curve([x, y], c1, c2, e);
        [x, y] = e;
        break;
      }
      case "Z":
      case "z":
        break;
      default:
        throw new Error(`app-icons: path command ${cmd} is not handled (${d.slice(0, 40)}...)`);
    }
  }
  return pts;
}
/* the engine writes quadratic and cubic curves only: n is 2 or 3, where n choose k is 1 or n */
const binom = (n, k) => (k === 0 || k === n ? 1 : n);

/** The square box around what a frame paints, strokes included, centred on the drawing. */
export function frameBox(frame) {
  const parts = [{ d: frame.parts.shape, sw: 0 }, ...frame.eyes];
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { d, sw } of parts)
    for (const [x, y] of d ? pathPoints(d) : []) {
      x0 = Math.min(x0, x - sw / 2);
      y0 = Math.min(y0, y - sw / 2);
      x1 = Math.max(x1, x + sw / 2);
      y1 = Math.max(y1, y + sw / 2);
    }
  const side = Math.max(x1 - x0, y1 - y0);
  return { x: (x0 + x1) / 2 - side / 2, y: (y0 + y1) / 2 - side / 2, side };
}

/** The engine's markup for a frame, its tokens written out and its empty parts left out. */
export function paintedParts(frame, palette) {
  const markup = silhouettePartsMarkup(frame.spec, ICON_PX)
    .replace(/<path data-part="[A-Za-z0-9]+" d=""[^>]*\/>/g, "")
    .replace(/var\(--polvo-char-([a-z-]+)\)/g, (all, name) => {
      if (!palette[name])
        throw new Error(`app-icons: --polvo-char-${name} has no hex value in tokens.css`);
      return palette[name];
    });
  if (/var\(|color-mix\(/.test(markup))
    throw new Error("app-icons: the drawing has a colour an icon file cannot write out");
  return markup;
}

const NOTE = (what) =>
  `  <!-- ${what} Drawn by scripts/app-icons.mjs from the character engine; edit that, not this. -->\n`;

/** Polvo alone, the drawing filling the icon. */
export function plainIcon(frame, palette) {
  const b = frameBox(frame);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(b.x)} ${f(b.y)} ${f(b.side)} ${f(b.side)}" role="img" aria-label="Polvo">\n` +
    NOTE("Polvo, no tile.") +
    `  ${paintedParts(frame, palette)}\n</svg>\n`
  );
}

/** Share of the tile the drawing's square takes: inside the maskable safe zone (a circle of 80%). */
export const MASKABLE_SHARE = 0.56;

/** A full-bleed ink tile with the drawing inside the safe zone, so any mask keeps the whole face. */
export function maskableIcon(frame, palette) {
  const b = frameBox(frame);
  const k = (100 * MASKABLE_SHARE) / b.side;
  const off = (100 - 100 * MASKABLE_SHARE) / 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" role="img" aria-label="Polvo">\n` +
    NOTE("Maskable: a full-bleed ink tile, Polvo inside the 80% safe zone.") +
    `  <rect width="100" height="100" fill="${palette.ink}"/>\n` +
    `  <g transform="translate(${f(off - b.x * k)} ${f(off - b.y * k)}) scale(${f(k)})">${paintedParts(frame, palette)}</g>\n` +
    `</svg>\n`
  );
}

/** A notification badge: the body in white on nothing, the face cut out of it. */
export function badgeIcon(frame) {
  const b = frameBox(frame);
  const round = 'stroke-linecap="round" stroke-linejoin="round"';
  const cut = frame.eyes
    .map(
      ({ d, sw }) => `<path d="${d}" fill="none" stroke="black" stroke-width="${f(sw)}" ${round}/>`,
    )
    .join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(b.x)} ${f(b.y)} ${f(b.side)} ${f(b.side)}">` +
    `<mask id="face" maskUnits="userSpaceOnUse" x="-50" y="-50" width="200" height="200">` +
    `<rect x="-50" y="-50" width="200" height="200" fill="white"/>${cut}</mask>` +
    `<g mask="url(#face)">` +
    `<path d="${frame.parts.shape}" fill="white" fill-rule="nonzero"/></g></svg>\n`
  );
}

/** The SVG files this script owns, by path from the repository root. */
export function svgFiles(frame = iconFrame(), palette = charPalette()) {
  const plain = plainIcon(frame, palette);
  return {
    "apps/web/public/icon.svg": plain,
    "apps/www/public/favicon.svg": plain,
    "apps/web/public/icon-maskable.svg": maskableIcon(frame, palette),
  };
}

/** The PNGs: [path, size, svg source]. */
export function pngFiles(frame = iconFrame(), palette = charPalette()) {
  const files = svgFiles(frame, palette);
  const plain = files["apps/web/public/icon.svg"];
  const tile = files["apps/web/public/icon-maskable.svg"];
  return [
    ["apps/web/public/icons/icon-192.png", 192, plain],
    ["apps/web/public/icons/icon-512.png", 512, plain],
    ["apps/web/public/icons/icon-maskable-192.png", 192, tile],
    ["apps/web/public/icons/icon-maskable-512.png", 512, tile],
    ["apps/web/public/icons/apple-touch-icon.png", 180, tile],
    ["apps/web/public/icons/badge.png", 96, badgeIcon(frame)],
  ];
}

function main() {
  const check = process.argv.includes("--check");
  const stale = [];
  for (const [rel, svg] of Object.entries(svgFiles())) {
    const file = path.join(ROOT, rel);
    if (check) {
      if (!existsSync(file) || readFileSync(file, "utf8") !== svg) stale.push(rel);
    } else writeFileSync(file, svg);
  }
  if (check) {
    for (const rel of stale) console.log(`${rel}: not what the engine draws now`);
    if (stale.length) {
      console.log("Run node scripts/app-icons.mjs to draw them again.");
      process.exit(1);
    }
    console.log("app-icons: the icons are what the engine draws");
    return;
  }
  for (const [rel, size, svg] of pngFiles()) {
    const png = execFileSync("rsvg-convert", ["-w", String(size), "-h", String(size)], {
      input: svg,
      maxBuffer: 16 * 1024 * 1024,
    });
    writeFileSync(path.join(ROOT, rel), png);
  }
  console.log("app-icons: wrote the SVG and PNG icons");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
