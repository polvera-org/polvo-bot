import { TypingDots } from "@polvo/ui";
import { Check, ChevronDown, LoaderCircle, X } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { useChatEnv } from "./env";
import {
  activityOf,
  formatCost,
  formatDuration,
  isRunning,
  runDurationMs,
  workLine,
  type RunView,
  type WorkStep,
} from "./run";
import { clock, plural } from "./words";

/** The clock, once a second, only while someone is looking at a running timer. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function printable(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text.length > 2000 ? `${text.slice(0, 2000)}\n…` : text;
}

function StepRow({ step }: { step: WorkStep }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const input = printable(step.input);
  const outcome = step.error ?? step.result;
  const state = step.ok === null ? "running" : step.ok ? "done" : "failed";
  const stateWord = state === "running" ? "Running" : state === "done" ? "Done" : "Did not work";
  return (
    <li className={`work-step work-step--${state}`} data-testid="work-step">
      <button
        type="button"
        className="work-step__head"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="work-step__mark" aria-hidden>
          {state === "running" ? <LoaderCircle /> : state === "done" ? <Check /> : <X />}
        </span>
        <span className="work-step__label">
          {step.summary}
          <span className="chat-sr">. {stateWord}.</span>
        </span>
        {step.durationMs !== null ? (
          <span className="work-step__time">{formatDuration(step.durationMs)}</span>
        ) : null}
      </button>
      {open ? (
        <dl className="work-step__detail" id={id}>
          <div>
            <dt>Tool</dt>
            <dd>
              <code>{step.name}</code>
            </dd>
          </div>
          {input !== "" ? (
            <div>
              <dt>Asked for</dt>
              <dd>
                <pre className="polvo-scroll">{input}</pre>
              </dd>
            </div>
          ) : null}
          {outcome ? (
            <div>
              <dt>{step.error ? "What went wrong" : "Result"}</dt>
              <dd>{outcome}</dd>
            </div>
          ) : step.ok === null && step.progress ? (
            <div>
              <dt>Right now</dt>
              <dd>{step.progress}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </li>
  );
}

/** Every step of a run, one row each. The second level of detail, only ever opened by hand. */
function WorkDetails({ run, id }: { run: RunView; id: string }) {
  const running = isRunning(run);
  const now = useNow(running);
  const ms = runDurationMs(run, now);
  const facts = [
    ms !== null ? (running ? `${formatDuration(ms)} so far` : `Took ${formatDuration(ms)}`) : null,
    run.usage && run.usage.turns > 0 ? plural(run.usage.turns, "round") : null,
    run.usage && run.usage.costMicrousd > 0
      ? formatCost(run.usage.costMicrousd, run.usage.estimated)
      : null,
  ].filter(Boolean);
  return (
    <div className="work" id={id} data-testid="work-details">
      {run.steps.length === 0 ? (
        <p className="work__empty">No steps yet. It is thinking.</p>
      ) : (
        <ol className="work__steps" role="list">
          {run.steps.map((s) => (
            <StepRow key={s.id} step={s} />
          ))}
        </ol>
      )}
      {facts.length > 0 ? <p className="work__facts">{facts.join(" · ")}</p> : null}
    </div>
  );
}

/**
 * The foot of an agent's turn: all the work behind the answer, as one line.
 *
 * While the run is going it says what the agent is doing right now ("Reading the brief") and
 * nothing else; tool calls never pile up in the conversation. When the run is over it shrinks to
 * "Worked 42s · 6 steps" next to the time. Tapping either opens the steps; it closes itself again
 * when the run ends, so history stays calm.
 */
export function TurnFoot({ run }: { run: RunView }) {
  const env = useChatEnv();
  const [open, setOpen] = useState(false);
  const id = useId();
  const running = isRunning(run);
  // The steps close themselves when the run ends, so history stays calm.
  const [wasRunning, setWasRunning] = useState(running);
  if (wasRunning !== running) {
    setWasRunning(running);
    if (!running) setOpen(false);
  }

  const activity = activityOf(run, (agentId) => env.lookOf(agentId).name);
  const done = workLine(run);
  const at = run.finishedAt ?? run.startedAt;

  return (
    <div className="turn-foot">
      <div className="turn-foot__line">
        {activity ? (
          <button
            type="button"
            className={`activity activity--${activity.tone}`}
            aria-expanded={open}
            aria-controls={id}
            data-testid="activity"
            onClick={() => setOpen((v) => !v)}
          >
            <TypingDots label="" />
            <span className="activity__label" role="status" aria-live="polite">
              {activity.label}
            </span>
            <ChevronDown className="activity__chevron" aria-hidden />
            <span className="chat-sr">{open ? "Hide the steps" : "Show the steps"}</span>
          </button>
        ) : done ? (
          <button
            type="button"
            className="activity activity--done"
            aria-expanded={open}
            aria-controls={id}
            data-testid="work-line"
            onClick={() => setOpen((v) => !v)}
          >
            <span className="activity__label">{done}</span>
            <ChevronDown className="activity__chevron" aria-hidden />
            <span className="chat-sr">{open ? "Hide the steps" : "Show the steps"}</span>
          </button>
        ) : null}
        {!running && at ? (
          <time className="turn-foot__time" dateTime={at}>
            {clock(at)}
          </time>
        ) : null}
      </div>
      {open ? <WorkDetails run={run} id={id} /> : null}
    </div>
  );
}
