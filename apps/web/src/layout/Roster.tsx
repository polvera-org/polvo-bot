import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { waitsOnOwner } from "@polvo/shared";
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

import {
  useAgents,
  useAutomations,
  useReview,
  useThread,
  useThreads,
  type Agent,
  type Thread,
} from "../api";
import { useAgentStatus } from "../api/agentProfile";
import { RoutineMark } from "../components/RoutineMark";
import { agentSeed } from "../lib/agents";
import { chatTime } from "../lib/dates";
import { useMessageAgent } from "../lib/messageAgent";
import { markdownToPlain } from "../lib/plainText";
import { subjectOf } from "./places";
import { SlotMeter } from "./SlotMeter";
import { faceOfThread } from "./status";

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
    preview:
      thread.kind === "routine"
        ? "No runs yet"
        : thread.isDefault === false
          ? "Nothing said yet"
          : agent?.job || "Say hello",
    spoken: null,
    ...pausedWords,
  };
}

/**
 * The agent's row while one of its other chats is busy and its main one is not: the row still
 * says so, also when it is closed (the dot of the plan: lime when one waits on you, sky dots
 * while one works).
 */
export function agentRowStatus(
  main: Thread,
  others: readonly Thread[],
  agent: Agent | undefined,
  paused = false,
): ReturnType<typeof rowStatus> {
  const own = rowStatus(main, agent, paused);
  if (main.agentDeleted || main.state !== "idle") return own;
  const asking = others.find((t) => t.state === "waiting_approval");
  if (asking)
    return {
      preview: `Needs your OK in ${asking.title}`,
      tone: "warning",
      attention: true,
      spoken: `needs your OK in ${asking.title}`,
    };
  const working = others.find((t) => t.state === "working" || t.state === "compacting");
  if (working)
    return {
      preview: `Working in ${working.title}…`,
      tone: "accent",
      typing: true,
      spoken: `working in ${working.title}`,
    };
  return own;
}

function ThreadRow({
  thread,
  agent,
  selected,
  paused = false,
  others = [],
  chats = 0,
}: {
  thread: Thread;
  agent: Agent | undefined;
  selected: boolean;
  /** The owner paused this agent. */
  paused?: boolean;
  /** The agent's other chats in the list: their state shows on its row. */
  others?: readonly Thread[];
  /** How many other chats the agent has: a quiet word in the row's meta line, by the time. */
  chats?: number;
}) {
  const to = `/chat/${thread.id}`;
  const href = useHref(to);
  const onClick = useLinkClickHandler<HTMLElement>(to);
  const { spoken, ...status } = agentRowStatus(thread, others, agent, paused);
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
      meta={
        chats > 0 ? (
          <span data-testid="agent-chat-count">{chats === 1 ? "1 chat" : `${chats} chats`}</span>
        ) : undefined
      }
      unread={unread}
      selected={selected}
      href={href}
      onClick={onClick}
      actionLabel={label}
    />
  );
}

/**
 * One agent in the list: its row opens its default chat. Its other chats open as tabs in the top
 * bar; here a small badge counts them, and the row itself says when one is busy or needs you.
 */
function AgentGroup({
  main,
  others,
  agent,
  paused,
  selectedId,
  agentSelected,
}: {
  main: Thread;
  others: Thread[];
  agent: Agent | undefined;
  paused: boolean;
  selectedId: string | undefined;
  agentSelected: boolean;
}) {
  // The list carries only the newest few other chats; the default chat's `otherChats` counts them all.
  const count = main.agentDeleted ? 0 : Math.max(main.otherChats ?? 0, others.length);
  return (
    <li className="roster-agent" data-testid="roster-agent">
      <ul className="roster-agent__rows" role="list">
        <ThreadRow
          thread={main}
          agent={agent}
          selected={main.id === selectedId || agentSelected}
          paused={paused}
          others={others}
          chats={count}
        />
      </ul>
    </li>
  );
}

/**
 * An agent you can talk to that has no main chat yet (chats are made on first use). Its row looks
 * like any other; a click makes the chat and opens it. The link is its page, for a new tab.
 */
function NewAgentRow({
  agent,
  paused,
  selected,
}: {
  agent: Agent;
  paused: boolean;
  /** Its page is open. */
  selected: boolean;
}) {
  const href = useHref(`/agents/${agent.id}`);
  const { onLinkClick } = useMessageAgent();
  return (
    <li className="roster-agent" data-testid="roster-agent">
      <ul className="roster-agent__rows" role="list">
        <ChatRow
          name={agent.name}
          avatar={
            <AgentAvatar seed={agentSeed(agent)} size={44} state={paused ? "sleeping" : "idle"} />
          }
          preview={agent.job || "Say hello"}
          {...(paused ? { previewPrefix: "Paused · " } : {})}
          href={href}
          onClick={onLinkClick(agent.id)}
          selected={selected}
          actionLabel={paused ? `${agent.name}, paused` : agent.name}
        />
      </ul>
    </li>
  );
}

