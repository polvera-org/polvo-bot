import { PolvoCharacter, usePolvoMotion, type PolvoCharacterHandle } from "@polvo/ui";
import { useCallback, useEffect, useRef, useState } from "react";

import { HERO, type DemoStepId } from "../content";
import { AppDemo } from "../demo/AppDemo";

import { JoinWaitlist, LinkButton, SpokenLine } from "./parts";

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
          <JoinWaitlist section="hero" />
          <LinkButton href={HERO.secondary.href}>{HERO.secondary.label}</LinkButton>
        </div>
      </div>
      <div className="wrap hero__demo">
        <AppDemo onStep={onStep} />
      </div>
    </section>
  );
}
