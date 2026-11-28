import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { CaretRightIcon } from "@phosphor-icons/react/dist/csr/CaretRight";
import { PhoneIcon } from "@phosphor-icons/react/dist/csr/Phone";
import { PhoneDisconnectIcon } from "@phosphor-icons/react/dist/csr/PhoneDisconnect";
import { PhoneXIcon } from "@phosphor-icons/react/dist/csr/PhoneX";
import {
  AgentAvatar,
  Button,
  EmptyState,
  Icon,
  IconButton,
  ScrollArea,
  StatusPill,
  type StatusTone,
} from "@polvo/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";

import { useAgents, useApproval } from "../../api";
import { ApprovalCard } from "../../components/ApprovalCard";
import { PageScaffold } from "../../components/PageScaffold";
import { agentSeed } from "../../lib/agents";
import {
  chatOfCall,
  screenOfCall,
  useLiveCallControl,
  useSessionView,
  type LiveSession,
} from "../../layout/LiveCall";
import { CallCharacter } from "./CallCharacter";
import type { CallApproval, CallController, CallTask, CallView } from "./controller";
import { MuteButtons } from "./MuteButtons";
import { OnScreen } from "./OnScreen";
import { asksToStartCall, canCallAgain, characterStateOf, problemWords, statusOf } from "./state";
import { Transcript } from "./Transcript";
import { useCallDelegates, type CallDelegate } from "./useDelegates";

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

/** The start of a delegation message: its first line that has words. */
const firstLine = (text: string) => text.split("\n").find((l) => l.trim())?.trim() ?? "";

/**
 * One agent a hand-off handed work on to, while it works: its avatar, its name and the start of
 * what it was asked, which opens in full (plain text, scrolling past a height) and closes again.
 */
function Delegate({ delegate }: { delegate: CallDelegate }) {
  const [open, setOpen] = useState(false);
  const agent = useAgents().data?.find((a) => a.id === delegate.agentId);
  const name = agent?.name ?? "Another agent";
  const id = `call-delegate-${delegate.id}`;
  return (
    <li className="call-delegate" data-testid="call-delegate" data-open={open || undefined}>
      <div className="call-delegate__line">
        <AgentAvatar
          className="call-delegate__avatar"
          seed={agentSeed(agent ?? { name, avatarSeed: null })}
          size={20}
          characterStyle={agent?.characterStyle ?? null}
          characterLook={agent?.characterLook ?? null}
        />
        <span className="call-delegate__name">{name}</span>
        <span className="call-delegate__start">{firstLine(delegate.task)}</span>
        <IconButton
          size="sm"
          icon={<Icon icon={open ? CaretDownIcon : CaretRightIcon} />}
          aria-label={open ? `Hide what ${name} was asked` : `Show what ${name} was asked`}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((o) => !o)}
        />
      </div>
      {open ? (
        <ScrollArea
          id={id}
          className="call-delegate__task"
          role="region"
          aria-label={`What ${name} was asked`}
          tabIndex={0}
        >
          {delegate.task}
        </ScrollArea>
      ) : null}
    </li>
  );
}

