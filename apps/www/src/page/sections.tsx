/*
 * The sections of the landing page, top to bottom. They alternate on purpose, so no two in a row
 * read the same way: type with a living Polvo, the app playing, a diagram, still screens, a
 * diagram, a phone, a printed list, and so on. Every word is in content.ts.
 */
import { FAQ, PolvoCharacter, usePolvoMotion, type PolvoCharacterHandle } from "@polvo/ui";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  BILL,
  CLOSING,
  CONNECTIONS,
  FAQ_SECTION,
  HERO,
  LIMITS,
  LOOP,
  OK,
  OPEN_APP,
  PHONE,
  ROUTINES,
  START,
  TEAM,
  YOURS,
  type DemoStepId,
} from "../content";
import { AppDemo } from "../demo/AppDemo";
import { LoopDiagram } from "../diagrams/LoopDiagram";
import { OrgDiagram } from "../diagrams/OrgDiagram";
import { Market } from "../market/Market";
import { PhoneDemo } from "../scenes/PhoneDemo";
import {
  ApprovalMock,
  BudgetMock,
  InboxMock,
  OnboardMock,
  PausedMock,
  ReceiptMock,
  RoutineMock,
} from "../scenes/stills";

import { Head, LinkButton, OpenApp, Reveal, Says, SpokenLine } from "./parts";

/**
 * The first fold. Polvo is alive here (it looks at the cursor, plays when left alone, hops when
 * tapped) and says the headline once. Right under it, with nothing in between, the app plays one
 * whole job; when the job is done Polvo is pleased about it.
 */
export function Hero() {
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

export function Team() {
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

export function Ok() {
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

export function Loop() {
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

export function Phone() {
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

export function Connections() {
  return (
    <section id="connections" className="block" aria-labelledby="connections-heading">
      <div className="wrap">
        <Head
          id="connections-heading"
          eyebrow={CONNECTIONS.eyebrow}
          heading={CONNECTIONS.heading}
          lede={CONNECTIONS.lede}
        />
        <Reveal>
          <Market />
        </Reveal>
      </div>
    </section>
  );
}

export function Bill() {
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

export function Yours() {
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

export function Routines() {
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

export function Start() {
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

export function Limits() {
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

export function Questions() {
  return (
    <section id="faq" className="block" aria-labelledby="faq-heading">
      <div className="wrap split">
        <Head id="faq-heading" eyebrow={FAQ_SECTION.eyebrow} heading={FAQ_SECTION.heading} />
        <FAQ items={FAQ_SECTION.items} />
      </div>
    </section>
  );
}

export function Closing() {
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
