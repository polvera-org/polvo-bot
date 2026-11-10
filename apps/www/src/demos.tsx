/*
 * The two scenes that play: one job in the desktop app, from the first message to the result
 * (the first fold), and a Slack post approved from a phone. Both are drawn from the kit's own
 * components and follow a script (script.ts, content.ts), so they never rest on "thinking".
 *
 * A scene plays only while it is on screen and motion is on. With motion off it is one still
 * picture of the finished job.
 */
import { ChatList, ChatRow, TypingDots, usePolvoMotion, type PolvoExpression } from "@polvo/ui";
import { useEffect } from "react";

import type { CastId } from "./cast";
import { DEMO, DEMO_STEPS, PHONE, PHONE_STEPS, type DemoStepId } from "./content";
import { useInView, useScript, useTyped } from "./hooks";
import { Icon } from "./icons";
import { AskCard, Composer, Face, MockFigure, MockHead, Outcome, Thread } from "./mocks";
import { beatAt, demoView, phoneView, type DemoView, type HelperState } from "./script";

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

interface SideRow {
  who: CastId;
  name: string;
  preview: string;
  time: string;
  expression: PolvoExpression;
  tone: "default" | "accent" | "warning";
  typing: boolean;
  attention: boolean;
  selected: boolean;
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
    selected: false,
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
      selected: true,
    },
    helperRow("scout", view.scout, DEMO.scout),
    helperRow("pixel", view.pixel, DEMO.pixel),
    ...DEMO.others.map((other): SideRow => ({
      who: other.who,
      name: other.name,
      preview: other.preview,
      time: other.time,
      expression: "idle",
      tone: "default",
      typing: false,
      attention: false,
      selected: false,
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
  helper: { title: string; task: string; workingLine: string; done: string };
}) {
  const done = state === "done";
  return (
    <li className="handoff">
      <Face who={who} size={46} expression={done ? "done" : "working"} />
      <div className="handoff__text">
        <p className="handoff__title">{helper.title}</p>
        <p className="handoff__task">{helper.task}</p>
        <p className={done ? "status status--done" : "status status--working"}>
          {done ? <Icon name="check" size={15} /> : <TypingDots label="" />}
          {done ? helper.done : helper.workingLine}
        </p>
      </div>
    </li>
  );
}

/** The first fold: the app, playing one whole job. */
export function AppDemo({ onStep }: { onStep?: (step: DemoStepId) => void }) {
  const motion = usePolvoMotion();
  const [ref, inView] = useInView<HTMLElement>();
  const at = useScript(DEMO_STEPS, motion && inView);
  /* with motion off, the picture is the finished job */
  const step = DEMO_STEPS[motion ? at.index : DEMO_STEPS.length - 1]!;
  const view = demoView(step.id);
  const typed = useTyped(DEMO.you, view.typing, step.seconds * 0.85, at.round);
  const a = DEMO.approval;

  useEffect(() => {
    onStep?.(step.id);
  }, [onStep, step.id]);

  return (
    <figure ref={ref} className="mock-fig demo" data-mock="demo" data-step={step.id}>
      <Beats beats={DEMO.beats} at={beatAt(DEMO_STEPS, DEMO.beats, step.id)} done={!motion} />
      <div className="demo__app" inert>
        <div className="demo__side">
          <p className="m-group">
            <span>{DEMO.chats}</span>
          </p>
          <ChatList aria-label={DEMO.chats} className="inbox">
            {sideRows(view).map((row) => (
              <ChatRow
                key={row.who}
                name={row.name}
                avatar={<Face who={row.who} size={44} expression={row.expression} />}
                preview={row.preview}
                time={row.time}
                tone={row.tone}
                typing={row.typing}
                attention={row.attention}
                selected={row.selected}
              />
            ))}
          </ChatList>
        </div>
        <div className="demo__main">
          <MockHead
            who="polvo"
            expression={view.polvo}
            title={DEMO.lead}
            sub={view.status}
            tone={view.tone}
            busy={view.tone === "working"}
          />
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
              />
            ) : null}
            {view.approval === "yes" ? <Outcome title={a.yes} note={a.yesNote} /> : null}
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
          <Composer label={DEMO.composer} value={DEMO.you.slice(0, typed)} />
        </div>
      </div>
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
