import { ArrowDownIcon } from "@phosphor-icons/react/dist/csr/ArrowDown";
import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUpRight";

import { HERO, JOIN } from "../content";
import { WorkBoard } from "../diagrams/WorkBoard";
import { waitlistHref } from "../waitlist/capture";

import { LinkButton } from "./parts";

export function Hero({ onToggleMotion }: { onToggleMotion: () => void }) {
  const [from, backlog, to, result] = HERO.heading;
  return (
    <section id="top" className="hero" aria-labelledby="hero-heading">
      <div className="wrap hero__in">
        <h1 id="hero-heading">
          {from}{" "}
          <span className="hero__deletion">
            <span aria-hidden="true">−</span>
            {backlog}
          </span>{" "}
          {to}{" "}
          <span className="hero__addition">
            <span aria-hidden="true">+</span>
            {result}
          </span>
        </h1>
        <p className="pitch">{HERO.pitch}</p>
        <div className="row row--center">
          <LinkButton href={waitlistHref("hero")} look="primary">
            {JOIN.label} <ArrowUpRightIcon size={16} aria-hidden />
          </LinkButton>
          <LinkButton href={HERO.secondary.href} look="ghost">
            {HERO.secondary.label} <ArrowDownIcon size={16} aria-hidden />
          </LinkButton>
        </div>
      </div>
      <div className="wrap hero__demo">
        <WorkBoard onToggleMotion={onToggleMotion} />
      </div>
    </section>
  );
}
