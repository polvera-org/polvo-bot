/*
 * /waitlist: the landing cut down to its first fold (Ori, the team, two lines) with the form
 * beside it, so the first question is on screen on a phone too. When the form is done the same
 * place says thanks. The characters are drawn in the `silhouette` style; `/waitlist?characters`
 * adds a gallery of every shape and colour under the fold, for review.
 */
import {
  AgentAvatar,
  AgentCharacter,
  PolvoIcon,
  PolvoMotion,
  PolvoWordmark,
  ThemeProvider,
} from "@polvo/ui";
import { useEffect, useMemo, useState } from "react";

import { CAST_SEEDS, type CastId } from "../cast";
import { DOMAIN, FOOTER, WAITLIST } from "../content";
import { prefersReducedMotion, usePageTheme } from "../lib/theme";
import { captureHidden } from "../waitlist/capture";
import type { SaveStep } from "../waitlist/client";
import { Wizard } from "../waitlist/Wizard";

import { CharacterGallery, CHARACTER_STYLE, showsGallery } from "./CharacterGallery";
import { LegalLinks, LinkButton } from "./parts";
import { ThemeToggle } from "./ThemeToggle";

const SCOPE = "polvo-a";
const TEAM: readonly CastId[] = ["scout", "pixel", "quill", "juno"];
const HELLO_MS = 2400;

export function WaitlistPage({ save, random }: { save: SaveStep; random?: () => number }) {
  const { theme, setTheme } = usePageTheme();
  const motion = useMemo(() => !prefersReducedMotion(), []);
  const hidden = useMemo(
    () => captureHidden(window.location.search, document.referrer, navigator.language),
    [],
  );
  const [done, setDone] = useState<string | null>(null);
  const gallery = useMemo(() => showsGallery(window.location.search), []);
  /* Ori says hello when the page opens, then settles; the thanks is a smile that stays */
  const [greeting, setGreeting] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setGreeting(false), HELLO_MS);
    return () => window.clearTimeout(timer);
  }, []);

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
                  <AgentCharacter
                    className="wl-intro__polvo"
                    seed={CAST_SEEDS.polvo}
                    characterStyle={CHARACTER_STYLE}
                    size={96}
                    alive
                    emotion={done ? "happy" : greeting ? "hello" : null}
                    name={WAITLIST.polvo}
                  />
                  <span className="wl-intro__team" role="img" aria-label={WAITLIST.team}>
                    {TEAM.map((id) => (
                      <AgentAvatar
                        key={id}
                        className="wl-intro__mate"
                        seed={CAST_SEEDS[id]}
                        characterStyle={CHARACTER_STYLE}
                        size="lg"
                      />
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
            {gallery ? <CharacterGallery /> : null}
          </main>
          <footer className="foot">
            <div className="wrap foot__in">
              <p>
                {FOOTER.line} <span className="mono">{DOMAIN}</span>
              </p>
              <p>{WAITLIST.privacy}</p>
              <LegalLinks />
            </div>
          </footer>
        </div>
      </PolvoMotion>
    </ThemeProvider>
  );
}
