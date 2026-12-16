import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { InfoIcon } from "@phosphor-icons/react/dist/csr/Info";
import { Button, Icon, IconButton, Popover, TypingDots } from "@polvo/ui";
import { useId, useState } from "react";

import { useRunEgress } from "../../api";
import { connectsWords, hostPort, networkSummary, refusalWords } from "../../lib/work";
import {
  activityOf,
  costLine,
  formatDuration,
  isRunning,
  isThinking,
  runDurationMs,
  thinkingPhrase,
  workLine,
  type RunNote,
  type RunView,
} from "./run";
import { clock, plural } from "./words";

import "./work.css";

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

/**
 * What a finished run took, behind its receipt: how long, how many rounds, what it cost, then where
 * its network went. The steps themselves are rows in the turn.
 */
function RunFacts({ run, id }: { run: RunView; id: string }) {
  const ms = runDurationMs(run);
  const facts = [
    ms !== null ? `Took ${formatDuration(ms)}` : null,
    run.usage && run.usage.turns > 0 ? plural(run.usage.turns, "round") : null,
    run.usage ? costLine(run.usage) : null,
  ].filter(Boolean);
  return (
    <div className="run-facts" id={id} data-testid="work-details">
      {facts.length > 0 ? <p className="run-facts__line">{facts.join(" · ")}</p> : null}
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
 * The foot of an agent's turn. While the run goes there is no line here: its running row says what
 * it is doing. The exceptions: a run still waiting for a slot, which has no row yet, says its
 * place ("Queued, 2 ahead"); a run that started and has said nothing yet shows typing dots and one
 * thinking phrase, so the wait does not look like a stall (the first token, tool row or approval
 * ends it). When it is over, the receipt: "✓ Worked 1 min · 14:02". The receipt opens what the run
 * took (rounds, cost, where its network went). Last on the line, when the run said what it may do:
 * the "About this run" mark, in the same place while the run goes and after.
 *
 * For a screen reader the running run has one live line, unseen: what it does now ("Thinking…",
 * "Needs your OK", its place in the queue). It is there for the whole
 * run, so each change is read once; it holds words only, never a running time.
 */
export function TurnFoot({ run }: { run: RunView }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const running = isRunning(run);
  const done = running ? null : workLine(run);
  const at = running ? null : (run.finishedAt ?? run.startedAt);
  const now = running ? activityOf(run) : null;
  const queued = run.status === "queued" ? now?.label : undefined;
  // Dots and a phrase while nothing has come back yet. Not read out: the live line says
  // "Thinking…" once, and the phrase must not be read on every change.
  const thinking = isThinking(run) ? thinkingPhrase(run.runId) : null;
  const live = running ? (
    <span className="chat-sr" role="status" aria-live="polite">
      {now?.label}
    </span>
  ) : null;
  const foot = Boolean(done || at || queued || thinking || run.about.length > 0);
  // One shape whatever shows, so the live line is never remounted (queued → running) and missed.
  return (
    <>
      {live}
      {foot ? (
        <div className="turn-foot">
          <div className="turn-foot__line">
            {queued ? (
              // The live line above says it; this is the same words to see.
              <p className="turn-foot__queue" aria-hidden="true" data-testid="queue-line">
                <TypingDots label="" />
                <span>{queued}</span>
              </p>
            ) : null}
            {thinking ? (
              // The live line above says "Thinking…"; this is what the wait looks like.
              <p className="turn-foot__thinking" aria-hidden="true" data-testid="thinking-line">
                <TypingDots label="" />
                <span>{thinking}</span>
              </p>
            ) : null}
            {done ? (
              <Button
                variant="ghost"
                size="sm"
                className="turn-receipt chat-plain"
                aria-expanded={open}
                aria-controls={open ? id : undefined}
                data-testid="work-line"
                onClick={() => setOpen((v) => !v)}
              >
                {run.status === "succeeded" ? <Icon icon={CheckIcon} size={14} /> : null}
                <span className="turn-receipt__label">{done}</span>
                <span className="chat-sr">. What it took</span>
              </Button>
            ) : null}
            {done && at ? (
              <span className="turn-foot__dot" aria-hidden="true">
                ·
              </span>
            ) : null}
            {at ? (
              <time className="turn-foot__time" dateTime={at}>
                {clock(at)}
              </time>
            ) : null}
            {run.about.length > 0 ? <AboutRun notes={run.about} /> : null}
          </div>
          {open && done ? <RunFacts run={run} id={id} /> : null}
        </div>
      ) : null}
    </>
  );
}
