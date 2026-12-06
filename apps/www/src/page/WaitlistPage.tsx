/*
 * /waitlist: the landing cut down to its first fold (Polvo, the team, two lines) with the form
 * beside it, so the first question is on screen on a phone too. When the form is done the same
 * place says thanks.
 */
import { PolvoCharacter, PolvoIcon, PolvoMotion, PolvoWordmark, ThemeProvider } from "@polvo/ui";
import { useEffect, useMemo, useState } from "react";

import { CAST, type CastId } from "../cast";
import { DOMAIN, FOOTER, WAITLIST } from "../content";
import { prefersReducedMotion, usePageTheme } from "../lib/theme";
import { captureHidden } from "../waitlist/capture";
import type { SaveStep } from "../waitlist/client";
import { Wizard } from "../waitlist/Wizard";

import { LinkButton } from "./parts";
import { ThemeToggle } from "./ThemeToggle";

const SCOPE = "polvo-a";
const TEAM: readonly CastId[] = ["scout", "pixel", "quill", "juno"];

export function WaitlistPage({ save, random }: { save: SaveStep; random?: () => number }) {
  const { theme, setTheme } = usePageTheme();
  const motion = useMemo(() => !prefersReducedMotion(), []);
  const hidden = useMemo(
    () => captureHidden(window.location.search, document.referrer, navigator.language),
    [],
  );
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.add(SCOPE);
    document.title = WAITLIST.title;
  }, []);

  return (
    <ThemeProvider mode={theme}>
      <PolvoMotion motion={motion}>
        <div className={motion ? "page" : "page no-motion"}>
          <header className="top">
            <a className="brand" href="/" aria-label={WAITLIST.home}>
              <PolvoIcon size={40} bare label="" />
              <PolvoWordmark height={22} label="" />
            </a>
            <div className="top__tools">
              <ThemeToggle theme={theme} onChange={setTheme} />
            </div>
          </header>
          <main id="main" className="wl-page">
            <div className="wrap wl-page__in">
              <section className="wl-intro" aria-labelledby="wl-heading">
                <div className="wl-intro__cast">
                  <PolvoCharacter
                    className="wl-intro__polvo"
                    size={96}
                    alive
                    expression={done ? "happy" : "hello"}
                    label={WAITLIST.polvo}
                  />
                  <span className="wl-intro__team" role="img" aria-label={WAITLIST.team}>
                    {TEAM.map((id) => (
                      <PolvoCharacter key={id} className="wl-intro__mate" spec={CAST[id]} size={44} label="" />
                    ))}
                  </span>
                </div>
                <p className="eyebrow">{WAITLIST.eyebrow}</p>
                <h1 id="wl-heading" className="wl-intro__heading">
                  {WAITLIST.heading}
                </h1>
                {WAITLIST.pitch.map((line, i) => (
                  <p
                    key={line}
                    className={i === 0 ? "wl-intro__pitch wl-intro__pitch--lead" : "wl-intro__pitch"}
                  >
                    {line}
                  </p>
                ))}
              </section>
              <section className="wl-panel" aria-label={WAITLIST.title}>
                {done === null ? (
                  <Wizard save={save} hidden={hidden} random={random} onDone={setDone} />
                ) : (
                  <div className="wl-done" role="status">
                    <p className="quote">“{WAITLIST.doneSays}”</p>
                    <h2>{WAITLIST.doneHeading}</h2>
                    <p className="lede">{WAITLIST.doneText(done)}</p>
                    <LinkButton href="/">{WAITLIST.home}</LinkButton>
                  </div>
                )}
              </section>
            </div>
          </main>
          <footer className="foot">
            <div className="wrap foot__in">
              <p>
                {FOOTER.line} <span className="mono">{DOMAIN}</span>
              </p>
              <p>{WAITLIST.privacy}</p>
              <p>
                <a href="/terms">{WAITLIST.terms}</a> · <a href="/privacy">{WAITLIST.privacyLink}</a>
              </p>
            </div>
          </footer>
        </div>
      </PolvoMotion>
    </ThemeProvider>
  );
}
