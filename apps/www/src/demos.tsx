/*
 * The two scenes that play: one job in the desktop app, from the first message to the result
 * (the first fold), and a Slack post approved from a phone. Both are drawn from the kit's own
 * components and follow a script (script.ts, content.ts), so they never rest on "thinking".
 *
 * A scene plays only while it is on screen and motion is on. With motion off it is one still
 * picture of the finished job. The first fold can also be used: its frame is in shell.tsx.
 */
import { Button, TypingDots, usePolvoMotion } from "@polvo/ui";
import { useEffect, useState } from "react";

import type { CastId } from "./cast";
import { DEMO, DEMO_STEPS, PHONE, PHONE_STEPS, type DemoStepId, type PlaceId } from "./content";
import { useInView, useScript, useTyped } from "./hooks";
import { Icon } from "./icons";
import { AskCard, Composer, Face, MockFigure, MockHead, Outcome, Thread } from "./mocks";
import {
  beatAt,
  demoPlace,
  demoView,
  officeView,
  phoneView,
  type DemoView,
  type HelperState,
} from "./script";
import { OverviewStage, PlaceStage, PlaceStrip, Roster, TalkStage, type SideRow } from "./shell";

/**
 * The beats of a scene, in words, with the current one marked. It repeats what the picture
 * shows, so it is hidden from assistive technology; the caption says the same in a sentence.
 */
export function Beats({
  beats,
  at,
  done = false,
}: {
  beats: readonly { label: string }[];
  /** The beat the scene is on, or -1. */
  at: number;
  /** Every beat has happened (a still picture of the finished scene). */
  done?: boolean;
}) {
  return (
    <ol className="beats" aria-hidden="true">
      {beats.map((beat, i) => {
        const state = done || i < at ? "is-past" : i === at ? "is-on" : "";
        return (
          <li key={beat.label} className={state || undefined}>
            {beat.label}
          </li>
        );
      })}
    </ol>
  );
}

function helperRow(
  who: CastId,
  state: HelperState,
  helper: { name: string; idle: string; done: string },
): SideRow {
  const working = state === "working";
  return {
    who,
    name: helper.name,
    preview: working ? DEMO.working : state === "done" ? helper.done : helper.idle,
    time: state === "idle" ? "" : DEMO.time,
    expression: working ? "working" : state === "done" ? "done" : "idle",
    tone: working ? "accent" : "default",
    typing: working,
    attention: false,
  };
}

function sideRows(view: DemoView): SideRow[] {
  return [
    {
      who: "polvo",
      name: DEMO.lead,
      preview: view.result ? DEMO.answer : view.status,
      time: view.sent ? DEMO.time : "",
      expression: view.polvo,
      tone: view.tone === "needs" ? "warning" : view.tone === "working" ? "accent" : "default",
      typing: view.tone === "working",
      attention: view.tone === "needs",
    },
    helperRow("scout", view.scout, DEMO.scout),
    helperRow("pixel", view.pixel, DEMO.pixel),
    helperRow("quill", view.quill, DEMO.quill),
    ...DEMO.others.map((other): SideRow => ({
      who: other.who,
      name: other.name,
      preview: other.preview,
      time: other.time,
      expression: "idle",
      tone: "default",
      typing: false,
      attention: false,
    })),
  ];
}

function Handoff({
  who,
  state,
  helper,
}: {
  who: CastId;
  state: HelperState;
  helper: { title: string; task: string; workingLine: string; done: string; stopped?: string };
}) {
  const done = state === "done";
  /* work that was under way and is not any more: you said no */
  const stopped = state === "idle" && helper.stopped !== undefined;
  return (
    <li className="handoff">
      <Face who={who} size={46} expression={done ? "done" : stopped ? "idle" : "working"} />
      <div className="handoff__text">
        <p className="handoff__title">{helper.title}</p>
        <p className="handoff__task">{helper.task}</p>
        <p
          className={
            done
              ? "status status--done"
              : stopped
                ? "status status--quiet"
                : "status status--working"
          }
        >
          {done ? <Icon name="check" size={15} /> : stopped ? null : <TypingDots label="" />}
          {done ? helper.done : stopped ? helper.stopped : helper.workingLine}
        </p>
      </div>
    </li>
  );
}

/**
 * The chat with Polvo: the job, as far as `view` says it has got. A picture while the script
 * plays; once it is yours (`live`), the approval can be answered.
 */
