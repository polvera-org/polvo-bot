/**
 * The screenshots the mock's agent reads (`SCREENSHOTS` in `scripts.ts`), drawn here so the mock
 * needs no file server: a flat history screen at the size and in the theme the file's name says.
 * Fixture content, not UI: its colours are the drawing's own.
 */

const THEMES = {
  light: { page: "#f7f1e3", ink: "#0b1c3d", quiet: "#6b6f7a", line: "#e2d8c2", sky: "#0b4a9e", card: "#fffaf0" },
  dark: { page: "#10172a", ink: "#ece6d6", quiet: "#9aa3b5", line: "#26304a", sky: "#7fb2ff", card: "#161f36" },
} as const;

const SIZES = {
  desktop: { w: 1280, h: 800 },
  tablet: { w: 820, h: 1180 },
  phone: { w: 390, h: 844 },
} as const;

const ROWS = [
  ["Glaze test, batch 4", "3 Dec"],
  ["Kiln log", "2 Dec"],
  ["Order 1182", "30 Nov"],
  ["Clay delivery", "28 Nov"],
  ["Studio clean", ""],
  ["Order 1176", "24 Nov"],
  ["Mug handles", "21 Nov"],
] as const;

const fileName = (path: string): string => path.split(/[/\\]/).at(-1) ?? path;

const escape = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A screenshot of the history screen, as an SVG, for the file a script read. */
export function screenshotSvg(path: string): string {
  const name = fileName(path);
  const theme = THEMES[/dark/.test(name) ? "dark" : "light"];
  const size = SIZES[/phone/.test(name) ? "phone" : /tablet/.test(name) ? "tablet" : "desktop"];
  const narrow = size.w < 600;
  const pad = narrow ? 20 : 48;
  const side = size.w >= 1000 ? 240 : 0;
  const x = side + pad;
  const width = size.w - x - pad;
  const rowH = narrow ? 76 : 64;
  const rows = ROWS.map(([title, date], i) => {
    const y = 150 + i * rowH;
    const dateText = date
      ? `<text x="${narrow ? x + 16 : x + width - 16}" y="${narrow ? y + 50 : y + 38}" font-size="16" fill="${theme.quiet}"${narrow ? "" : ' text-anchor="end"'}>${date}</text>`
      : "";
    return `<rect x="${x}" y="${y}" width="${width}" height="${rowH - 10}" rx="10" fill="${theme.card}"/>
<text x="${x + 16}" y="${narrow ? y + 26 : y + 38}" font-size="18" fill="${theme.ink}">${escape(title)}</text>${dateText}`;
  }).join("\n");
  const nav = side
    ? `<rect width="${side}" height="${size.h}" fill="${theme.card}"/>
<circle cx="56" cy="64" r="16" fill="${theme.sky}"/>
${["Chat", "History", "Settings"].map((l, i) => `<text x="40" y="${140 + i * 44}" font-size="18" fill="${i === 1 ? theme.ink : theme.quiet}">${l}</text>`).join("")}`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size.w} ${size.h}" width="${size.w}" height="${size.h}" font-family="system-ui, sans-serif">
<rect width="${size.w}" height="${size.h}" fill="${theme.page}"/>
${nav}
<text x="${x}" y="${narrow ? 96 : 104}" font-size="${narrow ? 28 : 34}" font-weight="600" fill="${theme.ink}">History</text>
<line x1="${x}" y1="124" x2="${x + width}" y2="124" stroke="${theme.line}" stroke-width="2"/>
${rows}
</svg>`;
}
