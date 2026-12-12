/* /waitlist?characters adds a gallery of every shape and colour for review. */
import { AgentCharacter, PolvoIcon, PolvoMotion, PolvoWordmark, ThemeProvider } from "@polvo/ui";
import { useEffect, useMemo, useRef, useState } from "react";

import { CAST_SEEDS } from "../cast";
import { DOMAIN, FOOTER, PRICING, REPOSITORY, WAITLIST } from "../content";
import { Icon } from "../lib/icons";
import { prefersReducedMotion, usePageTheme } from "../lib/theme";
import { captureHidden } from "../waitlist/capture";
import type { SaveStep } from "../waitlist/client";
import { Wizard } from "../waitlist/Wizard";

import { CharacterGallery, CHARACTER_STYLE, showsGallery } from "./CharacterGallery";
import { ProductHeading } from "./Hero";
import { LegalLinks, LinkButton } from "./parts";
import { ThemeToggle } from "./ThemeToggle";

const SCOPE = "polvo-a";
const HELLO_MS = 2400;

export function WaitlistPage({ save, random }: { save: SaveStep; random?: () => number }) {
  const { theme, setTheme } = usePageTheme();
  const motion = useMemo(() => !prefersReducedMotion(), []);
  const hidden = useMemo(
    () => captureHidden(window.location.search, document.referrer, navigator.language),
    [],
  );
  const [done, setDone] = useState<string | null>(null);
  const confirmation = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (done !== null) confirmation.current?.focus();
  }, [done]);
  const gallery = useMemo(() => showsGallery(window.location.search), []);
  const founding = hidden.cta_section === "pricing";
  /* Polvo says hello when the page opens, then settles; the thanks is a smile that stays */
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
        <div className={motion ? "page waitlist" : "page waitlist no-motion"}>
          <header className="top">
            <a className="brand" href="/" aria-label={WAITLIST.home}>
              <PolvoIcon size={32} bare label="" />
              <PolvoWordmark height={19} label="" />
            </a>
            <div className="top__tools">
              <a className="top__github" href={REPOSITORY.href} aria-label={REPOSITORY.label}>
                <Icon name="github" size={22} weight="regular" />
              </a>
              <ThemeToggle theme={theme} onChange={setTheme} />
            </div>
          </header>
          <main id="main" className="wl-page">
            <div className="wrap wl-page__in">
              <section className="wl-intro" aria-labelledby="hero-heading">
                <ProductHeading />
                <p className="wl-intro__pitch">{WAITLIST.pitch}</p>
                {founding && (
                  <div className="wl-plan">
                    <a href="/#pricing">{WAITLIST.plan}</a>
                    <p>{WAITLIST.planDetails}</p>
                    <p>{PRICING.notice}</p>
                  </div>
                )}
              </section>
              <section className="wl-panel" aria-label={WAITLIST.title}>
                <AgentCharacter
                  className="wl-panel__polvo"
                  seed={CAST_SEEDS.polvo}
                  characterStyle={CHARACTER_STYLE}
                  size={76}
                  alive
                  emotion={done ? "happy" : greeting ? "hello" : null}
                  name={WAITLIST.polvo}
                />
                {done === null ? (
                  <Wizard save={save} hidden={hidden} random={random} onDone={setDone} />
                ) : (
                  <div className="wl-done" role="status">
                    <h2 tabIndex={-1} ref={confirmation}>
                      {WAITLIST.doneHeading}
                    </h2>
                    <p className="lede">{WAITLIST.doneText(done)}</p>
                    <LinkButton href="/" look="primary">
                      {WAITLIST.home}
                    </LinkButton>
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
