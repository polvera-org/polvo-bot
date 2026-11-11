import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import {
  AgentAvatar,
  Banner,
  Button,
  ChatList,
  ChatRow,
  EmptyState,
  Icon,
  SkeletonList,
  type ChatRowProps,
} from "@polvo/ui";
import { useHref, useLinkClickHandler, useLocation, useNavigate } from "react-router";

import { useAgents, useThreads, type Agent, type Thread } from "../api";
import { useAgentStatus } from "../api/agentProfile";
import { RoutineMark } from "../components/RoutineMark";
import { agentSeed } from "../lib/agents";
import { chatTime } from "../lib/dates";
import { markdownToPlain } from "../lib/plainText";
import { subjectOf } from "./places";
import { askingElsewhere, faceOfThread } from "./status";

/** What a thread's row says, from its state. One line: state replaces the last message. */
export function rowStatus(
  thread: Thread,
  agent: Agent | undefined,
  paused = false,
): Pick<ChatRowProps, "preview" | "previewPrefix" | "tone" | "typing" | "attention"> & {
  /** The state in words, for the row's accessible name. */
  spoken: string | null;
} {
  if (thread.agentDeleted) {
    // Its chat stays readable; the row says why nothing new will come.
    return {
      preview: thread.lastMessage ? markdownToPlain(thread.lastMessage.text) : "No messages",
      previewPrefix: "Agent deleted · ",
      spoken: "agent deleted",
    };
  }
  switch (thread.state) {
    case "working":
      return { preview: "Working…", tone: "accent", typing: true, spoken: "working" };
    case "compacting":
      return {
        preview: "Compacting the conversation…",
        tone: "accent",
        typing: true,
        spoken: "compacting the conversation",
      };
    case "waiting_approval":
      return {
        preview: "Needs your OK",
        tone: "warning",
        attention: true,
        spoken: "needs your OK",
      };
    case "error":
      return {
        preview: "Couldn't finish. Open to see why.",
        tone: "danger",
        spoken: "stopped on an error",
      };
    case "idle":
      break;
  }
  // Paused by the owner: still one line, with the reason nothing new will come in front of it.
  const pausedWords = paused ? { previewPrefix: "Paused · ", spoken: "paused" } : null;
  if (thread.lastMessage) {
    return {
      preview: markdownToPlain(thread.lastMessage.text),
      spoken: null,
      ...(thread.lastMessage.from === "owner" ? { previewPrefix: "You: " } : {}),
      ...pausedWords,
    };
  }
  return {
    preview: thread.kind === "routine" ? "No runs yet" : agent?.job || "Say hello",
    spoken: null,
    ...pausedWords,
  };
}

function ThreadRow({
  thread,
  agent,
  selected,
  paused = false,
}: {
  thread: Thread;
  agent: Agent | undefined;
  selected: boolean;
  /** The owner paused this agent. */
  paused?: boolean;
}) {
  const to = `/chat/${thread.id}`;
  const href = useHref(to);
  const onClick = useLinkClickHandler<HTMLElement>(to);
  const { spoken, ...status } = rowStatus(thread, agent, paused);
  const unread = thread.unreadCount;
  const label = [thread.title, spoken, unread > 0 ? `${unread} new` : null]
    .filter(Boolean)
    .join(", ");
  return (
    <ChatRow
      {...status}
      name={thread.title}
      avatar={
        thread.kind === "agent" ? (
          <AgentAvatar
            seed={agentSeed(agent ?? { name: thread.title, avatarSeed: null })}
            size={44}
            // The face says the state too, and at this size the three that matter carry a mark:
            // lime for "needs you", a check for "done, come and read", flame for "failed".
            state={faceOfThread(thread, paused)}
          />
        ) : (
          <RoutineMark />
        )
      }
      time={thread.lastMessage ? chatTime(thread.lastMessage.at) : undefined}
      unread={unread}
      selected={selected}
      href={href}
      onClick={onClick}
      actionLabel={label}
    />
  );
}

/**
 * Who needs me: one lime line at the top of the list while a chat other than the open one is
 * stopped at a question. It names the chat when there is one, counts them when there are more,
 * and goes to the first. No lime on screen means nobody is waiting on the owner.
 */
function NeedsYou({ asking }: { asking: readonly Thread[] }) {
  const navigate = useNavigate();
  const first = asking[0];
  if (!first) return null;
  return (
    <div className="roster__needs">
      <Button
        className="needs-you"
        size="sm"
        leadingIcon={<Icon icon={HandPalmIcon} size={16} />}
        onClick={() => void navigate(`/chat/${first.id}`)}
        data-testid="needs-you"
      >
        {asking.length === 1 ? `${first.title} needs you` : `${asking.length} chats need you`}
      </Button>
    </div>
  );
}

/**
 * The chat list: one row per agent you can talk to, then the routines that report back. It is the
 * app's home and, on wide screens, always in view, so you see who is working while you do
 * something else.
 */
export function Roster() {
  const threads = useThreads();
  const agents = useAgents();
  const statuses = useAgentStatus();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const subject = subjectOf(pathname);

  if (threads.isPending) return <SkeletonList label="Loading chats" rows={5} />;
  if (threads.isError) {
    return (
      <Banner
        tone="danger"
        title="Couldn't load your chats."
        action={
          <Button size="sm" onClick={() => void threads.refetch()}>
            Try again
          </Button>
        }
      />
    );
  }

  const byId = new Map((agents.data ?? []).map((a) => [a.id, a]));
  const paused = new Set((statuses.data ?? []).filter((s) => s.paused).map((s) => s.agentId));
  // Agents that only take work from other agents have no row; you reach them through their boss.
  const people = threads.data.filter(
    (t) => t.kind === "agent" && (t.agentId ? byId.get(t.agentId)?.directChat !== false : true),
  );
  const routines = threads.data.filter((t) => t.kind === "routine");
  const isSelected = (t: Thread) =>
    t.id === subject.threadId ||
    (t.kind === "agent" && t.agentId !== null && t.agentId === subject.agentId) ||
    (t.automationId !== null && t.automationId === subject.automationId);

  if (people.length === 0 && routines.length === 0) {
    return (
      <EmptyState
        // Polvo itself, standing by: the list is empty, not broken.
        icon={<AgentAvatar seed="" look="polvo" size={72} />}
        title="Nobody here yet"
        description="Add your first agent and it shows up here, ready to talk."
        action={
          <Button variant="sky" onClick={() => void navigate("/agents/new")}>
            Add an agent
          </Button>
        }
      />
    );
  }

  return (
    <>
      <NeedsYou asking={askingElsewhere([...people, ...routines], subject.threadId)} />
      {people.length > 0 ? (
        <ChatList aria-label="Agents">
          {people.map((t) => (
            <ThreadRow
              key={t.id}
              thread={t}
              agent={t.agentId ? byId.get(t.agentId) : undefined}
              selected={isSelected(t)}
              paused={t.agentId !== null && paused.has(t.agentId)}
            />
          ))}
        </ChatList>
      ) : null}
      {routines.length > 0 ? (
        <ChatList title="Routines">
          {routines.map((t) => (
            <ThreadRow key={t.id} thread={t} agent={undefined} selected={isSelected(t)} />
          ))}
        </ChatList>
      ) : null}
    </>
  );
}
