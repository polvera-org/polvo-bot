import {
  AgentAvatar,
  Banner,
  Button,
  ConfirmDialog,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  SkeletonList,
  useToast,
} from "@polvo/ui";
import { Eraser, Ellipsis, Pencil, Play, SquarePen, UserRound, Zap } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";

import {
  ApiError,
  cancelRun,
  useAgents,
  useMarkThreadRead,
  useRefreshThread,
  useResetThread,
  useRunAutomation,
  useSendThreadMessage,
  useThreadTranscript,
  type Agent,
  type Thread,
} from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { lookOf, UNKNOWN_AGENT } from "../../lib/agents";
import { Composer } from "./Composer";
import { Scroll } from "./Scroll";
import { buildThreadScroll } from "./transcript";
import { useLiveRun } from "./useLiveRun";

import "./chat.css";

/** The line under the name in the header: what the other side is doing, else what it is for. */
export function statusLine(thread: Thread, agent: Agent | undefined): string {
  switch (thread.state) {
    case "working":
      return "Working…";
    case "waiting_approval":
      return "Needs your OK";
    case "error":
      return "Couldn't finish the last task";
    case "idle":
      return thread.kind === "routine" ? "Routine" : agent?.job || "Ready";
  }
}

/** Route `/chat/:threadId`. Keyed by id so all live state resets when switching threads. */
export function ThreadScreen() {
  const { threadId = "" } = useParams();
  return <ThreadFrame key={threadId} threadId={threadId} />;
}

/**
 * The thread frame: a header that is the agent (tap it for the profile), one scroll that never
 * ends, and a composer slot pinned under it. A routine's thread has the same frame with run cards
 * in the scroll and "Run now" where the composer would be.
 */
