import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { CaretRightIcon } from "@phosphor-icons/react/dist/csr/CaretRight";
import { MicrophoneIcon } from "@phosphor-icons/react/dist/csr/Microphone";
import { MicrophoneSlashIcon } from "@phosphor-icons/react/dist/csr/MicrophoneSlash";
import { PhoneDisconnectIcon } from "@phosphor-icons/react/dist/csr/PhoneDisconnect";
import { PhoneXIcon } from "@phosphor-icons/react/dist/csr/PhoneX";
import {
  Button,
  EmptyState,
  Icon,
  IconButton,
  ScrollArea,
  StatusPill,
  type StatusTone,
} from "@polvo/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";

import { useApproval } from "../../api";
import { ApprovalCard } from "../../components/ApprovalCard";
import { PageScaffold } from "../../components/PageScaffold";
import { CallCharacter } from "./CallCharacter";
import {
  createCallController,
  realCallDeps,
  type CallApproval,
  type CallController,
  type CallTask,
  type CallView,
} from "./controller";
import { OnScreen } from "./OnScreen";
import { canCallAgain, characterStateOf, problemWords, statusOf } from "./state";
import { Transcript } from "./Transcript";
import { startVoice } from "./voice";

import "./call.css";

const TASK_TONE: Record<CallTask["state"], StatusTone> = {
  running: "working",
  done: "done",
  failed: "failed",
};
const TASK_WORD: Record<CallTask["state"], string> = {
  running: "Working",
  done: "Done",
  failed: "Didn't work",
};

