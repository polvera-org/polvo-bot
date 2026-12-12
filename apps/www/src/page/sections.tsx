/* Homepage sections. Copy lives in content.ts. */
import { FAQ } from "@polvo/ui";

import { CAST_SEEDS } from "../cast";
import { Character } from "../Character";
import {
  BILL,
  CLOSING,
  CONNECTIONS,
  FAQ_SECTION,
  LOOP,
  PHONE,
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

import { Head, JoinWaitlist, Reveal } from "./parts";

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
        <Character seed={CAST_SEEDS.polvo} size={72} expression="happy" label="Polvo, happy" />
        <div className="closing__copy">
          <h2 id="closing-heading">{CLOSING.heading}</h2>
          <p className="lede">{CLOSING.text}</p>
          <div className="row">
            <JoinWaitlist section="closing" />
          </div>
        </div>
      </div>
    </section>
  );
}
