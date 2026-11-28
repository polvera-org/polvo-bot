import type { CallCard as CallCardData } from "@polvo/shared";
import { AgentAvatar, ScrollArea, SkeletonList } from "@polvo/ui";

import { useCall } from "../../api";
import { CallLog } from "../../components/CallLog";
import { CallTasks } from "../../components/CallTasks";
import { ChatCard } from "../../components/ChatCard";
import { Disclosure } from "../../components/Disclosure";
import { formatStamp } from "../../lib/dates";
import { useChatEnv } from "./env";
import { formatDuration } from "./run";

/**
 * A voice call that ended (voice calls plan §7): printed in the chat, no box. A header with the
 * agent, "Voice call", when and how long; a row per piece of work started in the call, each
 * opening its work; the voice model's summary of the call, when one was written (what the agent
 * reads); the transcript folded away behind "Show transcript"; and a line saying whether the agent
 * has read the call yet (it reads it with the owner's next message). Work still running when the
 * card was posted is read once, when the card is drawn; nothing polls.
 */
export function CallCard({
  agentId,
  card,
  text,
  gone,
}: {
  agentId: string;
  card: CallCardData;
  text: string;
  gone: boolean;
}) {
  const env = useChatEnv();
  const agent = env.lookOf(agentId);
  const running = card.tasks.some((t) => t.state === "running");
  // Read once when work was still running; opening the transcript reads it too (one cache).
  const call = useCall(card.callSessionId, !gone && running);
  const now = new Map(call.data?.tasks.map((t) => [t.sessionId, t.state]) ?? []);
  const tasks = card.tasks.map((t) => ({ ...t, state: now.get(t.sessionId) ?? t.state }));

  return (
    <ChatCard
      icon={<AgentAvatar seed={agent.seed} size={24} />}
      title="Voice call"
      testId="call-card"
    >
      <p className="chat-card__note">
        {formatStamp(card.startedAt)} · {formatDuration(card.durationMs)}
      </p>
      <CallTasks
        tasks={tasks}
        linkOf={gone ? null : (sessionId) => `/chat/${env.threadId}/work/${sessionId}`}
      />
      {card.summary ? (
        <p className="chat-card__literal" data-testid="call-card-summary">
          {card.summary}
        </p>
      ) : null}
      <Disclosure summary="Show transcript" className="call-card__transcript">
        <Transcript callId={card.callSessionId} agentName={agent.name} text={text} gone={gone} />
      </Disclosure>
      <p className="chat-card__note" data-testid="call-card-carried">
        {gone
          ? "This call was deleted."
          : card.carried
            ? `${agent.name} has read this${card.summary ? " summary" : ""}`
            : `${agent.name} will read this${card.summary ? " summary" : ""} with your next message`}
      </p>
    </ChatCard>
  );
}

/** The unfolded transcript: read when it is opened (the disclosure mounts it only then). */
function Transcript({
  callId,
  agentName,
  text,
  gone,
}: {
  callId: string;
  agentName: string;
  text: string;
  gone: boolean;
}) {
  const call = useCall(callId, !gone);
  if (gone)
    return (
      // Deleted since: only the message's own text is left.
      <ScrollArea maxHeight={320} tabIndex={0} role="region" aria-label="Transcript">
        <p className="chat-card__literal">{text}</p>
      </ScrollArea>
    );
  if (call.isError) return <p className="chat-card__note">Couldn't read this call. Try again later.</p>;
  if (!call.data) return <SkeletonList label="Loading the transcript" rows={3} />;
  return <CallLog lines={call.data.lines} agentName={agentName} />;
}
