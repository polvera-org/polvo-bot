/*
 * The legal pages: /terms and /privacy, each built as <name>.html from docs/legal/<name>.md. The
 * build renders the document into the page (vite.config.ts), so it reads without JavaScript; the
 * browser then hydrates it (src/main.tsx). Plain data, so vite.config.ts can import it too.
 */

export const LEGAL_PAGES = ["terms", "privacy"] as const;

export type LegalPageName = (typeof LEGAL_PAGES)[number];

/** Where in <name>.html the build puts the rendered page: the whole of #root. */
export const LEGAL_OUTLET = "<!--legal-page-->";

const PATH = /^\/(terms|privacy)(\/|\.html)?$/;

/** The legal page served at a path (also with a trailing slash or `.html`), if any. */
export function legalPageOf(pathname: string): LegalPageName | null {
  const name = PATH.exec(pathname)?.[1];
  return name === "terms" || name === "privacy" ? name : null;
}
