import { ArrowDownIcon } from "@phosphor-icons/react/dist/csr/ArrowDown";
import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUpRight";

import { CREATOR_QUOTE, HERO, JOIN } from "../content";
import { WorkBoard } from "../diagrams/WorkBoard";
import { waitlistHref } from "../waitlist/capture";

import { LinkButton } from "./parts";

export function ProductHeading() {
  const [from, backlog, to, tested, pull, requests] = HERO.heading;
  return (
    <h1 id="hero-heading" className="product-heading">
      <span className="hero__word">{from}</span>{" "}
      <span className="hero__word hero__deletion">
        <span aria-hidden="true">−</span>
        {backlog}
      </span>{" "}
      <span className="hero__word">{to}</span>{" "}
      <span className="hero__addition">
        <span className="hero__word">
          <span aria-hidden="true">+</span>
          {tested}
        </span>{" "}
        <span className="hero__word">{pull}</span> <span className="hero__word">{requests}</span>
      </span>
    </h1>
  );
}

export function Hero({ onToggleMotion }: { onToggleMotion: () => void }) {
  return (
    <section id="top" className="hero" aria-labelledby="hero-heading">
      <div className="wrap hero__in">
        <ProductHeading />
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
      <figure className="wrap creator-quote">
        <blockquote>{CREATOR_QUOTE.text}</blockquote>
        <figcaption>
          <strong>{CREATOR_QUOTE.name}</strong> · {CREATOR_QUOTE.role}
        </figcaption>
      </figure>
    </section>
  );
}
