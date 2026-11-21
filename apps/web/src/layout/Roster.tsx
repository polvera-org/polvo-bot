import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { ListBulletsIcon } from "@phosphor-icons/react/dist/csr/ListBullets";
import { NotePencilIcon } from "@phosphor-icons/react/dist/csr/NotePencil";
import { waitsOnOwner } from "@polvo/shared";
import {
  AgentAvatar,
  Banner,
  Button,
  ChatList,
  ChatRow,
  EmptyState,
  Icon,
  IconButton,
  SkeletonList,
  useToast,
  type ChatRowProps,
} from "@polvo/ui";
import { useState } from "react";
import { useHref, useLinkClickHandler, useLocation, useNavigate } from "react-router";

import {
  errorMessage,
  useAgents,
  useCreateThread,
  useReview,
  useAutomations,
  useThreads,
  type Agent,
  type Thread,
} from "../api";
import { useAgentStatus } from "../api/agentProfile";
import { RoutineMark } from "../components/RoutineMark";
import { agentSeed } from "../lib/agents";
import { chatTime } from "../lib/dates";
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
  className,
}: {
  thread: Thread;
  agent: Agent | undefined;
  selected: boolean;
  /** The owner paused this agent. */
  paused?: boolean;
  /** The agent's other chats in the list: their state shows on its row. */
  others?: readonly Thread[];
  className?: string;
}) {
  const to = `/chat/${thread.id}`;
  const href = useHref(to);
  const onClick = useLinkClickHandler<HTMLElement>(to);
  const sub = thread.isDefault === false;
  const { spoken, ...status } = sub
    ? rowStatus(thread, agent, paused)
    : agentRowStatus(thread, others, agent, paused);
  const unread = thread.unreadCount;
  const label = [thread.title, spoken, unread > 0 ? `${unread} new` : null]
    .filter(Boolean)
    .join(", ");
  return (
    <ChatRow
      {...status}
      className={className}
      name={thread.title}
      avatar={
        sub ? (
          <Icon icon={ChatCircleIcon} size={18} className="roster-chat__mark" />
        ) : thread.kind === "agent" ? (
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
      data-testid={sub ? "chat-row" : undefined}
    />
  );
}

/** Which agents are open in the list, kept per agent in this browser. */
const OPEN_KEY = "polvo.roster.open";

function readOpen(): Set<string> {
  try {
    const raw = localStorage.getItem(OPEN_KEY);
    const ids: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function useOpenAgents(): [Set<string>, (agentId: string, open: boolean) => void] {
  const [open, setOpen] = useState(readOpen);
  const toggle = (agentId: string, on: boolean) =>
    setOpen((now) => {
      const next = new Set(now);
      if (on) next.add(agentId);
      else next.delete(agentId);
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
      } catch {
        // Private window or storage off: it stays open for this visit only.
      }
      return next;
    });
  return [open, toggle];
}

/**
 * One agent in the list: its row opens its default chat. The caret beside it opens the latest
 * five other chats, "New chat" and, when there are more, "All chats". Closed by default.
 */
function AgentGroup({
  main,
  others,
  agent,
  paused,
  open,
  onToggle,
  selectedId,
  agentSelected,
}: {
  main: Thread;
  others: Thread[];
  agent: Agent | undefined;
  paused: boolean;
  open: boolean;
  onToggle: (open: boolean) => void;
  selectedId: string | undefined;
  agentSelected: boolean;
}) {
  const navigate = useNavigate();
  const create = useCreateThread();
  const { toast } = useToast();
  const agentId = main.agentId ?? "";
  const more = (main.otherChats ?? others.length) > others.length;
  const listId = `roster-chats-${main.id}`;
  const newChat = () =>
    create.mutate(
      { agentId },
      {
        onSuccess: (t) => void navigate(`/chat/${t.id}`),
        onError: (err) =>
          toast({ title: errorMessage(err, "Couldn't start a chat."), variant: "danger" }),
      },
    );
  const canExpand = !main.agentDeleted && agentId !== "";
  return (
    <li
      className={`roster-agent${canExpand ? " roster-agent--expandable" : ""}`}
      data-testid="roster-agent"
    >
      <ul className="roster-agent__rows" role="list">
        <ThreadRow
          thread={main}
          agent={agent}
          selected={main.id === selectedId || agentSelected}
          paused={paused}
          others={others}
        />
        {/* Closed, the chat on screen still shows under its agent so the list says where you are. */}
        {(open ? others : others.filter((t) => t.id === selectedId)).map((t) => (
          <ThreadRow
            key={t.id}
            thread={t}
            agent={agent}
            selected={t.id === selectedId}
            paused={paused}
            className="roster-chat"
          />
        ))}
      </ul>
      {canExpand ? (
        <IconButton
          size="sm"
          className={`roster-agent__toggle${open ? " is-open" : ""}`}
          icon={<Icon icon={CaretDownIcon} size={16} />}
          aria-label={`${main.title}: ${open ? "hide" : "show"} other chats`}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => onToggle(!open)}
        />
      ) : null}
      {open && canExpand ? (
        <div className="roster-agent__more" id={listId}>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={<Icon icon={NotePencilIcon} size={16} />}
            loading={create.isPending}
            onClick={newChat}
          >
            New chat
          </Button>
          {more ? (
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={<Icon icon={ListBulletsIcon} size={16} />}
              onClick={() => void navigate(`/chats/${agentId}`)}
            >
              All chats
            </Button>
          ) : null}
        </div>
      ) : null}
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
 * The chat list: one row per agent you can talk to, then the routines that report back. It is the
 * app's home and, on wide screens, always in view, so you see who is working while you do
 * something else. An agent's row opens its default chat; its other chats fold under it.
 */
export function Roster() {
  const threads = useThreads();
  const agents = useAgents();
  const statuses = useAgentStatus();
  const automations = useAutomations();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const subject = subjectOf(pathname);
  const [open, setOpen] = useOpenAgents();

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
  const routines = routinesOn(threads.data, automations.data);
  const isSelected = (t: Thread) =>
    t.id === subject.threadId ||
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
      <SlotMeter />
      <NeedsYou />
      {people.length > 0 ? (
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
                open={open.has(agentId)}
                onToggle={(on) => setOpen(agentId, on)}
                selectedId={subject.threadId}
                agentSelected={agentId !== "" && agentId === subject.agentId}
              />
            );
          })}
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
