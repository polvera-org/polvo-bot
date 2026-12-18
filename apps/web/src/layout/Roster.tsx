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
  Reorderable,
  SkeletonList,
  useToast,
  type ChatRowProps,
} from "@polvo/ui";
import { useHref, useLinkClickHandler, useLocation, useNavigate } from "react-router";

import {
  errorMessage,
  holdThreadsPoll,
  lastChatOf,
  useOpenAgentChat,
  useAgents,
  useReview,
  useThread,
  useThreads,
  type Agent,
  type Thread,
} from "../api";
import { useAgentStatus } from "../api/agentProfile";
import { useNavPrefs } from "../api/navPrefs";
import { RoutineMark } from "../components/RoutineMark";
import { agentSeed } from "../lib/agents";
import { chatTime } from "../lib/dates";
import { useMessageAgent } from "../lib/messageAgent";
import { markdownToPlain } from "../lib/plainText";
import { AgentChatsFold, FoldCaret } from "./AgentChatsFold";
import { dragEnd } from "./panes/dragState";
import {
  useOpenChoices,
  useOpenOnRightClick,
  type OpenChoice,
  type OpenChoices,
} from "./panes/OpenItems";
import { useRosterDrag, type RosterRow } from "./rosterDrag";
import { subjectOf } from "./places";
import { orderRows } from "./roster-order";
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
  chats,
  last,
}: {
  thread: Thread;
  agent: Agent | undefined;
  selected: boolean;
  /** The owner paused this agent. */
  paused?: boolean;
  /** The agent's other chats in the list: their state shows on its row. */
  others?: readonly Thread[];
  /** All the agent's chats, the main one included. When given, the row's second line is this
   *  count and nothing else (no last message, no time); its busy and unread marks stay. */
  chats?: number;
  /** The agent's last chat: a plain click opens it, not the main one. */
  last?: Thread;
}) {
  // A deleted agent's row is the chat it shows, still readable: its agent has no page any more
  // and no chat can be made for it (the route answers 404), so it keeps the plain chat link.
  const agentId = thread.kind === "agent" && !thread.agentDeleted ? thread.agentId : null;
  const to = `/chat/${(agentId ? last : undefined)?.id ?? thread.id}`;
  const onLink = useLinkClickHandler<HTMLElement>(to);
  const { onLinkClick } = useMessageAgent();
  // A live agent's row is a link to its page (for a new tab, or a click with a modifier); a plain
  // click opens its chat instead. A routine's or a deleted agent's row just goes to its thread.
  const href = useHref(agentId ? `/agents/${agentId}` : to);
  const onClick = agentId ? onLinkClick(agentId) : onLink;
  const { spoken, ...full } = agentRowStatus(thread, others, agent, paused);
  const status =
    chats === undefined
      ? full
      : {
          preview: chats === 1 ? "1 chat" : `${chats} chats`,
          ...(full.typing ? { typing: true } : {}),
          ...(full.attention ? { attention: true } : {}),
        };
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
      time={chats === undefined && thread.lastMessage ? chatTime(thread.lastMessage.at) : undefined}
      unread={unread}
      selected={selected}
      href={href}
      onClick={onClick}
      actionLabel={label}
    />
  );
}

/**
 * Opens an agent into a new tab or a split (#631): its main chat, as the empty pane's picker lists
 * it first (#799), kept where else it is open. An agent with no main chat yet gets one, as a click
 * on its row would; a refusal is said in a toast.
 */
function useOpenAgent(choices: OpenChoices | null) {
  const { mutateAsync } = useOpenAgentChat();
  const { toast } = useToast();
  return (agentId: string, mainId: string | null, mode: OpenChoice) => {
    if (!choices) return;
    const go = (id: string) => choices.open(id, mode, undefined, { keep: true });
    if (mainId !== null) {
      go(mainId);
      return;
    }
    void mutateAsync(agentId).then(
      (t) => go(t.id),
      (err: unknown) =>
        toast({
          title: errorMessage(err, "Couldn't open the chat. Try again."),
          variant: "danger",
        }),
    );
  };
}

/**
 * One agent in the list: its row opens the chat the owner was last active in (its main chat when
 * it has no other); the caret beside it opens its chats (main chat first, the latest other ones,
 * "See all chats"). Closed, the row still says when one of them is busy or needs you.
 */
