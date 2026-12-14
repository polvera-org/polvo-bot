import { ClockIcon } from "@phosphor-icons/react/dist/csr/Clock";
import type { CompactionNumbers } from "@polvo/shared";
import type { AgentAvatarState } from "@polvo/ui";
import { AgentAvatar, Button, Icon, Markdown } from "@polvo/ui";
import { memo, useMemo, useState } from "react";

import type { HelperState } from "../../components/HelperRow";
import { relativeDay } from "../../lib/dates";
import { chatBreaks } from "../../lib/plainText";
import { TurnFoot } from "./Activity";
import { CallCard } from "./CallCard";
import { ChildNoteView, ChildPartCard } from "./ChildCards";
import {
  ApprovalCard,
  ChangesCard,
  EndCard,
  OtherCard,
  Picture,
  RoutineRunCard,
} from "./cards";
import { useHarnesses } from "../../api";
import { useChatEnv } from "./env";
import { Helper } from "./Helper";
import type { Row } from "./history";
import { continueWords, modelWords } from "./setup";
import { MemoryLine } from "./Memory";
import { isRunning, pendingApproval, stoppedLine, type RunPart, type RunView } from "./run";
import { ToolCallRows, useOpenRows } from "./ToolCalls";
import { turnBlocks } from "./toolRows";
import { clock, compactionNumbers, dividerWords, type DividerKind } from "./words";

/** A line across the conversation. Tap it for the one sentence that explains it. */
export function Divider({
  kind,
  compaction,
  handover,
}: {
  kind: DividerKind;
  compaction?: CompactionNumbers | undefined;
  handover?: { harness: string | null; model: string | null; workspaceName: string | null } | undefined;
}) {
  const env = useChatEnv();
  const harnesses = useHarnesses().data;
  const [open, setOpen] = useState(false);
  const where = handover
    ? continueWords({
        program: handover.harness ? modelWords(harnesses, handover.harness, handover.model).full : null,
        start: handover.workspaceName,
      })
    : "";
  const words = dividerWords(kind, env.agent.name, where || undefined);
  const numbers = compactionNumbers(compaction);
  return (
    <div
      className="chat-divider"
      data-testid="divider"
      data-kind={kind}
      {...(kind === "compacting" ? { role: "status", "aria-live": "polite" as const } : {})}
    >
      <div className="chat-divider__line">
        <Button
          variant="ghost"
          size="sm"
          className="chat-divider__label chat-plain"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {words.label}
        </Button>
      </div>
      {numbers ? <p className="chat-divider__numbers">{numbers}</p> : null}
      {compaction?.fallbackNotice ? (
        <p className="chat-divider__notice" data-testid="divider-notice">
          {compaction.fallbackNotice}
        </p>
      ) : null}
      {open ? <p className="chat-divider__why">{words.why}</p> : null}
    </div>
  );
}

const LONG_CHARS = 900;
const LONG_LINES = 14;
const isLong = (text: string) => text.length > LONG_CHARS || text.split("\n").length > LONG_LINES;
/**
 * A routine's prompt shows as one line until "Show all" (work loop first run design 2.6): it is the
 * same text every round, and the reply under it is what the owner reads. A prompt is a message
 * that started a run; an automation's post with no run (`core.send_message`: a summary, a plan) is
 * what the owner reads, and stays whole. A prompt that fits a short line has nothing to open.
 */
const SHORT_CHARS = 80;
const oneLiner = (m: { author: string; runId: string | null; text: string }) =>
  m.author === "automation" &&
  m.runId !== null &&
  (m.text.length > SHORT_CHARS || m.text.includes("\n"));

const FROM: Record<string, string> = {
  automation: "From an automation",
  channel: "From a channel",
  // Not "from Polvo": that reads as the main agent, and this is the app speaking.
  system: "A note from the app",
};

type MessageRowData = Extract<Row, { kind: "message" }>;

