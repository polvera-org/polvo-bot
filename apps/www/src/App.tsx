/*
 * The landing page: its providers and the list of its sections, top to bottom. The first fold is
 * page/Hero.tsx; the other sections are in page/sections.tsx. Every word is in content.ts.
 */
import { PolvoMotion, ThemeProvider } from "@polvo/ui";
import { useEffect, useState } from "react";

import { CONTROLS, SHOW_FAQ } from "./content";
import { usePageReveals } from "./lib/hooks";
import { prefersReducedMotion, usePageTheme } from "./lib/theme";
import { Footer } from "./page/Footer";
import { Hero } from "./page/Hero";
import {
  Bill,
  Connections,
  Loop,
  Memory,
  Phone,
  Pricing,
  Questions,
  Routines,
  Subscriptions,
  Yours,
} from "./page/sections";
import { TopBar } from "./page/TopBar";

/** The class the landing's own base rules hang on (styles/base.css). Also set in index.html. */
const SCOPE = "polvo-a";

export function App() {
  const main = usePageReveals();
  const { theme, setTheme } = usePageTheme();
  const [playing, setPlaying] = useState(() => !prefersReducedMotion());

  useEffect(() => {
    document.documentElement.classList.add(SCOPE);
  }, []);

  return (
    <ThemeProvider mode={theme}>
      <PolvoMotion motion={playing}>
        <div className={playing ? "page" : "page no-motion"}>
          <a className="skip" href="#main">
            {CONTROLS.skip}
          </a>
          <TopBar theme={theme} onTheme={setTheme} />
          <main ref={main} id="main">
            <Hero onToggleMotion={() => setPlaying((value) => !value)} />
            <Subscriptions />
            <Loop />
            <Memory />
            <Bill />
            <div className="chapter">
              <Connections />
              <Routines />
              <Phone />
            </div>
            <Yours />
            {SHOW_FAQ && <Questions />}
            <Pricing />
          </main>
          <Footer />
        </div>
      </PolvoMotion>
    </ThemeProvider>
  );
}
