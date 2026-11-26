import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { CircleNotchIcon } from "@phosphor-icons/react/dist/csr/CircleNotch";
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { InfoIcon } from "@phosphor-icons/react/dist/csr/Info";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import { Button, Icon, IconButton, Popover, TypingDots } from "@polvo/ui";
import { useEffect, useId, useState } from "react";

import { useRunEgress } from "../../api";
import { connectsWords, hostPort, networkSummary, refusalWords } from "../../lib/work";
import { useChatEnv } from "./env";
import {
  activityOf,
  costLine,
  formatDuration,
  isRunning,
  pendingApproval,
  runDurationMs,
  workLine,
  workRows,
  type RunNote,
  type RunView,
  type WorkStep,
} from "./run";
import { clock, plural } from "./words";

import "./work.css";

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
      <Button
        variant="ghost"
        size="sm"
        className="work-step__head chat-plain"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="work-step__mark" aria-hidden>
          <Icon
            icon={state === "running" ? CircleNotchIcon : state === "done" ? CheckIcon : XIcon}
            size={14}
          />
        </span>
        <span className="work-step__label">
          {step.summary}
          <span className="chat-sr">. {stateWord}.</span>
        </span>
        {step.durationMs !== null ? (
          <span className="work-step__time">{formatDuration(step.durationMs)}</span>
        ) : null}
      </Button>
      {open ? (
        <dl className="work-step__detail" id={id}>
          {step.allowed !== undefined ? (
            <div>
              <dt>Allowed without asking</dt>
              <dd>{step.allowed}</dd>
            </div>
          ) : (
            <div>
              <dt>Tool</dt>
              <dd>
                <code>{step.name}</code>
              </dd>
            </div>
          )}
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

/**
 * Where the run's network went (agent-computer design 10): the hosts it reached with how often,
 * the refused ones with why. Host names only; the proxy never sees a path or a body. Nothing when
 * the run made no connection through it (a run without a computer).
 */
export function NetworkSection({ runId }: { runId: string }) {
  const egress = useRunEgress(runId);
  const items = egress.data ?? [];
  if (egress.isError)
    return <p className="work__empty">Couldn&apos;t read where this run&apos;s network went.</p>;
  if (items.length === 0) return null;
  return (
    <section className="work-net" aria-label="Network" data-testid="work-network">
      <h4 className="work-net__head">Network · {networkSummary(items)}</h4>
      <ul className="work-net__list" role="list">
        {items.map((h) => (
          <li
            key={`${h.host}:${h.port}:${h.allowed}`}
            className={`work-net__host${h.allowed ? "" : " work-net__host--refused"}`}
          >
            <span className="work-net__name">{hostPort(h)}</span>
            <span>{connectsWords(h.connects)}</span>
            {h.allowed ? null : <span className="work-net__why">Refused: {refusalWords(h.reason)}</span>}
          </li>
        ))}
      </ul>
    </section>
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
    run.usage ? costLine(run.usage) : null,
  ].filter(Boolean);
  const rows = workRows(run);
  return (
    <div className="work" id={id} data-testid="work-details">
      {rows.length === 0 ? (
        <p className="work__empty">No steps yet. It is thinking.</p>
      ) : (
        <ol className="work__steps" role="list">
          {rows.map((s) => (
            <StepRow key={s.id} step={s} />
          ))}
        </ol>
      )}
      {facts.length > 0 ? <p className="work__facts">{facts.join(" · ")}</p> : null}
      <NetworkSection runId={run.runId} />
    </div>
  );
}

/**
 * What this run may do and where it works, behind one quiet mark at the foot of the turn. The
 * engine says it at the start of every run; in the conversation it would stand above the answer,
 * so it is one tap away instead, whole and in order.
 */
function AboutRun({ notes }: { notes: readonly RunNote[] }) {
  return (
    <Popover
      aria-label="About this run"
      placement="top-start"
      className="about-run"
      trigger={({ ref, ...props }) => (
        <IconButton
          ref={ref}
          {...props}
          size="sm"
          className="about-run__mark"
          icon={<Icon icon={InfoIcon} size={14} />}
          aria-label="About this run"
          data-testid="about-run"
        />
      )}
    >
      <ul className="about-run__list" role="list" data-testid="about-run-notes">
        {notes.map((n) => (
          <li key={n.id}>{n.message}</li>
        ))}
      </ul>
    </Popover>
  );
}

/**
 * The foot of an agent's turn: all the work behind the answer, as one line.
 *
 * While the run is going it says what the agent is doing right now ("Reading the brief") and
 * nothing else; tool calls never pile up in the conversation. When the run is over it shrinks to
 * "Worked 42s · 6 steps" next to the time. Tapping either opens the steps; it closes itself again
 * when the run ends, so history stays calm. Last on the line, when the run said what it may do:
 * the "About this run" mark, in the same place while the run goes and after.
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
  /** Stopped at a question for the owner (not "waiting for a helper", which is still work). */
  const asking = activity !== null && Boolean(pendingApproval(run));

  return (
    <div className="turn-foot">
      <div className="turn-foot__line">
        {activity ? (
          <Button
            variant="ghost"
            size="sm"
            className={`activity activity--${activity.tone}${asking ? " activity--needs" : ""} chat-plain`}
            aria-expanded={open}
            aria-controls={id}
            data-testid="activity"
            onClick={() => setOpen((v) => !v)}
          >
            {/* Work in motion is sky with moving dots; a question for the owner is a still lime
                pill. Waiting for a helper is still work in motion. */}
            {asking ? <Icon icon={HandPalmIcon} size={14} /> : <TypingDots label="" />}
            <span className="activity__label" role="status" aria-live="polite">
              {activity.label}
            </span>
            <Icon icon={CaretDownIcon} size={14} className="activity__chevron" />
            <span className="chat-sr">{open ? "Hide the steps" : "Show the steps"}</span>
          </Button>
        ) : done ? (
          <Button
            variant="ghost"
            size="sm"
            className="activity activity--done chat-plain"
            aria-expanded={open}
            aria-controls={id}
            data-testid="work-line"
            onClick={() => setOpen((v) => !v)}
          >
            {/* The receipt of a finished run: a check, how long, how many steps. */}
            {run.status === "succeeded" ? <Icon icon={CheckIcon} size={14} /> : null}
            <span className="activity__label">{done}</span>
            <Icon icon={CaretDownIcon} size={14} className="activity__chevron" />
            <span className="chat-sr">{open ? "Hide the steps" : "Show the steps"}</span>
          </Button>
        ) : null}
        {!running && at ? (
          <time className="turn-foot__time" dateTime={at}>
            {clock(at)}
          </time>
        ) : null}
        {run.about.length > 0 ? <AboutRun notes={run.about} /> : null}
      </div>
      {open ? <WorkDetails run={run} id={id} /> : null}
    </div>
  );
}