/** Something said to the agent: by you (right), or by whoever handed it the task (left). */
function MessageBubble({
  row,
  onRemove,
}: {
  row: MessageRowData;
  onRemove: ((messageId: string) => void) | null;
}) {
  const env = useChatEnv();
  const { message } = row;
  const own = message.author === "owner";
  const queued = message.status === "queued";
  const line = oneLiner(message);
  const long = line || isLong(message.text);
  const [all, setAll] = useState(false);
  const from = own
    ? null
    : message.author === "agent"
      ? `${env.asker?.name ?? "Another agent"} asked`
      : (FROM[message.author] ?? null);
  const classes = [
    "bubble-row",
    own ? "bubble-row--own" : "bubble-row--other",
    row.first ? "is-first" : "",
    row.last ? "is-last" : "",
  ];
  return (
    <div className={classes.filter(Boolean).join(" ")} data-testid="message">
      <div
        className={`bubble ${own ? "bubble--own" : "bubble--agent"}${queued ? " bubble--queued" : ""}`}
      >
        {from ? <p className="bubble__from">{from}</p> : null}
        {message.attachments.length > 0 ? (
          <div className="bubble__pictures" data-count={message.attachments.length}>
            {message.attachments.map((a) => (
              <Picture key={a.id} url={a.url} alt={a.name} width={a.width} height={a.height} />
            ))}
          </div>
        ) : null}
        {message.text !== "" ? (
          <div
            className={`bubble__text${long && !all ? (line ? " bubble__text--line" : " bubble__text--clamped") : ""}`}
          >
            <Markdown compact topHeading={2}>
              {chatBreaks(message.text)}
            </Markdown>
          </div>
        ) : null}
        {long ? (
          <Button
            variant="ghost"
            size="sm"
            className="bubble__more chat-plain"
            aria-expanded={all}
            onClick={() => setAll((v) => !v)}
          >
            {all ? "Show less" : "Show all"}
          </Button>
        ) : null}
        <div className="bubble__meta">
          {queued ? (
            <>
              <Icon icon={ClockIcon} size={13} />
              <span>
                {env.paused ? `Waiting: ${env.agent.name} is paused` : "Waiting its turn"}
              </span>
              {onRemove ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="bubble__remove chat-plain"
                  onClick={() => onRemove(message.id)}
                >
                  Remove
                </Button>
              ) : null}
            </>
          ) : (
            <time dateTime={message.createdAt}>{clock(message.createdAt)}</time>
          )}
        </div>
      </div>
    </div>
  );
}

/** Notices worth a second look: money, and a helper that was refused or stopped. */
const WARNING_NOTICES: ReadonlySet<string> = new Set([
  "budget_warning",
  "delegation_refused",
  "delegation_stopped",
  "delegation_interrupted",
]);

/** A hand-off's state as its row shows it: still open when its run ended (a restart) is stopped. */
function handedOffState(part: Extract<RunPart, { kind: "delegation" }>, runEnded: boolean): HelperState {
  if (part.state === null) return runEnded ? "stopped" : "working";
  return part.state === "succeeded" ? "done" : "failed";
}

/**
 * Work the agent handed to another agent: the helper's row, closed until the owner opens it.
 * `runEnded`: the run that handed it off is over, so no word on it will come any more.
 */
function HandedOff({
  part,
  runEnded,
}: {
  part: Extract<RunPart, { kind: "delegation" }>;
  runEnded: boolean;
}) {
  const env = useChatEnv();
  return (
    <Helper
      agentId={part.toAgentId}
      childSessionId={part.childSessionId}
      childRunId={part.childRunId}
      state={handedOffState(part, runEnded)}
      summary={part.summary}
      threadId={env.threadId}
      testId="handoff-card"
    />
  );
}

function Part({
  part,
  first,
  last,
  runEnded,
}: {
  part: RunPart;
  first: boolean;
  last: boolean;
  /** The turn's run is over. */
  runEnded: boolean;
}) {
  switch (part.kind) {
    case "text":
      return (
        <div
          className={`bubble bubble--agent${first ? " is-first" : ""}${last ? " is-last" : ""}`}
          data-testid="reply"
        >
          <Markdown topHeading={2}>{part.text}</Markdown>
        </div>
      );
    case "approval":
      return <ApprovalCard approval={part} />;
    case "delegation":
      return <HandedOff part={part} runEnded={runEnded} />;
    case "card":
      return <OtherCard part={part} />;
    case "notice":
      return (
        <p
          className={`chat-notice${WARNING_NOTICES.has(part.code) ? " chat-notice--warning" : ""}`}
        >
          {part.message}
        </p>
      );
    case "child":
      return <ChildPartCard part={part} />;
    case "compacted":
      return (
        <Divider
          kind="compact-self"
          compaction={{
            tokensBefore: part.preTokens,
            tokensAfter: part.postTokens,
            ...(part.postTokensEstimated ? { tokensAfterEstimated: true } : {}),
            path: "native",
            trigger: part.trigger,
          }}
        />
      );
  }
}

/** The face beside a turn: busy or asking while the run goes, flame if it broke, else at rest. */
function avatarState(run: RunView): AgentAvatarState {
  if (isRunning(run)) return pendingApproval(run) ? "needs-you" : "working";
  return run.status === "failed" || run.status === "timed_out" ? "failed" : "idle";
}

type TurnRowData = Extract<Row, { kind: "turn" }>;

/**
 * One turn of the agent: what it said and showed and the tool calls it made, as rows between its
 * words, all in the order they happened; then how the run ended, then the receipt at its foot. What
 * it says is printed on the page, not in a bubble; its face sits at the head of the turn, follows a
 * long answer down the screen, and moves only while the run is going.
 */
interface TurnProps {
  row: TurnRowData;
  /** The last turn of the scroll: its "Try again" and "Continue" still make sense. */
  newest: boolean;
  /** Its changes are the ones waiting in the current conversation. */
  actionable: boolean;
}

