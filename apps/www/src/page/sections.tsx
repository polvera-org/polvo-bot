/* Homepage sections. Copy lives in content.ts. */
import { FAQ } from "@polvo/ui";

import { CAST_SEEDS } from "../cast";
import { Character } from "../Character";
import {
  BILL,
  CLOSING,
  CONNECTIONS,
  FAQ_SECTION,
  LIMITS,
  LOOP,
  OK,
  OPEN_APP,
  PHONE,
  ROUTINES,
  START,
  TEAM,
  YOURS,
} from "../content";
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

import { Head, JoinWaitlist, OpenApp, Reveal } from "./parts";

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
        <Head
          id="limits-heading"
          eyebrow={LIMITS.eyebrow}
          heading={LIMITS.heading}
          lede={LIMITS.lede}
        />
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