function LeadStage({
  view,
  live,
  denied,
  typed,
  onAnswer,
}: {
  view: DemoView;
  live: boolean;
  /** You said no: nothing went out, and Polvo says what happens to the draft. */
  denied: boolean;
  /** What has been typed into the message box so far. */
  typed: string;
  onAnswer: (answer: "yes" | "no") => void;
}) {
  const a = DEMO.approval;
  return (
    <>
      <MockHead
        who="polvo"
        expression={view.polvo}
        title={DEMO.lead}
        sub={view.status}
        tone={view.tone}
        busy={view.tone === "working"}
      />
      {/* a picture while the script plays; once it is yours, the approval can be answered */}
      <div className="demo__still" inert={!live}>
        <Thread>
          {view.sent ? <p className="msg-you enter">{DEMO.you}</p> : null}
          {view.thinking ? (
            <div className="msg enter">
              <Face who="polvo" size={32} />
              <p className="msg__text msg__text--quiet">
                <TypingDots label="" /> {DEMO.thinking}
              </p>
            </div>
          ) : null}
          {view.plan ? (
            <div className="msg enter">
              <Face who="polvo" size={32} />
              <p className="msg__text">{DEMO.plan}</p>
            </div>
          ) : null}
          {view.handoffs ? (
            <ul className="handoffs enter">
              <Handoff who="scout" state={view.scout} helper={DEMO.scout} />
              <Handoff who="pixel" state={view.pixel} helper={DEMO.pixel} />
            </ul>
          ) : null}
          {view.approval === "waiting" || view.approval === "pressed" ? (
            <AskCard
              testId="demo-approval"
              status={a.status}
              action={a.action}
              summary={a.summary}
              allow={a.allow}
              deny={a.deny}
              pressed={view.approval === "pressed"}
              onAllow={() => onAnswer("yes")}
              onDeny={() => onAnswer("no")}
            />
          ) : null}
          {view.approval === "yes" ? <Outcome title={a.yes} note={a.yesNote} /> : null}
          {denied ? <Outcome title={a.no} note={a.noNote} refused /> : null}
          {denied ? (
            <div className="msg enter">
              <Face who="polvo" size={32} />
              <p className="msg__text">{DEMO.denied}</p>
            </div>
          ) : null}
          {view.result ? (
            <div className="msg enter">
              <Face who="polvo" size={32} />
              <div className="msg__text">
                <p>{DEMO.answer}</p>
                <p className="receipt__line">
                  <Icon name="check" size={15} />
                  <span>{DEMO.receipt}</span>
                  <span className="mono">{DEMO.cost}</span>
                  <span className="receipt__time">{DEMO.time}</span>
                </p>
              </div>
            </div>
          ) : null}
        </Thread>
        <div inert>
          <Composer label={DEMO.composer} value={typed} />
        </div>
      </div>
    </>
  );
}

/** How you answered the one approval of the job, once you have taken over. */
type Answer = "waiting" | "yes" | "no";

/** What you have open while the app is in your hands. Null while the job plays by itself. */
interface Taken {
  place: PlaceId;
  who: CastId;
  /** On a narrow screen only one of the two shows: the chat list, or what you opened. */
  pane: "list" | "stage";
  answer: Answer;
}

/** Where the app starts when you take it over: the chat with Polvo, the approval unanswered. */
const AT_REST: Taken = { place: "chats", who: "polvo", pane: "stage", answer: "waiting" };

/** The step of the script the job stands at once it is yours. */
const takenStep = (answer: Answer): DemoStepId => (answer === "yes" ? "result" : "ask");

/**
 * The job as it stands once you take over: stopped where it needs you, then as you answered.
 * A no leaves the page a draft: nothing is waiting any more and nothing went out.
 */
function takenView(answer: Answer): DemoView {
  if (answer === "yes") return demoView("result");
  const asking = demoView("ask");
  if (answer === "waiting") return asking;
  return {
    ...asking,
    approval: "none",
    pixel: "idle",
    polvo: "idle",
    status: DEMO.leadIdle,
    tone: "plain",
  };
}

/** What is open when it is not the chat with Polvo: the overview, another place, or another chat. */
function OtherStage({
  place,
  who,
  rows,
  view,
  paused,
  onOpen,
}: {
  place: PlaceId;
  who: CastId;
  rows: readonly SideRow[];
  view: DemoView;
  paused: boolean;
  onOpen: (who: CastId) => void;
}) {
  if (place === "overview") {
    /* a run that waits on you still holds its slot */
    const running = rows.filter((row) => row.typing || row.attention).length;
    return (
      <OverviewStage
        rows={rows}
        office={officeView(view)}
        running={running}
        paused={paused}
        onOpen={onOpen}
      />
    );
  }
  if (place !== "chats") return <PlaceStage place={place} />;
  if (who === "polvo") return null;
  return <TalkStage who={who} row={rows.find((row) => row.who === who)!} />;
}

/** Under the app: what it is doing, and, once it is yours, the way back to the script. */
function Hint({
  answer,
  motion,
  onReplay,
}: {
  /** Undefined while the job plays by itself. */
  answer: Answer | undefined;
  motion: boolean;
  onReplay: () => void;
}) {
  return (
    <div className="demo__hint">
      <p role="status">
        {answer === undefined ? DEMO.hint : answer === "waiting" ? DEMO.taken : DEMO.answered}
      </p>
      {answer === undefined ? null : (
        <Button size="sm" onClick={onReplay}>
          <Icon name="replay" size={15} />
          {motion ? DEMO.replay : DEMO.back}
        </Button>
      )}
    </div>
  );
}