/** Work handed off during the call, newest last: one line each, its state in words. */
function Tasks({ tasks }: { tasks: CallTask[] }) {
  if (!tasks.length) return null;
  return (
    <ul className="call-tasks" role="list" aria-label="Work in the background">
      {tasks.map((t) => (
        <li key={t.id} className="call-task" data-testid="call-task">
          <StatusPill tone={TASK_TONE[t.state]}>{TASK_WORD[t.state]}</StatusPill>
          <span className="call-task__title">{t.title}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * One approval that work from the call waits on: the app's own approval card, read by its id and
 * answered through the approval routes. Once the server says it is settled, it is read again so
 * the card shows the answer.
 */
function Approval({
  approval,
  agentName,
  fit = false,
}: {
  approval: CallApproval;
  agentName: string;
  /** Shown in full while it waits: it fits the notes' height, its details scrolling inside. */
  fit?: boolean;
}) {
  const q = useApproval(approval.id);
  const { refetch } = q;
  useEffect(() => {
    if (!approval.waiting) void refetch();
  }, [approval.waiting, refetch]);
  if (q.data) return <ApprovalCard approval={q.data} agentName={agentName} fit={fit} />;
  if (q.isError)
    return (
      <p className="call-note" data-testid="call-approval-missing">
        {`"${approval.title}" waits for your OK, but it could not be shown here. Try again in a moment.`}
      </p>
    );
  return null;
}

/** "1 more needs your OK", "2 more need your OK". */
const moreWords = (n: number) => `${n} more ${n === 1 ? "needs" : "need"} your OK`;

/**
 * The approvals still waiting behind the one shown in full: one line each, under how many there
 * are. Pressing one shows it in full instead.
 */
function MoreApprovals({
  approvals,
  onShow,
}: {
  approvals: CallApproval[];
  onShow: (id: string) => void;
}) {
  if (!approvals.length) return null;
  const words = moreWords(approvals.length);
  return (
    <div className="call-more" role="group" aria-label={words} data-testid="call-more">
      <p className="call-note">{words}</p>
      <ul className="call-more__list" role="list">
        {approvals.map((a) => (
          <li key={a.id}>
            <Button
              variant="ghost"
              className="call-more__line"
              leadingIcon={<Icon icon={CaretRightIcon} />}
              onClick={() => onShow(a.id)}
            >
              <span className="call-more__title">{a.title}</span>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * What the call left beside the conversation: the work in the background and what waits on you.
 * Of the approvals still waiting, one is shown in full (the oldest, or the one pressed), the rest
 * one line each; answered ones stay as printed records.
 */
function Notes({ view, agentName }: { view: CallView; agentName: string }) {
  const [shown, setShown] = useState<string | null>(null);
  if (!view.tasks.length && !view.approvals.length) return null;
  const waiting = view.approvals.filter((a) => a.waiting);
  const front = waiting.find((a) => a.id === shown) ?? waiting[0];
  return (
    <ScrollArea className="call-notes" data-testid="call-notes">
      <Tasks tasks={view.tasks} />
      {view.approvals
        .filter((a) => !a.waiting)
        .map((a) => (
          <Approval key={a.id} approval={a} agentName={agentName} />
        ))}
      {front ? (
        <div className="call-notes__waiting" data-testid="call-approval" data-id={front.id}>
          <Approval key={front.id} approval={front} agentName={agentName} fit />
        </div>
      ) : null}
      <MoreApprovals approvals={waiting.filter((a) => a !== front)} onShow={setShown} />
    </ScrollArea>
  );
}

/** Mute and Hang up: the screen's bar at the bottom, the same place whatever is open above. */
function Controls({ call, view }: { call: CallController; view: CallView }) {
  const muted = view.now.muted;
  return (
    <div className="call-controls" role="group" aria-label="Call controls">
      <IconButton
        variant="secondary"
        className="call-mute"
        icon={<Icon icon={muted ? MicrophoneSlashIcon : MicrophoneIcon} />}
        aria-label={muted ? "Unmute" : "Mute"}
        aria-pressed={muted}
        disabled={view.phase === "starting"}
        onClick={() => call.setMuted(!muted)}
      />
      <Button
        variant="danger"
        tone="solid"
        leadingIcon={<Icon icon={PhoneDisconnectIcon} />}
        onClick={() => call.hangUp()}
      >
        Hang up
      </Button>
    </div>
  );
}

/**
 * Keeps a call going while this screen is up: starts it on mount, and hangs it up when the screen
 * goes (leaving the route) or the tab closes (`pagehide`, sent with `keepalive`). The hang-up on
 * unmount waits a tick, so React's development double mount does not end the call it just made.
 */
function useCallLifetime(call: CallController) {
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
    call.start();
    const onPageHide = () => call.hangUp({ keepalive: true });
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      pending.current = setTimeout(() => call.hangUp({ keepalive: true }), 0);
    };
  }, [call]);
}

function LiveCall({
  call,
  agentName,
  backTo,
  onAgain,
}: {
  call: CallController;
  agentName: string;
  backTo: string;
  onAgain: () => void;
}) {
  const navigate = useNavigate();
  const view = useSyncExternalStore(call.subscribe, call.view);
  useCallLifetime(call);
  const name = view.agent?.name ?? agentName;

  // Hung up by the owner: back to the chat it came from.
  const hungUp = view.phase === "over" && view.problem === null;
  useEffect(() => {
    if (hungUp) void navigate(backTo, { replace: true });
  }, [hungUp, backTo, navigate]);

  if (view.phase === "over" && view.problem) {
    const words = problemWords(view.problem, name);
    return (
      <div className="call-screen__over" data-testid="call-over" data-problem={view.problem.kind}>
        <EmptyState
          icon={<Icon icon={PhoneXIcon} />}
          title={words.title}
          description={words.text}
          action={
            <Button variant="primary" onClick={() => void navigate(backTo)}>
              Back to the chat
            </Button>
          }
          secondaryAction={
            canCallAgain(view.problem) ? (
              <Button
                variant="sky"
                leadingIcon={<Icon icon={ArrowCounterClockwiseIcon} />}
                onClick={onAgain}
              >
                Call again
              </Button>
            ) : null
          }
        />
        {view.lines.length ? <Transcript lines={view.lines} agentName={name} /> : null}
      </div>
    );
  }

  const status = view.phase === "starting" ? "Connecting" : statusOf(view.now);
  // The layout (call.css, DESIGN.md "Layout"): with nothing on screen the agent is large over the
  // transcript; with a card open the card takes the room and the agent steps aside (a side column
  // on a wide screen, a header row on a narrow one).
  const panel = view.deck.cards.length > 0 ? "open" : "closed";
  // Something waits on the owner's OK: the notes grow to show it whole, the transcript gives way
  // to its minimum and the agent steps back (DESIGN.md "Approvals").
  const approval = view.approvals.some((a) => a.waiting) ? "waiting" : undefined;
  return (
    <div
      className="call-screen__live"
      data-phase={view.phase}
      data-panel={panel}
      data-approval={approval}
      data-testid="call-live"
    >
      <div className="call-layout">
        <div className="call-stage" data-testid="call-stage">
          {view.agent ? (
            <CallCharacter
              agent={view.agent}
              state={characterStateOf(view.now)}
              level={call.level}
            />
          ) : (
            <div className="call-character call-character--waiting" aria-hidden="true" />
          )}
          <p className="call-status" role="status" data-testid="call-status" data-status={status}>
            {status}
          </p>
        </div>
        <OnScreen
          deck={view.deck}
          onFront={call.bringToFront}
          onClose={call.closeCard}
          onCloseAll={call.closeAll}
        />
        <Notes view={view} agentName={name} />
        <Transcript lines={view.lines} agentName={name} />
      </div>
    </div>
  );
}

/** One attempt at a call: its own controller, made once. "Call again" is a new one. */
function CallSession({
  agentId,
  threadId,
  backTo,
  onAgain,
}: {
  agentId: string;
  threadId: string | null;
  backTo: string;
  onAgain: () => void;
}) {
  const [call] = useState(() =>
    createCallController({ agentId, threadId, deps: realCallDeps(startVoice) }),
  );
  const view = useSyncExternalStore(call.subscribe, call.view);
  const name = view.agent?.name ?? "the agent";
  // While the call is on, the screen fits the window and nothing scrolls but its parts; the
  // controls are the screen's pinned footer. Once over, it is an ordinary page.
  const on = view.phase !== "over";
  return (
    <PageScaffold
      className={on ? "call-screen call-screen--live" : "call-screen"}
      title={view.agent ? `Call with ${view.agent.name}` : "Call"}
      documentTitle={view.agent ? `Call · ${view.agent.name}` : "Call"}
      back={backTo}
      width={on ? "full" : "wide"}
      padded={!on}
      footer={on ? <Controls call={call} view={view} /> : undefined}
    >
      <LiveCall call={call} agentName={name} backTo={backTo} onAgain={onAgain} />
    </PageScaffold>
  );
}

/** `/call/:agentId?thread=<id>`: a voice call with an agent, from the chat's Call button. */
export function CallScreen() {
  const { agentId = "" } = useParams();
  const [params] = useSearchParams();
  const threadId = params.get("thread");
  const backTo = threadId ? `/chat/${threadId}` : `/chats/${agentId}`;
  const [attempt, setAttempt] = useState(0);
  return (
    <CallSession
      key={`${agentId}:${threadId ?? ""}:${attempt}`}
      agentId={agentId}
      threadId={threadId}
      backTo={backTo}
      onAgain={() => setAttempt((n) => n + 1)}
    />
  );
}
