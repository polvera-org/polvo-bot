import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { MicrophoneIcon } from "@phosphor-icons/react/dist/csr/Microphone";
import { MicrophoneSlashIcon } from "@phosphor-icons/react/dist/csr/MicrophoneSlash";
import { PhoneDisconnectIcon } from "@phosphor-icons/react/dist/csr/PhoneDisconnect";
import { PhoneXIcon } from "@phosphor-icons/react/dist/csr/PhoneX";
import { Button, EmptyState, Icon, IconButton, StatusPill, type StatusTone } from "@polvo/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";

import { PageScaffold } from "../../components/PageScaffold";
import { CallCharacter } from "./CallCharacter";
import {
  createCallController,
  realCallDeps,
  type CallController,
  type CallTask,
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
  const muted = view.now.muted;
  return (
    <div className="call-screen__live" data-phase={view.phase}>
      <div className="call-screen__stage">
        {view.agent ? (
          <CallCharacter agent={view.agent} state={characterStateOf(view.now)} level={call.level} />
        ) : (
          <div className="call-character call-character--waiting" aria-hidden="true" />
        )}
        <p className="call-status" role="status" data-testid="call-status" data-status={status}>
          {status}
        </p>
        <Tasks tasks={view.tasks} />
      </div>
      <OnScreen
        deck={view.deck}
        onFront={call.bringToFront}
        onClose={call.closeCard}
        onCloseAll={call.closeAll}
      />
      <Transcript lines={view.lines} agentName={name} />
      <div className="call-controls" role="group" aria-label="Call controls">
        <IconButton
          variant="secondary"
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
  return (
    <PageScaffold
      className="call-screen"
      title={view.agent ? `Call with ${view.agent.name}` : "Call"}
      documentTitle={view.agent ? `Call · ${view.agent.name}` : "Call"}
      back={backTo}
      width="wide"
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
