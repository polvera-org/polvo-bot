/*
 * The landing page: its providers and the list of its sections, top to bottom. The sections are
 * in page/sections.tsx. Every word is in content.ts.
 */
import { PolvoMotion, ThemeProvider } from "@polvo/ui";
import { useEffect, useState } from "react";

import { CONTROLS } from "./content";
import { prefersReducedMotion, usePageTheme } from "./lib/theme";
import { Footer } from "./page/Footer";
import {
  Bill,
  Closing,
  Connections,
  Hero,
  Limits,
  Loop,
  Ok,
  Phone,
  Questions,
  Routines,
  Start,
  Team,
  Yours,
} from "./page/sections";
import { TopBar } from "./page/TopBar";

/** The class the landing's own base rules hang on (styles/base.css). Also set in index.html. */
const SCOPE = "polvo-a";

export function App() {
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
          <TopBar theme={theme} onTheme={setTheme} playing={playing} onPlaying={setPlaying} />
          <main id="main">
            <Hero />
            <Team />
            <Ok />
            <Loop />
            <Phone />
            <Connections />
            <Bill />
            <Yours />
            <Routines />
            <Start />
            <Limits />
            <Questions />
            <Closing />
          </main>
          <Footer />
        </div>
      </PolvoMotion>
    </ThemeProvider>
  );
}
