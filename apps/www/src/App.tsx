import {
  Button,
  FAQ,
  IconButton,
  PolvoCharacter,
  PolvoIcon,
  PolvoMotion,
  PolvoWordmark,
  ThemeProvider,
  usePolvoMotion,
  type PolvoCharacterHandle,
} from "@polvo/ui";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import {
  APP_URL,
  CLOSING,
  CONTROLS,
  FAQ_SECTION,
  FOOTER,
  HERO,
  LIMITS,
  MOCK,
  NAV_LINKS,
  OPEN_APP,
  START,
  YOURS,
} from "./content";
import { useSeen } from "./hooks";
import { Icon } from "./icons";
import { OnboardMock } from "./mocks";
import { SpokenLine, Story } from "./Story";
import { ThemeToggle, prefersReducedMotion, usePageTheme, type PageTheme } from "./theme";

/** The scope class every landing token hangs on (theme/polvo-a.css). Also set in index.html. */
const SCOPE = "polvo-a";

/** A link that looks like the kit's Button: the same classes, on an anchor. */
function LinkButton({
  href,
  look = "secondary",
  size = "lg",
  children,
}: {
  href: string;
  look?: "sky" | "secondary" | "ghost";
  size?: "sm" | "md" | "lg";
  children: ReactNode;
}) {
  const variant = look === "sky" ? "polvo-button--primary a-sky" : `polvo-button--${look}`;
  const outbound = !href.startsWith("#");
  return (
    <a
      className={`polvo-button ${variant} polvo-button--${size}`}
      href={href}
      {...(outbound ? { rel: "noopener noreferrer" } : {})}
    >
      {children}
    </a>
  );
}

function OpenApp({ size = "lg" }: { size?: "sm" | "lg" }) {
  return (
    <LinkButton href={APP_URL} look="sky" size={size}>
      {OPEN_APP.label}
    </LinkButton>
  );
}

/** Content that eases in the first time it comes on screen. Still, and shown, with motion off. */
function Reveal({ className, children }: { className?: string; children: ReactNode }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  return (
    <div ref={ref} className={["reveal", seen && "is-seen", className].filter(Boolean).join(" ")}>
      {children}
    </div>
  );
}

function TopBar({
  theme,
  onTheme,
  playing,
  onPlaying,
}: {
  theme: PageTheme;
  onTheme: (theme: PageTheme) => void;
  playing: boolean;
  onPlaying: (playing: boolean) => void;
}) {
  return (
    <header className="top">
      <a className="brand" href="#top" aria-label={CONTROLS.home}>
        <PolvoIcon size={30} bare label="" />
        <PolvoWordmark height={22} label="" />
      </a>
      <nav className="top__nav" aria-label="Sections">
        {NAV_LINKS.map((link) => (
          <a key={link.href} href={link.href}>
            {link.label}
          </a>
        ))}
      </nav>
      <div className="top__tools">
        <IconButton
          size="sm"
          aria-label={playing ? CONTROLS.pause : CONTROLS.play}
          icon={<Icon name={playing ? "pause" : "play"} size={16} />}
          onClick={() => onPlaying(!playing)}
        />
        <ThemeToggle theme={theme} onChange={onTheme} />
        <span className="top__open">
          <OpenApp size="sm" />
        </span>
      </div>
    </header>
  );
}

function Hero() {
  const polvo = useRef<PolvoCharacterHandle>(null);
  const motion = usePolvoMotion();
  const total = HERO.greeting.split(" ").length;
  const [lit, setLit] = useState(0);
  const [greeted, setGreeted] = useState(false);

  const greet = useCallback(() => {
    setLit(0);
    setGreeted(false);
    polvo.current?.say(HERO.greeting, {
      wave: true,
      onWord: (i) => setLit(i + 1),
      onEnd: () => {
        setLit(total);
        setGreeted(true);
      },
    });
  }, [total]);

  useEffect(() => {
    const hello = window.setTimeout(greet, 600);
    /* whatever happens to the animation, the headline ends up readable */
    const settle = window.setTimeout(() => setGreeted(true), 4200);
    return () => {
      window.clearTimeout(hello);
      window.clearTimeout(settle);
    };
  }, [greet]);

  return (
    <section id="top" className="hero wrap" aria-labelledby="hero-heading">
      <div className="hero__polvo">
        {/* with motion off there is no greeting to play, so the still pose is the wave itself */}
        <PolvoCharacter
          ref={polvo}
          size={340}
          expression={motion ? "idle" : "hello"}
          label="Polvo, waving hello"
        />
        <Button variant="ghost" size="sm" onClick={greet}>
          {HERO.again}
        </Button>
      </div>
      <div className="hero__copy">
        <p className="eyebrow">{HERO.eyebrow}</p>
        <h1 id="hero-heading" className="hero__hello" aria-label={HERO.greeting}>
          <span aria-hidden="true">
            <SpokenLine text={HERO.greeting} lit={motion && !greeted ? lit : total} />
          </span>
        </h1>
        <p className="pitch">{HERO.pitch}</p>
        <ul className="promises" aria-label="Three promises">
          {HERO.promises.map((promise) => (
            <li key={promise}>{promise}</li>
          ))}
        </ul>
        <div className="row">
          <OpenApp />
          <LinkButton href={HERO.secondary.href}>{HERO.secondary.label}</LinkButton>
        </div>
      </div>
    </section>
  );
}

