import { PhoneDisconnectIcon } from "@phosphor-icons/react/dist/csr/PhoneDisconnect";
import { AgentAvatar, Icon, IconButton } from "@polvo/ui";
import { useEffect, useState } from "react";
import { useHref, useLinkClickHandler } from "react-router";

import { useAgents } from "../api";
import { agentSeed } from "../lib/agents";
import { MuteButtons } from "../routes/call/MuteButtons";
import { statusOf } from "../routes/call/state";
import { elapsedLabel } from "../routes/chat/dictation";
import {
  screenOfCall,
  useIsOnCall,
  useLiveCallControl,
  useSessionView,
  type LiveSession,
} from "./LiveCall";

import "./callbar.css";

/**
 * Whether the call bar shows: a call is going and the owner is not on its screen. Follows only
 * that, not the call's every change, so the shell is not redrawn with each line said.
 */
export function useCallBarShown(): boolean {
  const { onCallScreen } = useLiveCallControl();
  return useIsOnCall() && !onCallScreen;
}

/**
 * After Hang up in the bar, which goes with the call: focus lands on the main region, not on the
 * page's body.
 */
function focusMain() {
  document.getElementById("shell-stage")?.focus();
}

/** The time on the call, from the moment the voice connected, read again every second. */
function useElapsed(since: number | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  return since === null ? null : elapsedLabel(now - since);
}

function Bar({ session, place }: { session: LiveSession; place: "side" | "top" }) {
  const { call } = session;
  const { seenCards } = useLiveCallControl();
  const view = useSessionView(session)!;
  const agents = useAgents().data;
  const to = screenOfCall(session);
  const href = useHref(to);
  const onClick = useLinkClickHandler<HTMLAnchorElement>(to);
  const elapsed = useElapsed(view.connectedAt);

  const known = agents?.find((a) => a.id === session.agentId);
  const name = view.agent?.name ?? known?.name ?? "the agent";
  const seed = agentSeed(view.agent ?? known ?? { name, avatarSeed: null });
  const status = view.phase === "starting" ? "Connecting" : statusOf(view.now);
  const asks = view.approvals.some((a) => a.waiting);
  const fresh = view.deck.cards.some((c) => !seenCards.has(c.id));

  return (
    <section
      className="call-bar"
      data-place={place}
      aria-label="Call"
      data-testid="call-bar"
      data-asks={asks || undefined}
    >
      {/* A name of its own: the ticking clock and the notices are not part of it. */}
      <a
        className="call-bar__link"
        href={href}
        onClick={onClick}
        aria-label={`On a call with ${name}: back to the call`}
        data-testid="call-bar-link"
      >
        <AgentAvatar
          className="call-bar__avatar"
          seed={seed}
          size={28}
          characterStyle={view.agent?.characterStyle ?? null}
          characterLook={view.agent?.characterLook ?? null}
          state={view.now.speaking ? "talking" : "idle"}
        />
        <span className="call-bar__words">
          <span className="call-bar__title">On a call with {name}</span>
          <span className="call-bar__meta">
            <span className="call-bar__status" data-status={status} data-testid="call-bar-status">
              {status}
            </span>
            {elapsed ? (
              <span className="call-bar__time" aria-hidden="true" data-testid="call-bar-time">
                {elapsed}
              </span>
            ) : null}
          </span>
          {/* What waits on the owner back on the call screen. Answered there, not here. */}
          <span className="call-bar__notices" aria-live="polite" data-testid="call-bar-notices">
            {asks ? <span className="call-bar__asks">Needs your OK</span> : null}
            {fresh ? <span className="call-bar__fresh">New on the call screen</span> : null}
          </span>
        </span>
      </a>
      <div className="call-bar__controls" role="group" aria-label="Call controls">
        <MuteButtons call={call} view={view} agentName={name} size="sm" />
        <IconButton
          variant="danger"
          size="sm"
          className="call-bar__hang-up"
          icon={<Icon icon={PhoneDisconnectIcon} />}
          aria-label="Hang up"
          onClick={() => {
            void call.hangUp();
            focusMain();
          }}
        />
      </div>
    </section>
  );
}

/**
 * "On a call with …": the live call, while the owner is anywhere but its screen (issue #64,
 * round 2). The top of the sidebar on wide screens (`place="side"`); the top of the window on a
 * phone, or on a tablet screen that took the whole width (`place="top"`), where the sidebar is
 * not shown. The words and the avatar lead back to the call; the microphone, the agent's voice
 * and Hang up work from here as they do on the call screen.
 */
export function CallBar({ place }: { place: "side" | "top" }) {
  const { session } = useLiveCallControl();
  const shown = useCallBarShown();
  if (!session || !shown) return null;
  return <Bar session={session} place={place} />;
}
