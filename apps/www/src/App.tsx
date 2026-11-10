/*
 * The landing page. The sections alternate on purpose, so no two in a row read the same way:
 * type with a living Polvo, the app playing, a diagram, still screens, a diagram, a phone, a
 * printed list, and so on. Every word is in content.ts.
 */
import {
  FAQ,
  IconButton,
  PolvoCharacter,
  PolvoIcon,
  PolvoMotion,
  PolvoWordmark,
  ThemeProvider,
  usePolvoMotion,
  type PolvoCharacterHandle,
  type PolvoExpression,
} from "@polvo/ui";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import {
  APP_URL,
  BILL,
  CLOSING,
  CONNECTIONS,
  CONTROLS,
  DOMAIN,
  FAQ_SECTION,
  FOOTER,
  HERO,
  LIMITS,
  LOOP,
  MOCK,
  NAV_LINKS,
  OK,
  OPEN_APP,
  PHONE,
  ROUTINES,
  START,
  TEAM,
  YOURS,
  type DemoStepId,
} from "./content";
import { AppDemo, PhoneDemo } from "./demos";
import { LoopDiagram, OrgDiagram } from "./diagrams";
import { useSeen } from "./hooks";
import { Icon } from "./icons";
import {
  ApprovalMock,
  BudgetMock,
  InboxMock,
  OnboardMock,
  PausedMock,
  ReceiptMock,
  RoutineMock,
} from "./mocks";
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

/**
 * A line Polvo says: each word lights as it is spoken. `lit` is how many words are lit. `mark`
 * is one word to underline.
 */
function SpokenLine({ text, lit, mark }: { text: string; lit: number; mark?: string }) {
  return (
    <>
      {text.split(" ").map((word, i) => (
        <Fragment key={`${i}-${word}`}>
          <span
            className={["w", i < lit && "is-on", word === mark && "u"].filter(Boolean).join(" ")}
          >
            {word}
          </span>{" "}
        </Fragment>
      ))}
    </>
  );
}

/** Polvo in one state, with the line it says. The state is in the drawing and in its name. */
function Says({ state, label, says }: { state: PolvoExpression; label: string; says: string }) {
  return (
    <div className="says" data-state={state}>
      <PolvoCharacter size={88} expression={state} label={`Polvo, ${label.toLowerCase()}`} />
      <p className="says__line">“{says}”</p>
    </div>
  );
}

