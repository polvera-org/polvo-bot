/*
 * The frame of the app in the first fold, as you can use it: a strip of the app's places on the
 * far left, the chat list next to it, and whatever you opened on the right (the app calls these
 * the roster and the stage; apps/web/src/layout/Shell.tsx).
 *
 * The places and their icons are the app's own (content.ts, PLACES). What is drawn in each is a
 * picture of that screen with the made-up job of this page: only the strip, the chat list, the
 * overview's rows and the one approval can be pressed.
 */
import {
  ChatList,
  ChatRow,
  CountBadge,
  IconButton,
  NavRow,
  SegmentedControl,
  StatusPill,
  type PolvoExpression,
} from "@polvo/ui";
import { Fragment, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import type { CastId } from "./cast";
import {
  DEMO,
  MOCK,
  OFFICE,
  OVERVIEW,
  PLACES,
  PLACES_LABEL,
  PLACES_WAITING,
  PLACE_NOTES,
  TALKS,
  TALK_WORDS,
  USAGE,
  type PlaceId,
  type Talk,
} from "./content";
import { Icon } from "./icons";
import { Composer, Face, MockHead, Thread } from "./mocks";
import { OfficeScene } from "./office";
import { folderSentence, kelpSentence, officeCount } from "./office-model";
import type { OfficeView } from "./script";

/** One row of the chat list: who, what is going on, and how it reads. */
export interface SideRow {
  who: CastId;
  name: string;
  preview: string;
  time: string;
  expression: PolvoExpression;
  tone: "default" | "accent" | "warning";
  typing: boolean;
  attention: boolean;
}

/**
 * The places, top to bottom, icons only. Each is a real button with its name; the name shows next
 * to it under the pointer and on keyboard focus. One tab stop: the arrow keys move along the
 * strip, Home and End jump to its ends.
 */
export function PlaceStrip({
  current,
  waiting,
  onOpen,
}: {
  current: PlaceId;
  /** Chats with something waiting on you: the lime dot on Chats while you are somewhere else. */
  waiting: number;
  onOpen: (place: PlaceId) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[event.key];
    if (step === undefined) return;
    const buttons = [...(nav.current?.querySelectorAll<HTMLElement>("[data-tip]") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(buttons.length - 1, at + step));
    buttons[next]?.focus();
  };
  return (
    <nav ref={nav} className="demo__strip" aria-label={PLACES_LABEL} onKeyDown={onKeyDown}>
      <ul className="strip" role="list">
        {[...PLACES.filter((p) => !p.foot), null, ...PLACES.filter((p) => p.foot)].map((place) => {
          if (!place) return <UsageMeters key="usage" />;
          const here = place.id === current;
          const dot = place.id === "chats" && !here && waiting > 0;
          return (
            <li key={place.id} className="strip__cell">
              <IconButton
                className="strip__item"
                aria-label={dot ? `${place.label}, ${waiting} ${PLACES_WAITING}` : place.label}
                /* the name is printed beside the icon instead of the browser's own tooltip */
                title=""
                data-tip={place.label}
                data-place={place.id}
                aria-current={here ? "page" : undefined}
                tabIndex={here ? 0 : -1}
                icon={<Icon name={place.icon} size={22} weight={here ? "fill" : "bold"} />}
                onClick={() => onOpen(place.id)}
              />
              {dot ? <CountBadge dot tone="warning" className="strip__dot" /> : null}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The ring's colour: sky while there is room, lime when it is nearly used up, flame at the limit. */
const usageTone = (used: number) => (used >= 100 ? "hit" : used >= 90 ? "near" : "ok");

/**
 * Soon, not in the app: one ring per subscription, low in the strip, filled by how much of its
 * limit is used. Each says its numbers in words next to it, like the places do.
 */
function UsageMeters() {
  const r = 11;
  const round = 2 * Math.PI * r;
  return (
    <>
      {USAGE.items.map((item, i) => {
        const words = `${item.name}: ${item.used}% of ${item.of} used, ${item.resets}. ${USAGE.soon}.`;
        return (
          <li key={item.id} className={i === 0 ? "strip__cell strip__cell--foot" : "strip__cell"}>
            <span
              className={`strip__usage strip__usage--${usageTone(item.used)}`}
              role="meter"
              aria-label={words}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={item.used}
              data-tip={words}
              data-usage={item.id}
              tabIndex={-1}
            >
              <svg viewBox="0 0 28 28" width="28" height="28" aria-hidden="true">
                <circle className="strip__track" cx="14" cy="14" r={r} />
                <circle
                  className="strip__used"
                  cx="14"
                  cy="14"
                  r={r}
                  strokeDasharray={`${(Math.min(item.used, 100) / 100) * round} ${round}`}
                  transform="rotate(-90 14 14)"
                />
              </svg>
              <span className="strip__name" aria-hidden="true">
                {item.name}
              </span>
            </span>
          </li>
        );
      })}
    </>
  );
}

/**
 * A diagram in an answer, printed on the message: the steps of its source as outlines joined by
 * arrows (the app draws the source itself). Preview shows the drawing, Code the text it comes
 * from.
 */
function Diagram({ diagram }: { diagram: NonNullable<Talk["diagram"]> }) {
  const [show, setShow] = useState("preview");
  return (
    <div className="diagram">
      <SegmentedControl
        size="sm"
        aria-label={TALK_WORDS.view}
        value={show}
        onValueChange={setShow}
        options={[
          { value: "preview", label: TALK_WORDS.preview },
          { value: "code", label: TALK_WORDS.code },
        ]}
      />
      {show === "code" ? (
        <pre className="diagram__code polvo-scroll" tabIndex={0}>
          {diagram.code}
        </pre>
      ) : (
        <div className="diagram__flow" role="img" aria-label={diagram.label}>
          {diagram.steps.map(([title, when], i) => (
            <Fragment key={title}>
              {i > 0 ? (
                <span className="diagram__arrow">
                  <Icon name="arrow" size={16} />
                </span>
              ) : null}
              <span className="diagram__step">
                <b>{title}</b>
                <span>{when}</span>
              </span>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

/** Files handed over with an answer: rows ruled by hairlines, each with its size and two actions. */
function Files({ files }: { files: NonNullable<Talk["files"]> }) {
  return (
    <ul className="files" aria-label={TALK_WORDS.files} inert>
      {files.map((file) => (
        <li key={file.name} className="file">
          <Icon name="pages" size={20} weight="regular" />
          <span className="file__name">{file.name}</span>
          <span className="file__size">{file.size}</span>
          <IconButton
            size="sm"
            aria-label={`${TALK_WORDS.download} ${file.name}`}
            icon={<Icon name="download" size={16} />}
          />
          <IconButton
            size="sm"
            aria-label={`${TALK_WORDS.open} ${file.name}`}
            icon={<Icon name="window" size={16} />}
          />
        </li>
      ))}
    </ul>
  );
}

/** The chat list: one row per agent. A press opens that chat. */
export function Roster({
  rows,
  selected,
  onOpen,
}: {
  rows: readonly SideRow[];
  /** The open chat, or null while another place is open. */
  selected: CastId | null;
  onOpen: (who: CastId) => void;
}) {
  return (
    <div className="demo__side">
      <p className="m-group">
        <span>{DEMO.chats}</span>
      </p>
      <div className="demo__scroll polvo-scroll">
        <ChatList aria-label={DEMO.chats} className="inbox">
          {rows.map((row) => (
            <ChatRow
              key={row.who}
              data-chat={row.who}
              name={row.name}
              avatar={<Face who={row.who} size={44} expression={row.expression} />}
              preview={row.preview}
              time={row.time}
              tone={row.tone}
              typing={row.typing}
              attention={row.attention}
              selected={row.who === selected}
              onClick={() => onOpen(row.who)}
            />
          ))}
        </ChatList>
      </div>
    </div>
  );
}

/**
 * A chat with one agent of the team, as it stands. A picture, except for a diagram's own switch:
 * the messages, the files and the message box cannot be pressed.
 */
export function TalkStage({ who, row }: { who: keyof typeof TALKS; row: SideRow }) {
  const talk: Talk = TALKS[who];
  const working = row.tone === "accent";
  return (
    <>
      <MockHead
        who={who}
        expression={row.expression}
        title={row.name}
        sub={working ? DEMO.working : talk.sub}
        tone={working ? "working" : "plain"}
        busy={working}
      />
      <div className="demo__still">
        <Thread>
          {talk.lines.map((line, i) =>
            line.from === "you" ? (
              <p key={line.text} className="msg-you">
                {line.text}
              </p>
            ) : (
              <div key={line.text} className="msg">
                <Face who={who} size={32} />
                <div className="msg__text">
                  <p>{line.text}</p>
                  {i === talk.lines.length - 1 && talk.diagram ? (
                    <Diagram diagram={talk.diagram} />
                  ) : null}
                  {i === talk.lines.length - 1 && talk.files ? <Files files={talk.files} /> : null}
                </div>
              </div>
            ),
          )}
        </Thread>
        <div inert>
          <Composer label={talk.composer} />
        </div>
      </div>
    </>
  );
}

/**
 * Overview: the office under the water (office.tsx), with the same facts as a list one press
 * away (the switch in the header). The header says how many of the octopuses drawn are at work,
 * the lead among them. A press on an agent opens its chat, as a tap does in the app.
 */
export function OverviewStage({
  rows,
  office,
  paused,
  onOpen,
}: {
  rows: readonly SideRow[];
  office: OfficeView;
  /** Off screen: the picture holds still. */
  paused: boolean;
  onOpen: (who: CastId) => void;
}) {
  const o = OVERVIEW;
  /* counted from what the picture draws, so the line and the picture cannot disagree */
  const count = officeCount(office);
  const [show, setShow] = useState("picture");
  const pick = (
    <SegmentedControl
      size="sm"
      className="office__switch"
      aria-label={OFFICE.view}
      value={show}
      onValueChange={setShow}
      options={[
        { value: "picture", label: OFFICE.picture },
        { value: "list", label: OFFICE.list },
      ]}
    />
  );
  return (
    <>
      <MockHead title={o.title} sub={`${count.working} of ${count.of} ${o.working}`} aside={pick} />
      {/* the picture is fitted to this pane and never scrolls it; the list does */}
      <div
        className={show === "picture" ? "demo__body demo__body--fit" : "demo__body polvo-scroll"}
        data-testid="demo-overview"
      >
        {show === "picture" ? (
          <OfficeScene view={office} paused={paused} onOpen={onOpen} />
        ) : (
          <OfficeList rows={rows} office={office} onOpen={onOpen} />
        )}
      </div>
    </>
  );
}

/** The office in words: what waits on you, the team, the folders, and what they can reach. */
function OfficeList({
  rows,
  office,
  onOpen,
}: {
  rows: readonly SideRow[];
  office: OfficeView;
  onOpen: (who: CastId) => void;
}) {
  const o = OVERVIEW;
  /* work handed over says who it is for, as the app's team list does */
  const working = new Map(
    office.agents
      .filter((agent) => agent.forWhom)
      .map((agent) => [
        agent.who,
        `${OFFICE.words.forLine} ${office.agents.find((a) => a.who === agent.forWhom)!.name}: ${agent.line}`,
      ]),
  );
  return (
    <>
      <p className="m-group">
        <span>{o.waiting}</span>
        <span>{office.asks.length}</span>
      </p>
      {office.asks.length === 0 ? (
        <p className="demo__quiet">{o.nothing}</p>
      ) : (
        <ul className="demo__rows" aria-label={o.waiting}>
          {office.asks.map((ask) => (
            <li key={ask.action}>
              <NavRow
                icon={<Face who={ask.who} size={40} expression="needs" />}
                label={ask.action}
                description={o.ask}
                value={
                  <StatusPill tone="needs" icon={null}>
                    {DEMO.needs}
                  </StatusPill>
                }
                onClick={() => onOpen(ask.who)}
              />
            </li>
          ))}
        </ul>
      )}
      <p className="m-group">
        <span>{o.team}</span>
        <span>{rows.length}</span>
      </p>
      <ul className="demo__rows" aria-label={o.team}>
        {rows.map((row) => (
          <li key={row.who} data-agent={row.who}>
            <NavRow
              icon={<Face who={row.who} size={40} expression={row.expression} />}
              label={row.name}
              description={working.get(row.who) ?? row.preview}
              value={
                row.tone === "warning" ? (
                  <StatusPill tone="needs" icon={null}>
                    {o.words.needs}
                  </StatusPill>
                ) : row.tone === "accent" ? (
                  <StatusPill tone="working">{o.words.working}</StatusPill>
                ) : undefined
              }
              onClick={() => onOpen(row.who)}
            />
          </li>
        ))}
      </ul>
      <Rows title={OFFICE.words.folders} count={OFFICE.folders.length}>
        {OFFICE.folders.map((folder) => (
          <li key={folder.id}>
            <b>{folder.name}</b>
            <span>{folderSentence(folder.id, office).split(". ").slice(1).join(". ")}</span>
          </li>
        ))}
      </Rows>
      <Rows title={OFFICE.words.reach} count={OFFICE.kelp.length}>
        {OFFICE.kelp.map((kelp) => (
          <li key={kelp.id}>
            <b>{kelp.name}</b>
            <span>{kelpSentence(kelp.id, office).split(": ").slice(1).join(": ")}</span>
          </li>
        ))}
      </Rows>
      <p className="demo__quiet">{OFFICE.words.hierarchy}</p>
    </>
  );
}

function Rows({
  title,
  count,
  note,
  children,
}: {
  title: string;
  count: number;
  note?: string;
  children: ReactNode;
}) {
  return (
    <>
      <p className="m-group">
        <span>{title}</span>
        <span>{count}</span>
      </p>
      {note ? <p className="demo__quiet">{note}</p> : null}
      <ul className="demo__lines">{children}</ul>
    </>
  );
}

/**
 * Review, Automations, Pages and Settings: the screen's own title and first words, and a few rows
 * of this page's made-up studio. A picture of each, not the screen itself: nothing in it can be
 * pressed.
 */
export function PlaceStage({ place }: { place: Exclude<PlaceId, "chats" | "overview"> }) {
  const n = PLACE_NOTES;
  let body: ReactNode;
  if (place === "review") {
    body = (
      <>
        <p className="demo__lede">{n.review.description}</p>
        <div className="demo__empty">
          <Icon name="plan" size={40} weight="regular" />
          <p className="m-title">{n.review.emptyTitle}</p>
          <p>{n.review.empty}</p>
        </div>
      </>
    );
  } else if (place === "automations") {
    const r = MOCK.routine;
    const group = (title: string, enabled: boolean) => {
      const rows = r.rows.filter((row) => row.enabled === enabled);
      return (
        <Rows title={title} count={rows.length}>
          {rows.map((row) => (
            <li key={row.name}>
              <b>{row.name}</b>
              <span>{row.when}</span>
            </li>
          ))}
        </Rows>
      );
    };
    body = (
      <>
        <p className="demo__lede">{n.automations.description}</p>
        {group(r.on, true)}
        {group(r.off, false)}
      </>
    );
  } else if (place === "pages") {
    const p = n.pages;
    const group = (title: string, draft: boolean, note?: string) => {
      const rows = p.rows.filter((row) => ("draft" in row && row.draft) === draft);
      return (
        <Rows title={title} count={rows.length} note={note}>
          {rows.map((row) => (
            <li key={row.name}>
              <b>{row.name}</b>
              <span>{row.line}</span>
            </li>
          ))}
        </Rows>
      );
    };
    body = (
      <>
        <p className="demo__lede">{p.description}</p>
        {group(p.live, false)}
        {group(p.rest, true, p.restNote)}
      </>
    );
  } else {
    body = n.settings.groups.map((g) => (
      <Rows key={g.title} title={g.title} count={g.items.length}>
        {g.items.map((item) => (
          <li key={item}>
            <b>{item}</b>
          </li>
        ))}
      </Rows>
    ));
  }
  return (
    <>
      <MockHead title={n[place].title} />
      <div className="demo__body polvo-scroll" data-testid={`demo-${place}`}>
        {body}
      </div>
    </>
  );
}
