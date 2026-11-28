import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { CaretRightIcon } from "@phosphor-icons/react/dist/csr/CaretRight";
import { PhoneIcon } from "@phosphor-icons/react/dist/csr/Phone";
import { PhoneDisconnectIcon } from "@phosphor-icons/react/dist/csr/PhoneDisconnect";
import { PhoneXIcon } from "@phosphor-icons/react/dist/csr/PhoneX";
import { Button, EmptyState, Icon, ScrollArea } from "@polvo/ui";
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";

import { useAgents, useApproval } from "../../api";
import { ApprovalCard } from "../../components/ApprovalCard";
import { HelperRow, type HelperState } from "../../components/HelperRow";
import { PageScaffold } from "../../components/PageScaffold";
import {
  chatOfCall,
  screenOfCall,
  useLiveCallControl,
  useSessionView,
  type LiveSession,
} from "../../layout/LiveCall";
import { useAgentLook } from "../../lib/agents";
import { Helper, helperLine, useHelperRun } from "../chat/Helper";
import { lastActionOf } from "../chat/run";
import { CallCharacter } from "./CallCharacter";
import type { CallApproval, CallController, CallTask, CallView } from "./controller";
import { MuteButtons } from "./MuteButtons";
import { OnScreen } from "./OnScreen";
import { asksToStartCall, canCallAgain, characterStateOf, problemWords, statusOf } from "./state";
import { Transcript } from "./Transcript";
import { useCallDelegates, type CallDelegate, type CallDelegateState } from "./useDelegates";

import "./call.css";

/** A hand-off's state as its row shows it. */
const TASK_STATE: Record<CallTask["state"], HelperState> = {
  running: "working",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

/** A delegate's state as its row shows it. */
function helperState(state: CallDelegateState): HelperState {
  if (state === "running" || state === "queued") return "working";
  if (state === "succeeded") return "done";
  return state === "stopped" ? "stopped" : "failed";
}

/** One agent a hand-off handed work on to: the shared helper row, closed by default. */
function Delegate({
  delegate,
  threadId,
  testId,
  where,
  onHold,
}: {
  delegate: CallDelegate;
  threadId: string | null;
  testId: string;
  where?: string;
  onHold?: (held: boolean) => void;
}) {
  return (
    <Helper
      agentId={delegate.agentId}
      childSessionId={delegate.childSessionId}
      childRunId={delegate.childRunId}
      state={helperState(delegate.state)}
      summary={delegate.summary}
      threadId={threadId}
      className="call-delegate"
      testId={testId}
      where={where}
      onHold={onHold}
    />
  );
}

/**
 * A row that says while it is open or has focus inside: the live area keeps it there, the
 * transcript does not scroll it away.
 */
function HeldDelegate({
  delegate,
  threadId,
  hold,
  testId = "call-delegate",
  where,
}: {
  delegate: CallDelegate;
  threadId: string | null;
  hold: (id: string, on: boolean) => void;
  testId?: string;
  where?: string;
}) {
  const { id } = delegate;
  const onHold = useCallback((on: boolean) => hold(id, on), [hold, id]);
  return (
    <Delegate delegate={delegate} threadId={threadId} testId={testId} where={where} onHold={onHold} />
  );
}

/**
 * A hand-off itself, as a row for the agent on the call: its face and name, and while it works its
 * run's last action in the words a helper's row uses, else the hand-off's title; done, the title;
 * failed or stopped, the helper's words for it. A still row: the call's task does not say which session the
 * run is in, so there is no run to open and no "Open".
 */
function HandOff({ task, agentId }: { task: CallTask; agentId: string }) {
  const lookOf = useAgentLook();
  const state = TASK_STATE[task.state];
  const run = useHelperRun(state === "working" ? task.id : null);
  const line =
    state === "working"
      ? ((run ? lastActionOf(run, (id) => lookOf(id).name) : null) ?? task.title)
      : state === "done"
        ? task.title || "Done."
        : helperLine(state, null, null);
  return (
    <HelperRow
      look={lookOf(agentId)}
      state={state}
      line={line}
      open={false}
      href={null}
      className="call-handoff"
      testId="call-handoff"
    />
  );
}

/**
 * The agents at work on this call, newest last, one flat row each: each hand-off's own row, then
 * the agents it handed its work on to, while they work and for a while after (`DELEGATE_SEEN_MS`).
 * A hand-off's row steps aside while one of its delegates works (that is one piece of work: one
 * working row), and leaves a minute after it finished, as a delegate's does (`gone`).
 */
function AtWork({
  tasks,
  delegates,
  gone,
  agentId,
  threadId,
  hold,
}: {
  tasks: CallTask[];
  delegates: readonly CallDelegate[];
  gone: ReadonlySet<string>;
  agentId: string;
  threadId: string | null;
  hold: (id: string, on: boolean) => void;
}) {
  const rows: ReactNode[] = [];
  for (const t of tasks) {
    const mine = delegates.filter((d) => d.runId === t.id && d.live);
    const waits = mine.some((d) => helperState(d.state) === "working");
    if (!waits && !gone.has(t.id))
      rows.push(
        <li key={`handoff:${t.id}`}>
          <HandOff task={t} agentId={agentId} />
        </li>,
      );
    for (const d of mine)
      rows.push(
        <li key={d.id}>
          <HeldDelegate delegate={d} threadId={threadId} hold={hold} />
        </li>,
      );
  }
  if (!rows.length) return null;
  return (
    <ul className="call-rows" role="list" aria-label="At work">
      {rows}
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
function Notes({
  view,
  agentId,
  agentName,
  delegates,
  gone,
  threadId,
  hold,
}: {
  view: CallView;
  agentId: string;
  agentName: string;
  delegates: readonly CallDelegate[];
  gone: ReadonlySet<string>;
  threadId: string | null;
  hold: (id: string, on: boolean) => void;
}) {
  const [shown, setShown] = useState<string | null>(null);
  // Every row has left the live area and nothing waits: no notes (and no gap for them).
  const atWork = view.tasks.some((t) => !gone.has(t.id)) || delegates.some((d) => d.live);
  if (!atWork && !view.approvals.length) return null;
  const waiting = view.approvals.filter((a) => a.waiting);
  const front = waiting.find((a) => a.id === shown) ?? waiting[0];
  return (
    <ScrollArea className="call-notes" data-testid="call-notes">
      <AtWork
        tasks={view.tasks}
        delegates={delegates}
        gone={gone}
        agentId={agentId}
        threadId={threadId}
        hold={hold}
      />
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
  agentId,
  agentName,
  threadId,
  backTo,
  onAgain,
}: {
  call: CallController;
  agentId: string;
  agentName: string;
  threadId: string | null;
  backTo: string;
  onAgain: () => void;
}) {
  const navigate = useNavigate();
  const view = useSyncExternalStore(call.subscribe, call.view);
  useOnCallScreen();
  const { delegates, gone, hold } = useCallDelegates(call);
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
        <Notes
          view={view}
          agentId={view.agent?.id ?? agentId}
          agentName={name}
          delegates={delegates}
          gone={gone}
          threadId={threadId}
          hold={hold}
        />
        <Transcript
          lines={view.lines}
          agentName={name}
          captions={view.voiceMuted}
          asides={delegates}
          renderAside={(d, holdAside) => (
            <HeldDelegate
              delegate={d}
              threadId={threadId}
              hold={holdAside}
              testId="call-transcript-helper"
              where="in the transcript"
            />
          )}
        />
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
      <LiveCall
        call={call}
        agentId={session.agentId}
        agentName={name}
        threadId={session.threadId}
        backTo={backTo}
        onAgain={onAgain}
      />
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