function ThreadFrame({ threadId }: { threadId: string }) {
  const transcript = useThreadTranscript(threadId);
  const agents = useAgents().data ?? [];
  const send = useSendThreadMessage(threadId);
  const reset = useResetThread(threadId);
  const runNow = useRunAutomation();
  const { mutate: markRead, isPending: marking } = useMarkThreadRead();
  const refresh = useRefreshThread(threadId);
  const navigate = useNavigate();
  const toast = useToast();
  const { live, running, lost, failure, follow } = useLiveRun(transcript.data?.activeRun, refresh);
  const [confirmClear, setConfirmClear] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const thread = transcript.data?.thread;
  const itemCount = transcript.data?.items.length ?? 0;

  // Opening a thread (or watching a run end in it) reads it.
  const unread = thread?.unreadCount ?? 0;
  useEffect(() => {
    if (unread > 0 && !marking) markRead(threadId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unread, threadId]);

  const scrollToEnd = useCallback(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, []);
  useEffect(scrollToEnd, [live, itemCount, scrollToEnd]);

  if (transcript.isPending) {
    return (
      <PageScaffold title="Chat" back="/" backOn="phone">
        <SkeletonList label="Loading chat" />
      </PageScaffold>
    );
  }
  if (transcript.isError || !thread) {
    return (
      <PageScaffold title="Chat" back="/" backOn="phone">
        <Banner
          tone="danger"
          title="Couldn't open this chat."
          action={
            <Button size="sm" onClick={() => void transcript.refetch()}>
              Try again
            </Button>
          }
        >
          It may belong to another space, or its agent was removed.
        </Banner>
      </PageScaffold>
    );
  }

  const data = transcript.data;
  const routine = thread.kind === "routine";
  const agent = agents.find((a) => a.id === thread.agentId);
  const look = agent ? lookOf(agent) : { ...UNKNOWN_AGENT, name: thread.title };
  const items = buildThreadScroll(data, live?.runId ?? null);
  const empty = items.length === 0 && !live;

  async function doReset(mode: "new" | "clear") {
    try {
      await reset.mutateAsync(mode);
      stick.current = true;
      if (mode === "clear") toast.toast({ title: "History cleared", variant: "success" });
    } catch (err) {
      toast.toast({
        title: err instanceof ApiError ? err.message : "Couldn't do that. Try again.",
        variant: "danger",
      });
      throw err;
    }
  }

  async function onSend(text: string) {
    // Typed exactly, these two are commands, not messages.
    const command = text.trim().toLowerCase();
    if (command === "/new" || command === "/clear") {
      await doReset(command === "/new" ? "new" : "clear");
      return;
    }
    try {
      const res = await send.mutateAsync(text);
      stick.current = true;
      follow(res.run);
      void refresh().catch(() => undefined);
    } catch (err) {
      toast.toast({
        title:
          err instanceof ApiError && err.status === 409
            ? `${look.name} is still working on your last message.`
            : "Couldn't send your message. Try again.",
        variant: "danger",
      });
      throw err;
    }
  }

  async function onStop() {
    if (!live) return;
    try {
      await cancelRun(live.runId);
    } catch {
      toast.toast({ title: "Couldn't stop it. Try again.", variant: "danger" });
    }
  }

  const profile = routine
    ? `/automations/${thread.automationId ?? ""}`
    : `/agents/${thread.agentId ?? ""}`;

  return (
    <PageScaffold
      className="thread-screen"
      title={thread.title}
      subtitle={statusLine(thread, agent)}
      back="/"
      backOn="phone"
      media={
        routine ? (
          <span className="routine-tile routine-tile--sm" aria-hidden>
            <Zap />
          </span>
        ) : (
          <AgentAvatar
            seed={look.seed}
            size={36}
            state={thread.state === "working" ? "working" : "idle"}
          />
        )
      }
      titleAction={{
        label: routine ? `${thread.title}: open the automation` : `${thread.title}: open profile`,
        onClick: () => void navigate(profile),
      }}
      actions={
        routine ? null : (
          <Menu
            aria-label="Chat options"
            placement="bottom-end"
            trigger={(p) => <IconButton {...p} icon={<Ellipsis />} aria-label="Chat options" />}
          >
            <MenuItem
              icon={<SquarePen />}
              onSelect={() => void doReset("new").catch(() => undefined)}
            >
              New conversation
            </MenuItem>
            <MenuItem icon={<Eraser />} onSelect={() => setConfirmClear(true)}>
              Clear history
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon={<UserRound />} onSelect={() => void navigate(profile)}>
              View profile
            </MenuItem>
            <MenuItem icon={<Pencil />} onSelect={() => void navigate(`${profile}/edit`)}>
              Edit {thread.title}
            </MenuItem>
          </Menu>
        )
      }
      padded={false}
      bodyRef={scroller}
      onBodyScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      footer={
        routine ? (
          <div className="thread-actions">
            <p className="thread-actions__note">
              A routine reports here after every run. It doesn't read messages.
            </p>
            <Button
              variant="primary"
              leadingIcon={<Play />}
              loading={runNow.isPending}
              onClick={() =>
                runNow.mutate(thread.automationId ?? "", {
                  onSuccess: () => void refresh().catch(() => undefined),
                  onError: () =>
                    toast.toast({ title: "Couldn't start it. Try again.", variant: "danger" }),
                })
              }
            >
              Run now
            </Button>
            <Button variant="ghost" onClick={() => void navigate(`${profile}/edit`)}>
              Edit
            </Button>
          </div>
        ) : (
          <Composer
            autoFocus
            placeholder={`Message ${look.name}`}
            running={running}
            onStop={() => void onStop()}
            onSend={onSend}
          />
        )
      }
    >
      {empty ? (
        <div className="thread-hello">
          {routine ? (
            <span className="routine-tile routine-tile--lg" aria-hidden>
              <Zap />
            </span>
          ) : (
            <AgentAvatar seed={look.seed} size="xl" animated />
          )}
          <p className="thread-hello__title">
            {routine ? "No runs yet" : `Say hello to ${look.name}`}
          </p>
          <p className="thread-hello__text">
            {routine
              ? "When this routine runs, what it did shows up here."
              : agent?.job || "Ask for something. The conversation stays here for next time."}
          </p>
        </div>
      ) : (
        <Scroll
          items={items}
          live={live}
          running={running}
          failure={failure}
          lost={lost}
          agent={look}
          session={data.session}
        />
      )}
      <ConfirmDialog
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        onConfirm={() =>
          void doReset("clear")
            .catch(() => undefined)
            .finally(() => setConfirmClear(false))
        }
        title={`Clear your history with ${thread.title}?`}
        description="The messages disappear from this chat and the agent starts fresh. What it made (files, pages, commits) stays."
        confirmLabel="Clear history"
        tone="danger"
        loading={reset.isPending}
      />
    </PageScaffold>
  );
}
