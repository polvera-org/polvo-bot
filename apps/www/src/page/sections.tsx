/* Homepage sections. Copy lives in content.ts. */
import { FAQ } from "@polvo/ui";

import { CAST_SEEDS } from "../cast";
import { Character } from "../Character";
import {
  BILL,
  CONNECTIONS,
  FAQ_SECTION,
  LOOP,
  MEMORY,
  PHONE,
  PRICING,
  ROUTINES,
  REPOSITORY,
  SUBSCRIPTIONS,
  YOURS,
} from "../content";
import { AppDemo } from "../demo/AppDemo";
import { Icon } from "../lib/icons";
import { Market } from "../market/Market";
import { PhoneDemo } from "../scenes/PhoneDemo";
import { BudgetMock, PausedMock, ReceiptMock, RoutineMock } from "../scenes/stills";
import { waitlistHref } from "../waitlist/capture";

import { Head, LinkButton } from "./parts";

export function Subscriptions() {
  const copy = SUBSCRIPTIONS;
  return (
    <section id="subscriptions" className="block" aria-labelledby="subscriptions-heading">
      <div className="wrap">
        <header className="plans-intro">
          <h2 id="subscriptions-heading">{copy.heading}</h2>
          <p>
            <strong>{copy.lead}</strong> {copy.body}
          </p>
        </header>
        <ul className="providers">
          {copy.providers.map(({ id, name, access }) => (
            <li key={id}>
              <span aria-hidden="true" className="provider-mark" data-provider={id} />
              <h3>{name}</h3>
              <p>{access}</p>
            </li>
          ))}
        </ul>
        <p className="small plans-note">{copy.note}</p>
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
        <div className="workspace-demo">
          <AppDemo />
        </div>
      </div>
    </section>
  );
}

export function Memory() {
  return (
    <section id="memory" className="block" aria-labelledby="memory-heading">
      <div className="wrap split split--mock">
        <Head
          id="memory-heading"
          eyebrow={MEMORY.eyebrow}
          heading={MEMORY.heading}
          body={MEMORY.body}
        />
        <Character className="memory-brain" seed="brain" size={280} label="Brain" alive />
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
        <PhoneDemo />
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
        <Market />
      </div>
    </section>
  );
}

export function Bill() {
  return (
    <section id="bill" className="block" aria-labelledby="bill-heading">
      <div className="wrap">
        <Head id="bill-heading" eyebrow={BILL.eyebrow} heading={BILL.heading} body={BILL.body} />
        <div className="mocks">
          <ReceiptMock />
          <BudgetMock />
          <PausedMock />
        </div>
      </div>
    </section>
  );
}

export function Yours() {
  return (
    <section id="yours" className="block" aria-labelledby="yours-heading">
      <div className="wrap split">
        <div>
          <Head
            id="yours-heading"
            eyebrow={YOURS.eyebrow}
            heading={YOURS.heading}
            lede={YOURS.lede}
          />
          <a className="source-link" href={REPOSITORY.href}>
            <Icon name="github" weight="regular" size={20} />
            {REPOSITORY.label}
            <Icon name="open" size={15} />
          </a>
        </div>
        <ul className="points">
          {YOURS.points.map((point) => (
            <li key={point.title}>
              <h3>{point.title}</h3>
              <p>{point.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function Routines() {
  return (
    <section id="routines" className="block" aria-labelledby="routines-heading">
      <div className="wrap split split--mock">
        <div>
          <Head
            id="routines-heading"
            eyebrow={ROUTINES.eyebrow}
            heading={ROUTINES.heading}
            body={ROUTINES.body}
          />
        </div>
        <RoutineMock />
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

export function Pricing() {
  const copy = PRICING;
  return (
    <section id="pricing" className="block" aria-labelledby="pricing-heading">
      <div className="wrap pricing">
        <h2 id="pricing-heading">{copy.heading}</h2>
        <article className="plan plan--hosted">
          <p className="eyebrow">{copy.limit}</p>
          <h3>{copy.hosted}</h3>
          <div className="plan-price">
            <p>
              <strong>{copy.price}</strong> {copy.period}
            </p>
            <Character seed={CAST_SEEDS.polvo} size={104} expression="idle" label="Polvo" alive />
          </div>
          <p>{copy.terms}</p>
          <LinkButton href={waitlistHref("pricing")} look="primary">
            {copy.reserve}
          </LinkButton>
          <p className="plan-notice">{copy.notice}</p>
        </article>
        <article className="plan pricing-alternative">
          <h3>{copy.selfHosted}</h3>
          <p>{copy.description}</p>
          <LinkButton href={copy.guideHref}>
            {copy.guide}
            <Icon name="open" size={16} />
          </LinkButton>
        </article>
      </div>
    </section>
  );
}