/** Rows are rebuilt on every change; a turn only redraws when its own run did. */
const sameTurn = (a: TurnProps, b: TurnProps) =>
  a.row.run === b.row.run &&
  a.row.live === b.row.live &&
  a.row.prompt === b.row.prompt &&
  a.row.memory?.files === b.row.memory?.files &&
  a.row.memory?.undone === b.row.memory?.undone &&
  a.newest === b.newest &&
  a.actionable === b.actionable;

const Turn = memo(function Turn({ row, newest, actionable }: TurnProps) {
  const env = useChatEnv();
  const { run } = row;
  const running = isRunning(run);
  const stopped = stoppedLine(run);
  const blocks = useMemo(() => turnBlocks(run), [run]);
  const openRows = useOpenRows();
  return (
    <article
      className={`turn${running ? " turn--live" : ""}`}
      aria-label={`${env.agent.name}${running ? ", working" : ""}`}
      data-testid={row.live ? "live-turn" : "turn"}
    >
      <div className="turn__face">
        {/* 40: a blob fills about four fifths of its box, so the body reads at about 32 px */}
        <AgentAvatar seed={env.agent.seed} size={40} state={avatarState(run)} animated={running} />
      </div>
      <div className="turn__body">
        {blocks.map((b) =>
          b.kind === "rows" ? (
            <ToolCallRows key={`rows:${b.id}`} rows={b.rows} open={openRows} />
          ) : (
            <Part
              key={`${b.part.kind}:${b.part.id}`}
              part={b.part}
              first={b.first}
              last={b.last}
              runEnded={!running}
            />
          ),
        )}
        {run.report && run.report.files.length > 0 ? (
          <ChangesCard run={run} actionable={actionable} />
        ) : null}
        <EndCard run={run} prompt={row.prompt?.text ?? ""} canAct={newest} />
        {stopped ? <p className="chat-quiet">{stopped}</p> : null}
        {row.memory && !running ? (
          <MemoryLine
            runId={run.runId}
            memory={row.memory}
            agentName={env.agent.name}
            canUndo={!env.readOnly}
          />
        ) : null}
        <TurnFoot run={run} />
      </div>
    </article>
  );
}, sameTurn);

export interface ConversationProps {
  rows: readonly Row[];
  hasOlder: boolean;
  loadingOlder: boolean;
  olderFailed: boolean;
  onLoadOlder: () => void;
  /** Take back a message that is waiting its turn. */
  onRemoveQueued: ((messageId: string) => void) | null;
  /** The conversation is being summed up: a line at the end says so until it is done. */
  compacting?: boolean;
}

/**
 * The scroll of a thread, oldest first: day lines, dividers, your bubbles, the agent's turns, a
 * routine's run cards. Earlier messages are one button (or one scroll) above.
 */
export function Conversation({
  rows,
  hasOlder,
  loadingOlder,
  olderFailed,
  onLoadOlder,
  onRemoveQueued,
  compacting = false,
}: ConversationProps) {
  const env = useChatEnv();
  const lastTurn = [...rows].reverse().find((r) => r.kind === "turn");
  // The newest changes of the current conversation: their record says where a child's work went.
  const changes = [...rows]
    .reverse()
    .find(
      (r) =>
        r.kind === "turn" &&
        r.sessionId === env.session?.id &&
        (r.run.report?.files.length ?? 0) > 0,
    );
  return (
    <div className="chat" role="log" aria-label={`Conversation with ${env.agent.name}`}>
      {hasOlder ? (
        <div className="chat-older">
          {olderFailed ? (
            <p className="chat-quiet" role="alert">
              Couldn't load earlier messages.
            </p>
          ) : null}
          <Button variant="ghost" size="sm" loading={loadingOlder} onClick={onLoadOlder}>
            {olderFailed ? "Try again" : "Show earlier messages"}
          </Button>
        </div>
      ) : null}
      {rows.map((row) => {
        switch (row.kind) {
          case "day":
            return (
              <div key={row.id} className="chat-day">
                <span>{relativeDay(row.at)}</span>
              </div>
            );
          case "hidden":
            return <Divider key={row.id} kind="hidden" />;
          case "divider":
            return (
              <Divider key={row.id} kind={row.reason} compaction={row.compaction} handover={row.handover} />
            );
          case "message":
            return <MessageBubble key={row.id} row={row} onRemove={onRemoveQueued} />;
          case "note":
            return <ChildNoteView key={row.id} note={row.note} />;
          case "routine":
            return <RoutineRunCard key={row.id} run={row.run} summary={row.summary} />;
          case "call":
            return (
              <CallCard key={row.id} agentId={row.agentId} card={row.card} text={row.text} gone={row.gone} />
            );
          case "turn":
            return (
              <Turn key={row.id} row={row} newest={row === lastTurn} actionable={row === changes} />
            );
        }
      })}
      {compacting ? <Divider kind="compacting" /> : null}
    </div>
  );
}