/**
 * The first fold: the app, playing one whole job, until you press something in it. From then on
 * it is yours: the job stops at the approval, which you can answer, and the places and chats open
 * as you press them. "Play the job again" hands it back to the script.
 */
export function AppDemo({ onStep }: { onStep?: (step: DemoStepId) => void }) {
  const motion = usePolvoMotion();
  const [ref, inView] = useInView<HTMLElement>();
  const [taken, setTaken] = useState<Taken | null>(null);
  const at = useScript(DEMO_STEPS, motion && inView && !taken);
  /* with motion off, the picture is the finished job */
  const step = DEMO_STEPS[motion ? at.index : DEMO_STEPS.length - 1]!;
  const shown: DemoStepId = taken ? takenStep(taken.answer) : step.id;
  const view = taken ? takenView(taken.answer) : demoView(step.id);
  const typed = useTyped(DEMO.you, view.typing, step.seconds * 0.85, at.round);
  const live = taken !== null;

  useEffect(() => {
    onStep?.(shown);
  }, [onStep, shown]);

  /* what is open: yours once you have taken over; until then the script picks the place (the
     office first, the chat when you ask and when you are asked). A still picture is the chat. */
  const scripted: Taken = { ...AT_REST, place: motion ? demoPlace(step.id) : "chats" };
  const { place, who, pane } = taken ?? scripted;
  const rows = sideRows(view);
  const waiting = view.approval === "waiting" ? 1 : 0;

  const take = (change: Partial<Taken> = {}) =>
    setTaken((now) => ({
      ...(now ?? scripted),
      ...change,
    }));
  /* on a narrow screen Chats is the list, as on a phone; any other place fills the stage */
  const openPlace = (next: PlaceId) =>
    take({ place: next, pane: next === "chats" ? "list" : "stage" });
  const openChat = (next: CastId) => take({ place: "chats", who: next, pane: "stage" });

  return (
    <figure
      ref={ref}
      className="mock-fig demo"
      data-mock="demo"
      data-step={shown}
      data-taken={taken ? "" : undefined}
    >
      <Beats
        beats={DEMO.beats}
        at={beatAt(DEMO_STEPS, DEMO.beats, shown)}
        done={!motion && !taken}
      />
      {/* a press anywhere in the app takes it over, so the approval can be answered too */}
      <div
        className="demo__app"
        data-open={place}
        data-pane={pane}
        onPointerDown={taken ? undefined : () => take()}
      >
        <PlaceStrip current={place} waiting={waiting} onOpen={openPlace} />
        <Roster rows={rows} selected={place === "chats" ? who : null} onOpen={openChat} />
        <div className="demo__main">
          {place === "chats" && who === "polvo" ? (
            <LeadStage
              view={view}
              live={live}
              denied={view.approval === "none" && live}
              typed={DEMO.you.slice(0, typed)}
              onAnswer={(answer) => take({ answer })}
            />
          ) : (
            <OtherStage
              place={place}
              who={who}
              rows={rows}
              view={view}
              paused={!inView}
              onOpen={openChat}
            />
          )}
        </div>
      </div>
      <Hint
        answer={live ? taken.answer : undefined}
        motion={motion}
        onReplay={() => setTaken(null)}
      />
      <figcaption className="mock-cap">{DEMO.caption}</figcaption>
    </figure>
  );
}

/** The same app on a phone: a Slack post goes out only after you allow the exact text. */
export function PhoneDemo() {
  const motion = usePolvoMotion();
  const [ref, inView] = useInView<HTMLElement>();
  const at = useScript(PHONE_STEPS, motion && inView);
  const step = PHONE_STEPS[motion ? at.index : PHONE_STEPS.length - 1]!;
  const view = phoneView(step.id);
  const m = PHONE.mock;
  const a = m.approval;

  return (
    <MockFigure
      name="phone"
      caption={PHONE.caption}
      className="phone-fig"
      frame="phone"
      figureRef={ref}
    >
      <p className="phone__bar">
        <span>{m.time}</span>
      </p>
      <MockHead
        who="quill"
        expression={view.quill}
        title={m.title}
        sub={view.status}
        tone={view.tone}
        busy={view.tone === "working"}
      />
      <Thread>
        {view.sent ? <p className="msg-you enter">{m.you}</p> : null}
        {view.draft ? (
          <div className="msg enter">
            <Face who="quill" size={32} />
            <p className="msg__text">{m.draft}</p>
          </div>
        ) : null}
        {view.approval === "waiting" || view.approval === "pressed" ? (
          <AskCard
            testId="phone-approval"
            status={a.status}
            action={a.action}
            summary={a.message}
            facts={a.facts}
            allow={a.allow}
            deny={a.deny}
            pressed={view.approval === "pressed"}
          />
        ) : null}
        {view.approval === "yes" ? <Outcome title={a.yes} note={a.yesNote} /> : null}
        {view.posted ? (
          <div className="msg enter">
            <Face who="quill" size={32} />
            <p className="msg__text">{m.posted}</p>
          </div>
        ) : null}
      </Thread>
      <Composer label={m.composer} />
      <span className="phone__home" />
    </MockFigure>
  );
}
