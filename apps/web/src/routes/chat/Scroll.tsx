import { AgentAvatar, Badge, Markdown } from "@polvo/ui";
import type { ReactNode } from "react";
import { Link } from "react-router";

import { isTerminal, type Session } from "../../api";
import type { AgentLook } from "../../lib/agents";
import { formatStamp } from "../../lib/dates";
import { ApprovalCard, DelegationCard, DiffCard, ToolLine } from "./cards";
import type { Block, LiveRun } from "./liveRun";
import type { TranscriptItem } from "./transcript";

/**
 * The conversation itself: owner bubbles, agent turns, dividers, run cards. `proto-chat` owns how
 * this looks; the thread frame around it (header, scroll region, composer slot) is ThreadScreen.
 */

function BlockView({
  block,
  run,
  live,
  session,
  latestDiff,
}: {
  block: Block;
  run: LiveRun;
  live: boolean;
  session: Session | null;
  latestDiff: boolean;
}) {
  switch (block.kind) {
    case "text":
      return <Markdown compact>{block.text}</Markdown>;
    case "tool":
      return <ToolLine block={block} />;
    case "approval":
      return (
        <ApprovalCard
          block={block}
          {...(live ? { runId: run.runId } : {})}
          runEnded={!live || isTerminal(run.status)}
        />
      );
    case "delegation":
      return <DelegationCard block={block} />;
    case "diff":
      return <DiffCard block={block} session={session} actionable={latestDiff} />;
  }
}

function AssistantTurn({
  agent,
  children,
  ...rest
}: {
  agent: AgentLook;
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <div className="msg msg--assistant" {...rest}>
      <span className="msg__avatar">
        <AgentAvatar seed={agent.seed} size="sm" />
      </span>
      <div className="msg__body">{children}</div>
    </div>
  );
}

function RunFailure({ message }: { message: string }) {
  return (
    <p className="form-error" role="alert">
      Something went wrong: {message}
    </p>
  );
}

const STATUS_NOTE: Partial<Record<LiveRun["status"], string>> = {
  queued: "Getting started…",
  running: "Working on it…",
  awaiting_approval: "Waiting for your OK",
};

const DIVIDER_TEXT: Record<Extract<TranscriptItem, { kind: "divider" }>["reason"], string> = {
  new: "New conversation",
  compacted: "Earlier messages were summarised to make room",
  workspace: "Moved to another workspace",
};

const RUN_BADGE: Record<string, { label: string; variant: "success" | "danger" | "neutral" }> = {
  succeeded: { label: "Done", variant: "success" },
  failed: { label: "Failed", variant: "danger" },
  canceled: { label: "Stopped", variant: "neutral" },
  running: { label: "Running", variant: "neutral" },
  queued: { label: "Starting", variant: "neutral" },
};

function RoutineRun({ item }: { item: Extract<TranscriptItem, { kind: "routine_run" }> }) {
  const badge = RUN_BADGE[item.run.status] ?? { label: item.run.status, variant: "neutral" };
  return (
    <div className="chat-card run-card" data-testid="routine-run">
      <div className="chat-card__row">
        <span className="chat-card__title">{formatStamp(item.run.startedAt)}</span>
        <Badge variant={badge.variant}>{badge.label}</Badge>
      </div>
      {item.summary ? <p className="chat-card__desc">{item.summary}</p> : null}
      <Link className="link" to={`/automations/${item.run.automationId}/runs/${item.run.id}`}>
        See what happened
      </Link>
    </div>
  );
}

export function Scroll({
  items,
  live,
  running,
  failure,
  lost,
  agent,
  session,
}: {
  items: TranscriptItem[];
  live: LiveRun | null;
  running: boolean;
  failure: string | null;
  lost: boolean;
  agent: AgentLook;
  /** The session Commit / Discard / Open PR act on. Null when there is none. */
  session: Session | null;
}) {
  // Only the newest diff in the thread carries Commit / Discard / Open PR.
  const lastDiffRun = live?.blocks.some((b) => b.kind === "diff")
    ? live.runId
    : [...items]
        .reverse()
        .find(
          (it): it is Extract<TranscriptItem, { kind: "assistant" }> =>
            it.kind === "assistant" && it.run.blocks.some((b) => b.kind === "diff"),
        )?.run.runId;
  const blocksOf = (run: LiveRun, isLive: boolean) =>
    run.blocks.map((b) => (
      <BlockView
        key={b.id}
        block={b}
        run={run}
        live={isLive}
        session={session}
        latestDiff={run.runId === lastDiffRun}
      />
    ));

  return (
    <div className="thread" aria-live="polite">
      {items.map((it) => {
        switch (it.kind) {
          case "user":
            return (
              <div key={it.id} className="msg msg--user">
                {it.text}
              </div>
            );
          case "divider":
            return (
              <div key={it.id} className="thread__divider" role="separator">
                <span>{DIVIDER_TEXT[it.reason]}</span>
              </div>
            );
          case "routine_run":
            return <RoutineRun key={it.id} item={it} />;
          case "assistant":
            return (
              <AssistantTurn key={it.id} agent={agent}>
                {blocksOf(it.run, false)}
                {it.run.error ? <RunFailure message={it.run.error.message} /> : null}
                {it.run.status === "canceled" ? (
                  <p className="msg__status text-muted">Stopped.</p>
                ) : null}
              </AssistantTurn>
            );
        }
      })}
      {live ? (
        <AssistantTurn agent={agent} data-testid="live-run">
          {blocksOf(live, true)}
          {running && STATUS_NOTE[live.status] ? (
            <p className="msg__status text-muted">{STATUS_NOTE[live.status]}</p>
          ) : null}
          {live.error ? <RunFailure message={live.error.message} /> : null}
          {live.status === "canceled" ? <p className="msg__status text-muted">Stopped.</p> : null}
        </AssistantTurn>
      ) : null}
      {!live && failure ? <RunFailure message={failure} /> : null}
      {lost ? (
        <p className="form-notice" role="status">
          Lost the connection. Reload the page to see the latest.
        </p>
      ) : null}
    </div>
  );
}