/** Who the call's running work was handed on to: one plain row each, nothing when none. */
function Delegates({ delegates }: { delegates: CallDelegate[] }) {
  if (!delegates.length) return null;
  return (
    <ul className="call-delegates" role="list" aria-label="Handed on to">
      {delegates.map((d) => (
        <Delegate key={d.id} delegate={d} />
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
  // A delegate's approval: "Always allow" names the agent that asks, not the one on the call.
  if (q.data) return <ApprovalCard approval={q.data} agentName={approval.agent ?? agentName} fit={fit} />;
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
  const delegates = useCallDelegates(view.tasks);
  if (!view.tasks.length && !view.approvals.length) return null;
  const waiting = view.approvals.filter((a) => a.waiting);
  const front = waiting.find((a) => a.id === shown) ?? waiting[0];
  return (
    <ScrollArea className="call-notes" data-testid="call-notes">
      <Tasks tasks={view.tasks} />
      <Delegates delegates={delegates} />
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

/** Mute, the voice and Hang up: the screen's bar at the bottom, the same place whatever is open above. */
function Controls({
  call,
  view,
  agentName,
}: {
  call: CallController;
  view: CallView;
  agentName: string;
}) {
  return (
    <div className="call-controls" role="group" aria-label="Call controls">
      <MuteButtons call={call} view={view} agentName={agentName} />
      <Button
        variant="danger"
        tone="solid"
        leadingIcon={<Icon icon={PhoneDisconnectIcon} />}
        onClick={() => void call.hangUp()}
      >
        Hang up
      </Button>
    </div>
  );
}

/**
 * Tells the shell's call provider the call screen is up, so the sidebar's call bar steps aside and
 * what is on screen counts as seen. The call itself lives in the provider: leaving this screen
 * does not end it.
 */
function useOnCallScreen() {
  const { setOnCallScreen } = useLiveCallControl();
  useEffect(() => {
    setOnCallScreen(true);
    return () => setOnCallScreen(false);
  }, [setOnCallScreen]);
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
  useOnCallScreen();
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
        <Transcript lines={view.lines} agentName={name} captions={view.voiceMuted} />
      </div>
    </div>
  );
}

/** One attempt at a call: the provider's session, shown. "Call again" is a new session. */
function CallSession({
  session,
  backTo,
  onAgain,
}: {
  session: LiveSession;
  backTo: string;
  onAgain: () => void;
}) {
  const { call } = session;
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
      footer={on ? <Controls call={call} view={view} agentName={name} /> : undefined}
    >
      <LiveCall call={call} agentName={name} backTo={backTo} onAgain={onAgain} />
    </PageScaffold>
  );
}

/**
 * A call with another agent is going: one call at a time, and the way to it. Once that call is
 * over (`session` null), the call here waits for the owner to place it: it never starts on its own.
 */
function OtherCall({
  session,
  backTo,
  onCall,
}: {
  session: LiveSession | null;
  backTo: string;
  onCall: () => void;
}) {
  const navigate = useNavigate();
  const view = useSessionView(session);
  const name = view?.agent?.name ?? "another agent";
  return (
    <PageScaffold title="Call" documentTitle="Call" back={backTo} className="call-screen">
      <div className="call-screen__over" data-testid="call-busy" data-free={!session || undefined}>
        {session ? (
          <EmptyState
            icon={<Icon icon={PhoneIcon} />}
            title="You are already on a call"
            description={`You are on a call with ${name}. One call at a time: hang up there first to call someone else.`}
            action={
              <Button variant="primary" onClick={() => void navigate(screenOfCall(session))}>
                Go to the call
              </Button>
            }
            secondaryAction={
              <Button variant="ghost" onClick={() => void navigate(backTo)}>
                Back
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={<Icon icon={PhoneIcon} />}
            title="The other call ended"
            description="You can call now."
            action={
              <Button variant="sky" leadingIcon={<Icon icon={PhoneIcon} />} onClick={onCall}>
                Call
              </Button>
            }
            secondaryAction={
              <Button variant="ghost" onClick={() => void navigate(backTo)}>
                Back
              </Button>
            }
          />
        )}
      </div>
    </PageScaffold>
  );
}

/**
 * No call with this agent, and none was asked for: the screen was reached by its address, Back or
 * forward, or a reload. Nothing starts until the owner presses Call.
 */
function NoCall({ agentId, backTo, onCall }: { agentId: string; backTo: string; onCall: () => void }) {
  const navigate = useNavigate();
  const name = useAgents().data?.find((a) => a.id === agentId)?.name ?? null;
  return (
    <PageScaffold
      title={name ? `Call with ${name}` : "Call"}
      documentTitle={name ? `Call · ${name}` : "Call"}
      back={backTo}
      className="call-screen"
    >
      <div className="call-screen__over" data-testid="call-idle">
        <EmptyState
          icon={<Icon icon={PhoneIcon} />}
          title="No call going"
          description={`Press Call to talk with ${name ?? "the agent"}.`}
          action={
            <Button variant="sky" leadingIcon={<Icon icon={PhoneIcon} />} onClick={onCall}>
              Call
            </Button>
          }
          secondaryAction={
            <Button variant="ghost" onClick={() => void navigate(backTo)}>
              Back
            </Button>
          }
        />
      </div>
    </PageScaffold>
  );
}

/**
 * `/call/:agentId?thread=<id>`: a voice call with an agent, from the chat's Call button. The call
 * is the shell's (`layout/LiveCall.tsx`): opening this for the agent of the live call shows it;
 * with no call going a press on Call (`START_CALL`) starts one, and any other visit shows the Call
 * button; while a call with another agent goes on it says so, and the owner places this one once
 * that one is over.
 */
export function CallScreen() {
  const { agentId = "" } = useParams();
  const [params] = useSearchParams();
  const threadId = params.get("thread");
  const { session, start } = useLiveCallControl();
  const view = useSessionView(session);
  const location = useLocation();
  const navigate = useNavigate();
  const asked = asksToStartCall(location.state);
  const other = session && session.agentId !== agentId && view?.phase !== "over" ? session : null;
  const mine = session !== null && session.agentId === agentId ? session : null;
  // Turned away once (another call was going): from then on the owner places the call.
  const here = `${agentId}:${threadId ?? ""}`;
  const [refused, setRefused] = useState<string | null>(null);
  if (other && refused !== here) setRefused(here);
  const waits = refused === here;

  // No call with this agent yet, and the owner pressed Call: start one. The press is then taken
  // off the history entry, so Back, forward or a reload to it does not start another.
  useEffect(() => {
    if (!asked) return;
    if (!other && !mine && !waits) start(agentId, threadId);
    void navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [asked, other, mine, waits, start, agentId, threadId, navigate, location.pathname, location.search]);

  const back = threadId ? `/chat/${threadId}` : `/chats/${agentId}`;
  if (!mine && (other || waits))
    return (
      <OtherCall
        session={other}
        backTo={back}
        onCall={() => {
          setRefused(null);
          start(agentId, threadId);
        }}
      />
    );
  // Call was pressed: the effect above starts it, so "No call going" does not flash for a frame.
  if (!mine && asked) return null;
  if (!mine) return <NoCall agentId={agentId} backTo={back} onCall={() => start(agentId, threadId)} />;
  return (
    <CallSession
      key={mine.id}
      session={mine}
      backTo={chatOfCall(mine)}
      onAgain={() => start(agentId, mine.threadId, { again: true })}
    />
  );
}
