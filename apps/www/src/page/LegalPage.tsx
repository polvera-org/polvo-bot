/*
 * /terms and /privacy: a document from docs/legal, set by the kit's Markdown, under the same top
 * bar and above the same footer as the waitlist. The build renders it into terms.html and
 * privacy.html (src/prerender.tsx), so it reads without JavaScript; the browser hydrates it.
 */
import { Markdown, PolvoIcon, PolvoWordmark, ThemeProvider } from "@polvo/ui";

import { DOMAIN, FOOTER, LEGAL } from "../content";
import { LEGAL_DOCS } from "../legal/docs";
import type { LegalPageName } from "../legal/pages";
import { useHydrated } from "../lib/hooks";
import { usePageTheme } from "../lib/theme";

import { LegalLinks } from "./parts";
import { ThemeToggle } from "./ThemeToggle";

export function LegalPage({ name }: { name: LegalPageName }) {
  const { theme, setTheme } = usePageTheme();
  /* the saved theme is the browser's: the toggle comes after hydration, so the markup matches */
  const hydrated = useHydrated();

  return (
    <ThemeProvider mode={theme}>
      <div className="page">
        <header className="top">
          <a className="brand" href="/" aria-label={LEGAL.home}>
            <PolvoIcon size={40} bare label="" />
            <PolvoWordmark height={22} label="" />
          </a>
          <div className="top__tools legal__tools">
            {hydrated ? <ThemeToggle theme={theme} onChange={setTheme} /> : null}
          </div>
        </header>
        <main id="main" className="legal">
          <div className="wrap">
            <Markdown className="legal__doc">{LEGAL_DOCS[name]}</Markdown>
          </div>
        </main>
        <footer className="foot">
          <div className="wrap foot__in">
            <p>
              {FOOTER.line} <span className="mono">{DOMAIN}</span>
            </p>
            <LegalLinks />
          </div>
        </footer>
      </div>
    </ThemeProvider>
  );
}