/**
 * Who needs me: one lime line at the top of the list while anything waits on the owner. It reads
 * the review queue's `count`, the same number as the strip's Review badge. One entry: it names
 * where it comes from and goes there; more: it counts them and goes to Review. It steps aside on
 * the page it would open. No lime on screen means nothing waits on the owner.
 */
function NeedsYou() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const queue = useReview().data;
  const count = queue?.count ?? 0;
  if (!queue || count === 0) return null;
  // The one entry the count is about: it waits on the owner. One settled on GitHub is read on
  // the Review page, where its link out is.
  const only = count === 1 ? queue.entries.find(waitsOnOwner) : undefined;
  const to = only && only.kind !== "github" ? only.link : "/review";
  if (to === pathname) return null;
  return (
    <div className="roster__needs">
      <Button
        className="needs-you"
        size="sm"
        leadingIcon={<Icon icon={HandPalmIcon} size={16} />}
        onClick={() => void navigate(to)}
        data-testid="needs-you"
      >
        {only ? `${only.from.label} needs you` : `${count} things need you`}
      </Button>
    </div>
  );
}

/**
 * The routines the list shows: those switched on. One that is switched off does not run, so it
 * has nothing to report; it stays on the Automations page. Until the automations are known,
 * every routine shows, so the list does not empty and fill again while it loads.
 */
export function routinesOn(
  threads: readonly Thread[],
  automations: readonly { id: string; enabled: boolean }[] | undefined,
): Thread[] {
  const off = new Set((automations ?? []).filter((a) => !a.enabled).map((a) => a.id));
  return threads.filter(
    (t) => t.kind === "routine" && !(t.automationId !== null && off.has(t.automationId)),
  );
}

/**
 * The agent whose chat is open, so its row stays lit on any of its chats. The list carries only
 * the newest few per agent; an older one is read on its own.
 */
function useOpenAgentId(threads: readonly Thread[] | undefined, threadId: string | undefined) {
  const listed = threads?.find((t) => t.id === threadId);
  const read = useThread(listed ? "" : (threadId ?? "")).data;
  const open = listed ?? read;
  return open?.kind === "agent" ? open.agentId : null;
}

/**
 * The chat list: one row per agent you can talk to, then the routines that report back. It is the
 * app's home and, on wide screens, always in view, so you see who is working while you do
 * something else. An agent's row opens its default chat; its other chats open as tabs in the top bar.
 */
export function Roster() {
  const threads = useThreads();
  const agents = useAgents();
  const statuses = useAgentStatus();
  const automations = useAutomations();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const subject = subjectOf(pathname);
  const openAgentId = useOpenAgentId(threads.data, subject.threadId);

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
  const visible = (t: Thread) =>
    t.kind === "agent" && (t.agentId ? byId.get(t.agentId)?.directChat !== false : true);
  const people = threads.data.filter((t) => visible(t) && t.isDefault !== false);
  const othersOf = new Map<string, Thread[]>();
  for (const t of threads.data) {
    if (!visible(t) || t.isDefault !== false || t.archived || t.parentThreadId) continue;
    othersOf.set(t.agentId ?? "", [...(othersOf.get(t.agentId ?? "") ?? []), t]);
  }
  // Agents with no main chat yet: listed after the others, in the agents' order.
  const withChat = new Set(people.map((t) => t.agentId));
  const newcomers = (agents.data ?? []).filter((a) => a.directChat !== false && !withChat.has(a.id));
  const routines = routinesOn(threads.data, automations.data);
  const isSelected = (t: Thread) =>
    t.id === subject.threadId ||
    (t.automationId !== null && t.automationId === subject.automationId);

  if (people.length === 0 && newcomers.length === 0 && routines.length === 0) {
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
      <SlotMeter />
      <NeedsYou />
      {people.length > 0 || newcomers.length > 0 ? (
        <ChatList aria-label="Agents">
          {people.map((t) => {
            const agentId = t.agentId ?? "";
            return (
              <AgentGroup
                key={t.id}
                main={t}
                others={othersOf.get(agentId) ?? []}
                agent={byId.get(agentId)}
                paused={agentId !== "" && paused.has(agentId)}
                selectedId={subject.threadId}
                agentSelected={
                  agentId !== "" && (agentId === subject.agentId || agentId === openAgentId)
                }
              />
            );
          })}
          {newcomers.map((a) => (
            <NewAgentRow
              key={a.id}
              agent={a}
              paused={paused.has(a.id)}
              selected={a.id === subject.agentId}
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