function AgentGroup({
  main,
  others,
  agent,
  paused,
  selectedId,
  agentSelected,
  open,
  onToggle,
  choices,
}: {
  main: Thread;
  others: Thread[];
  agent: Agent | undefined;
  paused: boolean;
  selectedId: string | undefined;
  agentSelected: boolean;
  /** The agent's chats are showing. */
  open: boolean;
  onToggle: (open: boolean) => void;
  /** Its right-click menu's open choices (#631), or null for none. */
  choices: OpenChoices | null;
}) {
  const openAgent = useOpenAgent(choices);
  const { onContextMenu, menu } = useOpenOnRightClick(choices, `Open ${main.title}`, (mode) =>
    openAgent(main.agentId ?? "", main.id, mode),
  );
  const foldable = !main.agentDeleted && main.agentId != null;
  // The list carries the five other chats the owner last wrote in plus any busy one; the default
  // chat's `otherChats` counts them all.
  const chats = foldable ? Math.max(main.otherChats ?? 0, others.length) + 1 : undefined;
  // The chat a plain click opens: the owner's last one, from the chats the list already has.
  const last = lastChatOf([main, ...others], main.agentId ?? "");
  const foldId = `roster-chats-${main.id}`;
  return (
    <div
      className={`roster-agent__body${foldable ? " roster-agent__body--foldable" : ""}`}
      data-testid="roster-agent"
    >
      <ul className="roster-agent__rows" role="list" onContextMenu={onContextMenu}>
        <ThreadRow
          thread={main}
          agent={agent}
          selected={main.id === selectedId || agentSelected}
          paused={paused}
          others={others}
          {...(chats !== undefined ? { chats } : {})}
          {...(last ? { last } : {})}
        />
      </ul>
      {menu}
      {foldable ? (
        <FoldCaret
          agentName={main.title}
          open={open}
          controls={foldId}
          onToggle={() => onToggle(!open)}
        />
      ) : null}
      {foldable && open ? (
        <AgentChatsFold
          id={foldId}
          agentId={main.agentId ?? ""}
          main={main}
          others={others}
          selectedId={selectedId}
        />
      ) : null}
    </div>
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
  choices,
}: {
  agent: Agent;
  paused: boolean;
  /** Its page is open. */
  selected: boolean;
  /** Its right-click menu's open choices (#631), or null for none. */
  choices: OpenChoices | null;
}) {
  const openAgent = useOpenAgent(choices);
  const { onContextMenu, menu } = useOpenOnRightClick(choices, `Open ${agent.name}`, (mode) =>
    openAgent(agent.id, null, mode),
  );
  const href = useHref(`/agents/${agent.id}`);
  const { onLinkClick } = useMessageAgent();
  return (
    <div className="roster-agent__body" data-testid="roster-agent">
      <ul className="roster-agent__rows" role="list" onContextMenu={onContextMenu}>
        <ChatRow
          name={agent.name}
          avatar={
            <AgentAvatar seed={agentSeed(agent)} size={56} state={paused ? "sleeping" : "idle"} />
          }
          preview={agent.job || "Say hello"}
          {...(paused ? { previewPrefix: "Paused · " } : {})}
          href={href}
          onClick={onLinkClick(agent.id)}
          selected={selected}
          actionLabel={paused ? `${agent.name}, paused` : agent.name}
        />
      </ul>
      {menu}
    </div>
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
 * The chat list: one row per agent you can talk to. It is the
 * app's home and, on wide screens, always in view, so you see who is working while you do
 * something else. An agent's row opens its default chat; its other chats open as tabs in the top bar.
 */
export function Roster() {
  const threads = useThreads();
  const agents = useAgents();
  const statuses = useAgentStatus();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const subject = subjectOf(pathname);
  const openAgentId = useOpenAgentId(threads.data, subject.threadId);
  const { agentOrder, agentOpen, save } = useNavPrefs();
  const choices = useOpenChoices();
  const dragOf = useRosterDrag();
  // Open by default for the agent whose chat is on show; a saved choice wins, on any device.
  const isOpen = (agentId: string, active: boolean) =>
    agentOpen.find((o) => o.agentId === agentId)?.open ?? active;
  const toggle = (agentId: string, open: boolean) =>
    save(
      { agentOpen: [...agentOpen.filter((o) => o.agentId !== agentId), { agentId, open }] },
      { toggle: true },
    );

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

  if (people.length === 0 && newcomers.length === 0) {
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

  const rows = orderRows<RosterRow>(
    [
      ...people.map((t) => ({ id: t.agentId ?? t.id, label: t.title, main: t })),
      ...newcomers.map((a) => ({ id: a.id, label: a.name, agent: a })),
    ],
    (r) => r.id,
    agentOrder,
  );

  return (
    <>
      <SlotMeter />
      <NeedsYou />
      <ChatList aria-label="Agents">
        {/* Drag a row, or Space then the arrows on its link. The poll waits while one is held. A row
            let go over the stage (desktop) opens its chat there instead (#824). */}
        <Reorderable
          axis="vertical"
          itemAs="li"
          itemClassName="roster-agent"
          items={rows.map((r) => ({ id: r.id, label: r.label }))}
          onReorder={(ids) => save({ agentOrder: ids })}
          onLiftChange={(on) => {
            holdThreadsPoll(on);
            if (!on) dragEnd();
          }}
          {...dragOf(rows, othersOf)}
          renderItem={({ id }) => {
            const row = rows.find((r) => r.id === id)!;
            if (!row.main) {
              const a = row.agent!;
              return (
                <NewAgentRow
                  agent={a}
                  paused={paused.has(a.id)}
                  selected={a.id === subject.agentId}
                  choices={choices}
                />
              );
            }
            const agentId = row.main.agentId ?? "";
            const active = agentId !== "" && (agentId === subject.agentId || agentId === openAgentId);
            return (
              <AgentGroup
                main={row.main}
                others={othersOf.get(agentId) ?? []}
                agent={byId.get(agentId)}
                paused={agentId !== "" && paused.has(agentId)}
                selectedId={subject.threadId}
                agentSelected={active}
                open={isOpen(agentId, active)}
                onToggle={(open) => toggle(agentId, open)}
                choices={choices}
              />
            );
          }}
        />
      </ChatList>
    </>
  );
}
