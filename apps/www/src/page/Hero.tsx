import { AgentCharacter, useCharacterCues, usePolvoMotion } from "@polvo/ui";
import { useCallback, useEffect, useState } from "react";

import { CAST_SEEDS } from "../cast";
import { HERO, type DemoStepId } from "../content";
import { AppDemo } from "../demo/AppDemo";

import { JoinWaitlist, LinkButton, SpokenLine } from "./parts";

/**
 * The first fold. Polvo is alive here (it looks at the cursor, plays when left alone, hops when
 * tapped) and says the headline once. Right under it, with nothing in between, the app plays one
 * whole job; when the job is done Polvo is pleased about it.
 */
export function Hero() {
  const motion = usePolvoMotion();
  /* with motion off there is no greeting to play, so the still pose is the wave itself */
  const { props: face, say, hop, emote } = useCharacterCues(motion ? "idle" : "hello");
  const total = HERO.greeting.split(" ").length;
  const [lit, setLit] = useState(0);
  const [greeted, setGreeted] = useState(false);

  useEffect(() => {
    const hello = window.setTimeout(() => {
      say(HERO.greeting, {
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
    // once, on arrival: a change of motion must not greet again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onStep = useCallback(
    (step: DemoStepId) => {
      if (!motion || step !== "result") return;
      emote("happy", 2.4);
    },
    [motion, emote],
  );

  return (
    <section id="top" className="hero" aria-labelledby="hero-heading">
      <div className="wrap hero__in">
        <AgentCharacter
          className="hero__polvo"
          seed={CAST_SEEDS.polvo}
          size={172}
          alive
          {...face}
          name={HERO.polvo}
          onClick={motion ? hop : undefined}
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
