/*
 * The app, drawn on the page. Each mock is built from the same @polvo/ui components the app uses
 * (Button, ChatRow, Switch, Input, TypingDots, AgentCharacter) in the landing's theme scope, and
 * shows only what the app has today, in the app's own words (see content.ts).
 *
 * A mock is a picture: it is `inert`, so nothing in it takes focus or a click, and the caption
 * under it says what it shows. The first fold is the one you can use (demo/AppDemo.tsx,
 * demo/shell.tsx). Anything that asks for your OK never carries a character.
 */
import { Button, ChatList, ChatRow, Switch, type PolvoExpression } from "@polvo/ui";

import { castColor } from "../cast";
import { MOCK } from "../content";
import { Icon } from "../lib/icons";
import { Face, MockFigure, MockHead } from "../screen/parts";

/** The approval card on its own, with every fact. No character on it; the action is ink. */
export function ApprovalMock() {
  const a = MOCK.approval;
  return (
    <MockFigure name="approval" caption={a.caption}>
      <MockHead who="polvo" expression="needs" title={MOCK.lead} sub={a.status} tone="needs" />
      <div className="approve" data-testid="approval-card">
        <p className="status status--needs">
          <Icon name="hand" size={14} />
          {a.status}
        </p>
        <h4 className="approve__title">{a.title.replace(`${a.status}: `, "")}</h4>
        <p className="approve__literal">{a.summary}</p>
        <dl className="facts">
          {a.facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <div className="approve__actions">
          <Button variant="primary">{a.allow}</Button>
          <Button>{a.deny}</Button>
        </div>
        <p className="approve__note">{a.note}</p>
      </div>
    </MockFigure>
  );
}

const ROW_STATE = {
  needs: "needs",
  working: "working",
  done: "done",
  failed: "failed",
} as const satisfies Record<string, PolvoExpression>;

/** Beside the card: the chat list is where you see who needs you. */
export function InboxMock() {
  const inbox = MOCK.inbox;
  return (
    <MockFigure name="inbox" caption={inbox.caption}>
      <MockHead title={inbox.title} />
      <ChatList aria-label={inbox.title} className="inbox">
        {inbox.rows.map((row) => (
          <ChatRow
            key={row.who}
            name={row.name}
            avatar={<Face who={row.who} size={44} expression={ROW_STATE[row.kind]} />}
            preview={row.preview}
            time={row.time}
            attention={row.kind === "needs"}
            typing={row.kind === "working"}
            tone={
              row.kind === "needs"
                ? "warning"
                : row.kind === "failed"
                  ? "danger"
                  : row.kind === "working"
                    ? "accent"
                    : "default"
            }
          />
        ))}
      </ChatList>
    </MockFigure>
  );
}

/** The foot of an answer, opened. */
export function ReceiptMock() {
  const r = MOCK.receipt;
  return (
    <MockFigure name="receipt" caption={r.caption}>
      <MockHead who="pixel" expression="done" title={r.title} sub={r.sub} />
      <div className="m-body">
        <div className="msg">
          <Face who="pixel" size={32} expression="idle" />
          <p className="msg__text">{r.answer}</p>
        </div>
        <div className="receipt">
          <p className="receipt__line">
            <Icon name="check" size={15} />
            <span>{r.line}</span>
            <span className="receipt__time">{r.time}</span>
          </p>
          <ol className="receipt__steps">
            {r.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className="receipt__facts">{r.facts}</p>
        </div>
      </div>
    </MockFigure>
  );
}

/** Automations are switches, and a run reports in the chat. */
export function RoutineMock() {
  const r = MOCK.routine;
  const on = r.rows.filter((row) => row.enabled);
  const off = r.rows.filter((row) => !row.enabled);
  const group = (label: string, rows: readonly (typeof r.rows)[number][]) => (
    <>
      <p className="m-group">
        <span>{label}</span>
        <span>{rows.length}</span>
      </p>
      <ul className="routines">
        {rows.map((row) => (
          <li key={row.name} className="routine">
            <div className="routine__text">
              <p className="routine__name">{row.name}</p>
              <p className="routine__when">{row.when}</p>
              <p className="routine__what">{row.what}</p>
            </div>
            <Switch aria-label={row.name} checked={row.enabled} />
          </li>
        ))}
      </ul>
    </>
  );
  return (
    <MockFigure name="routine" caption={r.caption}>
      <MockHead title={r.title} />
      {group(r.on, on)}
      {group(r.off, off)}
      <div className="run">
        <Face who={r.run.who} size={48} expression="talking" />
        <div className="run__text">
          <p className="run__head">
            <span className="run__stamp">
              <Icon name="bolt" size={14} />
              {r.run.stamp}
            </span>
            <span className="status status--done">
              <Icon name="check" size={14} />
              {r.run.status}
            </span>
          </p>
          <p>{r.run.said}</p>
          <p className="run__note">{r.run.note}</p>
          <p className="link">
            {r.run.link} <Icon name="open" size={14} />
          </p>
        </div>
      </div>
    </MockFigure>
  );
}

/** This month's spend, who spent it, and where agents stop. */
export function BudgetMock() {
  const b = MOCK.budget;
  const month = new Intl.DateTimeFormat("en", { month: "long" }).format(new Date());
  const cents = (amount: string) => Math.round(Number(amount.replace(/[^0-9.]/g, "")) * 100);
  const limit = cents(b.limits[0][1]);
  return (
    <MockFigure name="budget" caption={b.caption}>
      <MockHead title={b.title} />
      <div className="budget">
        <p className="m-label">
          {b.spentIn} {month}
        </p>
        <p className="budget__top">
          <b>{b.amount}</b>
          <span className="mono">{b.of}</span>
        </p>
        <div className="bar" role="img" aria-label={b.barLabel}>
          {b.who.map((row) => (
            <i
              key={row.who}
              style={{
                width: `${(cents(row.amount) / limit) * 100}%`,
                background: castColor(row.who),
              }}
            />
          ))}
        </div>
        <p className="m-label">{b.whoTitle}</p>
        <ul className="spend">
          {b.who.map((row) => (
            <li key={row.who}>
              <Face who={row.who} size={28} />
              <span>{row.name}</span>
              <span className="mono">{row.amount}</span>
            </li>
          ))}
        </ul>
        <p className="m-label">{b.limitsTitle}</p>
        <dl className="limits">
          {b.limits.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className="mono">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="budget__note">{b.limitsNote}</p>
      </div>
    </MockFigure>
  );
}

/** Beside the budget: a job that reached its limit waits in the chat. */
export function PausedMock() {
  const p = MOCK.budget.paused;
  return (
    <MockFigure name="paused" caption={p.caption}>
      <MockHead who="polvo" expression="sleeping" title={MOCK.lead} sub={p.sub} />
      <div className="approve" data-testid="paused-card">
        <p className="status status--needs">
          <Icon name="clock" size={14} />
          {p.sub}
        </p>
        <h4 className="approve__title">{p.title}</h4>
        <p>{p.body}</p>
        <div className="approve__actions">
          <Button variant="primary">{p.go}</Button>
          <span className="link">{p.change}</span>
        </div>
        <p className="approve__note">{p.note}</p>
      </div>
    </MockFigure>
  );
}

/** The first screen of setup. Polvo says hello; nothing here asks for access. */
export function OnboardMock() {
  const o = MOCK.onboard;
  return (
    <MockFigure name="onboard" caption={o.caption}>
      <div className="onb">
        <Face who="polvo" size={112} expression="hello" />
        <h4 className="onb__hello">{o.hello}</h4>
        <p>{o.line}</p>
        <Button variant="sky" size="lg">
          {o.go}
        </Button>
        <p className="mono onb__time">{o.time}</p>
      </div>
    </MockFigure>
  );
}