function Yours() {
  return (
    <section id="yours" className="block" aria-labelledby="yours-heading">
      <div className="wrap split">
        <header className="block-head">
          <p className="eyebrow">{YOURS.eyebrow}</p>
          <h2 id="yours-heading">{YOURS.heading}</h2>
          <p className="lede">{YOURS.lede}</p>
        </header>
        <Reveal>
          <ul className="points">
            {YOURS.points.map((point) => (
              <li key={point.title}>
                <h3>{point.title}</h3>
                <p>{point.text}</p>
              </li>
            ))}
          </ul>
        </Reveal>
      </div>
    </section>
  );
}

function Start() {
  return (
    <section id="start" className="block" aria-labelledby="start-heading">
      <div className="wrap split split--mock">
        <div>
          <header className="block-head">
            <p className="eyebrow">{START.eyebrow}</p>
            <h2 id="start-heading">{START.heading}</h2>
            <p className="lede">{START.lede}</p>
          </header>
          <ol className="steps">
            {START.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <div className="row">
            <OpenApp />
            <p className="small">{OPEN_APP.note}</p>
          </div>
        </div>
        <Reveal>
          <OnboardMock />
        </Reveal>
      </div>
    </section>
  );
}

function Limits() {
  return (
    <section id="limits" className="block" aria-labelledby="limits-heading">
      <div className="wrap">
        <div className="aside-head">
          <PolvoCharacter size={120} expression="failed" label="Polvo, couldn't finish" />
          <header className="block-head">
            <p className="eyebrow">{LIMITS.eyebrow}</p>
            <h2 id="limits-heading">{LIMITS.heading}</h2>
            <p className="lede">
              <span className="quote">“{LIMITS.says}”</span> {LIMITS.lede}
            </p>
          </header>
        </div>
        <Reveal>
          <ul className="points points--wide">
            {LIMITS.items.map((item) => (
              <li key={item.title}>
                <h3>{item.title}</h3>
                <p>{item.text}</p>
              </li>
            ))}
          </ul>
        </Reveal>
      </div>
    </section>
  );
}

function Questions() {
  return (
    <section id="faq" className="block" aria-labelledby="faq-heading">
      <div className="wrap split">
        <header className="block-head">
          <p className="eyebrow">{FAQ_SECTION.eyebrow}</p>
          <h2 id="faq-heading">{FAQ_SECTION.heading}</h2>
        </header>
        <FAQ items={FAQ_SECTION.items} />
      </div>
    </section>
  );
}

function Closing() {
  return (
    <section className="block closing" aria-labelledby="closing-heading">
      <div className="wrap closing__in">
        <PolvoCharacter size={168} expression="happy" label="Polvo, happy" />
        <div className="closing__copy">
          <p className="quote">“{CLOSING.says}”</p>
          <h2 id="closing-heading">{CLOSING.heading}</h2>
          <p className="lede">{CLOSING.text}</p>
          <div className="row">
            <OpenApp />
          </div>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer className="foot">
      <div className="wrap foot__in">
        <span className="brand">
          <PolvoIcon size={24} bare label="" />
          <PolvoWordmark height={18} label="polvo" />
        </span>
        <p>{FOOTER.line}</p>
        <p>{FOOTER.privacy}</p>
        <p>{MOCK.tag}</p>
      </div>
    </footer>
  );
}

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
            <Story />
            <Yours />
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
