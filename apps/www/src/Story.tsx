/*
 * The story: one job, told through Polvo's states. On a wide screen Polvo stands in a column of
 * its own and stays in view; the chapter crossing the middle of the window sets its state and it
 * says that chapter's line. On a narrow screen every chapter has its own Polvo, in that state.
 *
 * The stage repeats what each chapter already says in text, so it is hidden from assistive
 * technology; each chapter keeps its own (visually hidden when wide) Polvo and line.
 */
import { PolvoCharacter, type PolvoCharacterHandle } from "@polvo/ui";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

import { CAST } from "./cast";
import { CHAPTERS, STORY, TEAM, type Chapter } from "./content";
import { useActiveId, useMediaQuery, useSeen } from "./hooks";
import {
  ApprovalMock,
  BudgetMock,
  InboxMock,
  JobMock,
  PausedMock,
  ReceiptMock,
  RoutineMock,
  TeamMock,
} from "./mocks";

const WIDE = "(min-width: 960px)";
const chapterId = (id: string) => `story-${id}`;

/** What each chapter shows of the app. */
const MOCKS: Readonly<Record<string, ReactNode>> = {
  job: <JobMock />,
  team: <TeamMock />,
  ok: (
    <>
      <ApprovalMock />
      <InboxMock />
    </>
  ),
  done: <ReceiptMock />,
  routines: <RoutineMock />,
  budget: (
    <>
      <BudgetMock />
      <PausedMock />
    </>
  ),
};

/** A line Polvo says: each word lights as it is spoken. `lit` is how many words are lit. */
export function SpokenLine({ text, lit }: { text: string; lit: number }) {
  return (
    <>
      {text.split(" ").map((word, i) => (
        <Fragment key={`${i}-${word}`}>
          <span className={i < lit ? "w is-on" : "w"}>{word}</span>{" "}
        </Fragment>
      ))}
    </>
  );
}

function Stage({ chapter, index }: { chapter: Chapter; index: number }) {
  const polvo = useRef<PolvoCharacterHandle>(null);
  const total = chapter.says.split(" ").length;
  const [spoken, setSpoken] = useState({ id: "", lit: 0 });

  useEffect(() => {
    const { id, says } = chapter;
    /* a short wait, so a fast scroll past a chapter does not start a line */
    const start = window.setTimeout(() => {
      setSpoken({ id, lit: 0 });
      polvo.current?.say(says, {
        onWord: (i) => setSpoken({ id, lit: i + 1 }),
        onEnd: () => setSpoken({ id, lit: total }),
      });
    }, 320);
    /* whatever happens to the animation, the line ends up readable */
    const settle = window.setTimeout(() => setSpoken({ id, lit: total }), 5200);
    return () => {
      window.clearTimeout(start);
      window.clearTimeout(settle);
    };
  }, [chapter, total]);

  const lit = spoken.id === chapter.id ? spoken.lit : 0;
  return (
    <div className="stage" aria-hidden="true">
      <PolvoCharacter
        ref={polvo}
        className="stage__polvo"
        size={240}
        expression={chapter.state}
        label=""
      />
      <p className="stage__state">
        <span className="eyebrow">{STORY.stageLabel}</span>
        <b data-state={chapter.state}>{chapter.stateLabel}</b>
      </p>
      <p className="stage__says">
        <SpokenLine text={chapter.says} lit={lit} />
      </p>
      <ol className="stage__steps">
        {CHAPTERS.map((c, i) => (
          <li key={c.id} className={i === index ? "is-on" : undefined} />
        ))}
      </ol>
    </div>
  );
}

function ChapterView({
  chapter,
  index,
  wide,
  children,
}: {
  chapter: Chapter;
  index: number;
  wide: boolean;
  children: ReactNode;
}) {
  const [ref, seen] = useSeen<HTMLLIElement>();
  return (
    <li
      ref={ref}
      id={chapterId(chapter.id)}
      className={seen ? "chapter reveal is-seen" : "chapter reveal"}
      data-state={chapter.state}
    >
      <div className={wide ? "chapter__polvo sr-only" : "chapter__polvo"}>
        <PolvoCharacter
          size={96}
          expression={chapter.state}
          animated={!wide}
          label={`Polvo, ${chapter.stateLabel.toLowerCase()}`}
        />
        <p className="chapter__says">“{chapter.says}”</p>
      </div>
      <p className="eyebrow">
        {String(index + 1).padStart(2, "0")} · {chapter.stateLabel}
      </p>
      <h3 className="chapter__heading">{chapter.heading}</h3>
      {chapter.body.map((text) => (
        <p key={text} className="chapter__body">
          {text}
        </p>
      ))}
      {chapter.id === "team" ? <Team /> : null}
      <div className="mocks">{children}</div>
    </li>
  );
}

/** The agents named in the story, printed on the page: a face, a name, one job. */
function Team() {
  return (
    <div className="team">
      <ul className="team__list">
        {TEAM.agents.map((agent) => (
          <li key={agent.id}>
            <PolvoCharacter spec={CAST[agent.id]} size={64} label="" />
            <p>
              <b>{agent.name}</b>
              <span>{agent.job}</span>
            </p>
          </li>
        ))}
      </ul>
      <p className="team__note">{TEAM.note}</p>
    </div>
  );
}

export function Story() {
  const wide = useMediaQuery(WIDE);
  const ids = CHAPTERS.map((c) => chapterId(c.id));
  const activeId = useActiveId(ids);
  const index = Math.max(0, ids.indexOf(activeId));
  const active = CHAPTERS[index] ?? CHAPTERS[0]!;

  return (
    <section id="story" className="block" aria-labelledby="story-heading">
      <div className="wrap">
        <header className="block-head">
          <p className="eyebrow">{STORY.eyebrow}</p>
          <h2 id="story-heading">{STORY.heading}</h2>
          <p className="lede">{STORY.lede}</p>
        </header>
        <div className="story">
          {wide ? (
            <div className="story__stage">
              <Stage chapter={active} index={index} />
            </div>
          ) : null}
          <ol className="story__chapters">
            {CHAPTERS.map((chapter, i) => (
              <ChapterView key={chapter.id} chapter={chapter} index={i} wide={wide}>
                {MOCKS[chapter.id]}
              </ChapterView>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
