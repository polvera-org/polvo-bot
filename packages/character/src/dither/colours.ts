/*
 * The two colours a `dither` character is drawn in, read from the page. A shader needs numbers,
 * and the repository keeps every colour value in `@polvo/ui`'s tokens.css, so nothing is written
 * here: the style asks the page for `--polvo-char-<crayon>` (paper) and `--polvo-char-ink` (ink),
 * lets the browser resolve them, and reads the result back as numbers through a 1-pixel canvas.
 * A page without the tokens gets the system's page and text colours (`Canvas`, `CanvasText`).
 */

/** Red, green and blue, 0 to 1. */
export type Rgb = [number, number, number];

let probe: CanvasRenderingContext2D | null | undefined;

/** A 1-pixel 2D canvas to turn any CSS colour into numbers, or null where there is none. */
function pixel(doc: Document): CanvasRenderingContext2D | null {
  if (probe !== undefined) return probe;
  try {
    const canvas = doc.createElement("canvas");
    canvas.width = canvas.height = 1;
    probe = canvas.getContext("2d", { willReadFrequently: true });
  } catch {
    // ignore: a DOM without a 2D canvas, the caller falls back
    probe = null;
  }
  return probe;
}

/** A CSS colour as numbers, or null when the page cannot say. */
function numbersOf(doc: Document, css: string): Rgb | null {
  const ctx = pixel(doc);
  if (!ctx || !css) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  const d = ctx.getImageData(0, 0, 1, 1).data;
  if (d.length < 4 || d[3] === 0) return null;
  return [d[0]! / 255, d[1]! / 255, d[2]! / 255];
}

/** The resolved value of a colour token, as seen from `el` (themes and overrides apply). */
function tokenColour(el: Element, token: string, system: "Canvas" | "CanvasText"): string {
  const doc = el.ownerDocument;
  const span = doc.createElement("span");
  span.style.color = `var(${token}, ${system})`;
  span.style.display = "none";
  el.appendChild(span);
  const css = doc.defaultView?.getComputedStyle(span).color ?? "";
  span.remove();
  return css;
}

export interface Ink {
  paper: Rgb;
  ink: Rgb;
}

/** The figure's two colours: lit skin and background in the crayon, shade and cloth in ink. */
export function readInk(el: Element, crayon: string): Ink {
  const doc = el.ownerDocument;
  const paper = numbersOf(doc, tokenColour(el, `--polvo-char-${crayon}`, "Canvas"));
  const ink = numbersOf(doc, tokenColour(el, "--polvo-char-ink", "CanvasText"));
  // No 2D canvas to read colours with (a test DOM without one): full light and no light, so it
  // is still a picture. Not a colour of the design: a browser has a 2D canvas and never gets here.
  return { paper: paper ?? [1, 1, 1], ink: ink ?? [0, 0, 0] };
}