function Head({
  id,
  eyebrow,
  heading,
  lede,
  body = [],
  center = false,
}: {
  id: string;
  eyebrow: string;
  heading: string;
  lede?: string;
  body?: readonly string[];
  center?: boolean;
}) {
  return (
    <header className={center ? "block-head block-head--center" : "block-head"}>
      <p className="eyebrow">{eyebrow}</p>
      <h2 id={id}>{heading}</h2>
      {lede ? <p className="lede">{lede}</p> : null}
      {body.map((text) => (
        <p key={text} className="lede">
          {text}
        </p>
      ))}
    </header>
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
          icon={<Icon name={playing ? "pause" : "play"} size={16} weight="fill" />}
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

/**
 * The first fold. Polvo is alive here (it looks at the cursor, plays when left alone, hops when
 * tapped) and says the headline once. Right under it, with nothing in between, the app plays one
 * whole job; when the job is done Polvo is pleased about it.
 */
function Hero() {
  const polvo = useRef<PolvoCharacterHandle>(null);
  const motion = usePolvoMotion();
  const total = HERO.greeting.split(" ").length;
  const [lit, setLit] = useState(0);
  const [greeted, setGreeted] = useState(false);

  useEffect(() => {
    const hello = window.setTimeout(() => {
      polvo.current?.say(HERO.greeting, {
        wave: true,
        onWord: (i) => setLit(i + 1),
        onEnd: () => setGreeted(true),
      });
    }, 500);
    /* whatever happens to the animation, the headline ends up readable */
    const settle = window.setTimeout(() => setGreeted(true), 4000);
    return () => {
      window.clearTimeout(hello);
      window.clearTimeout(settle);
    };
  }, []);

  const onStep = useCallback(
    (step: DemoStepId) => {
      if (!motion || step !== "result") return;
      polvo.current?.emote("happy", 2.4);
      polvo.current?.hop();
    },
    [motion],
  );

  return (
    <section id="top" className="hero" aria-labelledby="hero-heading">
      <div className="wrap hero__in">
        {/* with motion off there is no greeting to play, so the still pose is the wave itself */}
        <PolvoCharacter
          ref={polvo}
          className="hero__polvo"
          size={172}
          alive
          expression={motion ? "idle" : "hello"}
          label={HERO.polvo}
        />
        <p className="eyebrow">{HERO.eyebrow}</p>
        <h1 id="hero-heading" className="hero__hello" aria-label={HERO.greeting}>
          <span aria-hidden="true">
            <SpokenLine
              text={HERO.greeting}
              lit={motion && !greeted ? lit : total}
              mark={HERO.greeting.split(" ").at(-1)}
            />
          </span>
        </h1>
        <p className="pitch">{HERO.pitch}</p>
        <div className="row row--center">
          <OpenApp />
          <LinkButton href={HERO.secondary.href}>{HERO.secondary.label}</LinkButton>
        </div>
      </div>
      <div className="wrap hero__demo">
        <AppDemo onStep={onStep} />
      </div>
    </section>
  );
}

function Team() {
  return (
    <section id="team" className="block" aria-labelledby="team-heading">
      <div className="wrap">
        <Head
          id="team-heading"
          eyebrow={TEAM.eyebrow}
          heading={TEAM.heading}
          body={TEAM.body}
          center
        />
        <Reveal>
          <OrgDiagram />
        </Reveal>
      </div>
    </section>
  );
}

function Ok() {
  return (
    <section id="ok" className="block" aria-labelledby="ok-heading">
      <div className="wrap">
        <Says state={OK.state} label={OK.stateLabel} says={OK.says} />
        <Head id="ok-heading" eyebrow={OK.eyebrow} heading={OK.heading} body={OK.body} />
        <Reveal className="mocks">
          <ApprovalMock />
          <InboxMock />
        </Reveal>
      </div>
    </section>
  );
}

function Loop() {
  return (
    <section id="loop" className="block" aria-labelledby="loop-heading">
      <div className="wrap">
        <Head
          id="loop-heading"
          eyebrow={LOOP.eyebrow}
          heading={LOOP.heading}
          lede={LOOP.lede}
          center
        />
        <Reveal>
          <LoopDiagram />
        </Reveal>
        <p className="mock-cap mock-cap--center">{LOOP.caption}</p>
      </div>
    </section>
  );
}

function Phone() {
  return (
    <section id="phone" className="block" aria-labelledby="phone-heading">
      <div className="wrap split split--flip">
        <Head
          id="phone-heading"
          eyebrow={PHONE.eyebrow}
          heading={PHONE.heading}
          body={PHONE.body}
        />
        <Reveal>
          <PhoneDemo />
        </Reveal>
      </div>
    </section>
  );
}

function Connections() {
  return (
    <section id="connections" className="block" aria-labelledby="connections-heading">
      <div className="wrap split">
        <Head
          id="connections-heading"
          eyebrow={CONNECTIONS.eyebrow}
          heading={CONNECTIONS.heading}
          lede={CONNECTIONS.lede}
        />
        <Reveal>
          <ul className="conns">
            {CONNECTIONS.items.map((item) => (
              <li
                key={item.name}
                className={item.soon ? "conn is-soon" : "conn"}
                data-connection={item.icon}
              >
                <span className="conn__icon">
                  <Icon name={item.icon} size={28} weight="regular" />
                </span>
                <h3>
                  {item.name}
                  {item.soon ? <span className="soon">{CONNECTIONS.soon}</span> : null}
                </h3>
                <p>{item.text}</p>
              </li>
            ))}
          </ul>
        </Reveal>
      </div>
    </section>
  );
}

function Bill() {
  return (
    <section id="bill" className="block" aria-labelledby="bill-heading">
      <div className="wrap">
        <Says state={BILL.state} label={BILL.stateLabel} says={BILL.says} />
        <Head id="bill-heading" eyebrow={BILL.eyebrow} heading={BILL.heading} body={BILL.body} />
        <Reveal className="mocks">
          <ReceiptMock />
          <BudgetMock />
          <PausedMock />
        </Reveal>
      </div>
    </section>
  );
}

function Yours() {
  return (
    <section id="yours" className="block" aria-labelledby="yours-heading">
      <div className="wrap split">
        <Head
          id="yours-heading"
          eyebrow={YOURS.eyebrow}
          heading={YOURS.heading}
          lede={YOURS.lede}
        />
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

function Routines() {
  return (
    <section id="routines" className="block" aria-labelledby="routines-heading">
      <div className="wrap split split--mock">
        <div>
          <Says state={ROUTINES.state} label={ROUTINES.stateLabel} says={ROUTINES.says} />
          <Head
            id="routines-heading"
            eyebrow={ROUTINES.eyebrow}
            heading={ROUTINES.heading}
            body={ROUTINES.body}
          />
        </div>
        <Reveal>
          <RoutineMock />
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
          <Head
            id="start-heading"
            eyebrow={START.eyebrow}
            heading={START.heading}
            lede={START.lede}
          />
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
        <Head id="faq-heading" eyebrow={FAQ_SECTION.eyebrow} heading={FAQ_SECTION.heading} />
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
        <p>
          {FOOTER.line} <span className="mono">{DOMAIN}</span>
        </p>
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
