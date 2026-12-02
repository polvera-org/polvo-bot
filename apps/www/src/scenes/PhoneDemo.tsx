/*
 * The scene on a phone: a Slack post approved from it. Drawn from the kit's own components, it
 * follows a script (phone-view.ts, content.ts), so it never rests on "thinking".
 *
 * It plays only while it is on screen and motion is on. With motion off it is one still picture
 * of the finished job.
 */
import { usePolvoMotion } from "@polvo/ui";

import { PHONE, PHONE_STEPS } from "../content";
import { useInView, useScript } from "../lib/hooks";
import { AskCard, Composer, Face, MockFigure, MockHead, Outcome, Thread } from "../screen/parts";

import { phoneView } from "./phone-view";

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
