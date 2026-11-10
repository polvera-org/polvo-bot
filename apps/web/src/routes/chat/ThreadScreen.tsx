import {
  AgentAvatar,
  Banner,
  Button,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  SkeletonList,
  SuggestionChip,
  useToast,
  type AgentAvatarMood,
  type AgentAvatarState,
} from "@polvo/ui";
import {
  ArrowDown,
  Brain,
  Ellipsis,
  Eraser,
  Folder,
  Pencil,
  Play,
  SquarePen,
  UserRound,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";

import {
  cancelRun,
  errorMessage,
  resetThread,
  unsavedWorkOf,
  uploadAttachment,
  useAgents,
  useCommitSession,
  useEdges,
  useHarnesses,
  useMarkThreadRead,
  useRefreshThread,
  useRemoveQueuedMessage,
  useRequestPullRequest,
  useRunAutomation,
  useSendThreadMessage,
  useSkills,
  type Agent,
  type Approval,
  type Thread,
  type UnsavedWorkDetails,
} from "../../api";
import { isPausedRefusal, useAgentStatus, usePauseAgent } from "../../api/agentProfile";
import { PageScaffold } from "../../components/PageScaffold";
import { lookOf, UNKNOWN_AGENT, useAgentLook } from "../../lib/agents";
import { skillTitle } from "../../lib/skills";
import { usePageVisible } from "../../lib/visible";
import { ApprovalCard, DiscardChanges } from "./cards";
import type { CommandContext, CommandId } from "./commands";
import { Composer } from "./Composer";
import { Conversation } from "./Conversation";
import { ChatEnvContext, type ChatEnv } from "./env";
import { buildTimeline, type Row } from "./history";
import { activityOf, isRunning, pendingApproval, type RunView } from "./run";
import {
  ApprovalSheet,
  ChangesSheet,
  KEEP_MESSAGE,
  ModelSheet,
  ResetDialog,
  WorkspaceSheet,
  type ResetAnswer,
  type ResetMode,
} from "./sheets";
import { startersFor } from "./starters";
import { useLiveRun } from "./useLiveRun";
import { useThreadHistory } from "./useThreadHistory";
import { useThreadScroll } from "./useThreadScroll";
import { thinksWith } from "./words";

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

const AVATAR_STATE: Record<Thread["state"], AgentAvatarState> = {
  idle: "idle",
  working: "working",
  waiting_approval: "waiting",
  error: "error",
};

/** How long the agent looks pleased after finishing something while you watched. */
const CHEER_MS = 2600;

/**
 * The face in the header. It follows the run you are watching, so it reacts the moment something
 * happens rather than when the thread is next read: it looks up when your message lands, gets
 * busy, raises an arm when it needs your OK, and looks pleased for a moment when it is done.
 * Faces are swapped, not animated, so this holds under reduced motion too.
 */
export function faceOf(a: {
  thread: Thread["state"];
  live: RunView | null;
  cheering: boolean;
  paused: boolean;
}): { state: AgentAvatarState; mood?: AgentAvatarMood } {
  if (a.live && isRunning(a.live)) {
    if (pendingApproval(a.live)) return { state: "waiting" };
    // Your message landed and it has not started yet: it noticed.
    if (a.live.status === "queued") return { state: "idle", mood: "surprised" };
    return { state: "working" };
  }
  const state = AVATAR_STATE[a.thread];
  if (state !== "idle") return { state };
  if (a.cheering) return { state, mood: "happy" };
  return a.paused ? { state, mood: "sleepy" } : { state };
}

/** Route `/chat/:threadId`. Keyed by id so all live state resets when switching threads. */
export function ThreadScreen() {
  const { threadId = "" } = useParams();
  return <ThreadFrame key={threadId} threadId={threadId} />;
}

/**
 * A thread: the header that is the agent, one scroll that never ends, and the message box. A
 * routine's thread is the same frame with run cards in the scroll and "Run now" where the box
 * would be.
 */
function ThreadFrame({ threadId }: { threadId: string }) {
  const { tail, history, hasOlder, loadingOlder, olderFailed, loadOlder } =
    useThreadHistory(threadId);
  const agents = useAgents().data ?? [];
  const harnesses = useHarnesses().data;
  const skills = useSkills().data;
  const edges = useEdges().data;
  const agentLook = useAgentLook();
  const refresh = useRefreshThread(threadId);
  const send = useSendThreadMessage(threadId);
  const removeQueued = useRemoveQueuedMessage(threadId);
  const commit = useCommitSession();
  const requestPr = useRequestPullRequest();
  const runNow = useRunAutomation();
  const { mutate: markRead, isPending: marking } = useMarkThreadRead();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { live, running, lost, reconnecting, follow } = useLiveRun(tail.data?.activeRun, refresh);

  // A run that ended well while this thread was open: the agent looks pleased for a moment.
  const [wasRunning, setWasRunning] = useState(running);
  const [cheering, setCheering] = useState(false);
  if (wasRunning !== running) {
    setWasRunning(running);
    if (!running && live?.status === "succeeded") setCheering(true);
  }
  useEffect(() => {
    if (!cheering) return;
    const timer = setTimeout(() => setCheering(false), CHEER_MS);
    return () => clearTimeout(timer);
  }, [cheering]);

  const [resetMode, setResetMode] = useState<ResetMode | null>(null);
  const [resetBusy, setResetBusy] = useState<ResetAnswer | null>(null);
  /** What the server said is unsaved when it refused `/new` or `/clear` (409). */
  const [unsaved, setUnsaved] = useState<UnsavedWorkDetails | null>(null);
  const [changesOpen, setChangesOpen] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [prApproval, setPrApproval] = useState<Approval | null>(null);
  const [seed, setSeed] = useState<{ text: string; nonce: number } | null>(null);

  const rows = useMemo(() => (history ? buildTimeline({ history, live }) : []), [history, live]);
  const ids = useMemo(() => rows.map((r) => r.id), [rows]);
  const scroll = useThreadScroll({
    ids,
    revision: rows,
    onNearTop: hasOlder && !loadingOlder && !olderFailed ? loadOlder : null,
  });

  const data = tail.data;
  const thread = data?.thread;
  const session = data?.session ?? null;
  const agent = agents.find((a) => a.id === thread?.agentId);
  const look = useMemo(
    () => (agent ? lookOf(agent) : { ...UNKNOWN_AGENT, name: thread?.title ?? "an agent" }),
    [agent, thread?.title],
  );
  const workspaceName = thread?.segment.workspaceName ?? null;
  const waitingApprovals = data?.approvals;

  // A thread is read when its end has been seen: it is open, the window is in front, and the
  // owner is at the latest message. A reply that lands while they are looking is read at once
  // (the list must not count it as new); one that lands while they are scrolled up or in another
  // window waits until they come back to the end.
  const unread = thread?.unreadCount ?? 0;
  const inFront = usePageVisible();
  const endSeen = thread !== undefined && inFront && !scroll.away;
  const lastRowId = ids.at(-1) ?? "";
  const read = useRef<{ row: string; stamp: string } | null>(null);
  useEffect(() => {
    if (!endSeen || marking) return;
    const row = `${lastRowId}:${running ? "running" : "still"}`;
    const stamp = `${row}:${unread}`;
    const before = read.current;
    if (before?.stamp === stamp) return;
    read.current = { row, stamp };
    // Something is counted as new, or the end moved while it was in view (the count the open
    // thread holds can be behind the list's).
    if (unread > 0 || (before !== null && before.row !== row)) markRead(threadId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endSeen, marking, lastRowId, running, unread, threadId]);

  const fail = useCallback(
    (err: unknown, fallback: string) =>
      toast({ title: errorMessage(err, fallback), variant: "danger" }),
    [toast],
  );

  // Paused by the owner: it takes nothing new until resumed. Known from the agent's status, or
  // learned the moment the server refuses a message for that reason.
  const statuses = useAgentStatus();
  const pause = usePauseAgent();
  const [refused, setRefused] = useState(false);
  const pausedNow =
    thread?.agentId != null
      ? (statuses.data?.find((s) => s.agentId === thread.agentId)?.paused ?? refused)
      : false;
  const refetchStatuses = statuses.refetch;

  const sendMessage = useCallback(
    async (text: string, attachmentIds: string[] = []) => {
      try {
        const res = await send.mutateAsync({ text, attachmentIds });
        scroll.stick();
        if (res.run) follow(res.run);
        void refresh().catch(() => undefined);
      } catch (err) {
        if (isPausedRefusal(err)) {
          // Not an error to apologise for: the bar above the box says why, with Resume on it.
          setRefused(true);
          void refetchStatuses();
        } else fail(err, "Couldn't send your message. Try again.");
        throw err;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [send.mutateAsync, follow, refresh, fail, scroll.stick, refetchStatuses],
  );

  const resume = () => {
    if (thread?.agentId == null) return;
    pause.mutate(
      { id: thread.agentId, paused: false },
      {
        onSuccess: () => {
          setRefused(false);
          toast({ title: `${look.name} is back at work.`, variant: "success" });
          void refresh().catch(() => undefined);
        },
        onError: () =>
          toast({ title: "Couldn't resume it. Try again in a moment.", variant: "danger" }),
      },
    );
  };

  const askPr = useCallback(() => {
    if (!session) return;
    requestPr.mutate(
      { id: session.id, title: `Changes from ${look.name}` },
      {
        onSuccess: setPrApproval,
        onError: (err) => fail(err, "Couldn't prepare that. Try again."),
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id, look.name, fail]);

  const env = useMemo<ChatEnv>(
    () => ({
      threadId,
      agent: look,
      asker: null,
      lookOf: agentLook,
      session,
      workspaceName,
      readOnly: thread?.agentDeleted === true,
      paused: pausedNow,
      thinksWith: (h, m) => thinksWith(harnesses, h, m),
      openModel: () => setModelOpen(true),
      openChanges: () => setChangesOpen(true),
      say: (text) => void sendMessage(text).catch(() => undefined),
      requestPr: askPr,
      approvalKind: (id) => waitingApprovals?.find((a) => a.id === id)?.kind,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      threadId,
      look,
      session,
      workspaceName,
      harnesses,
      sendMessage,
      askPr,
      agents,
      thread?.agentDeleted,
      waitingApprovals,
      pausedNow,
    ],
  );

  if (tail.isPending) {
    return (
      <PageScaffold title="Chat" back="/" backOn="phone">
        <SkeletonList label="Loading chat" />
      </PageScaffold>
    );
  }
  if (tail.isError || !thread || !data || !history) {
    return (
      <PageScaffold title="Chat" back="/" backOn="phone">
        <Banner
          tone="danger"
          title="Couldn't open this chat."
          action={
            <Button size="sm" onClick={() => void tail.refetch()}>
              Try again
            </Button>
          }
        >
          It may belong to another space, or its agent was removed.
        </Banner>
      </PageScaffold>
    );
  }

  const routine = thread.kind === "routine";
  /** The agent was deleted: its thread stays to read, and takes nothing new. */
  const gone = thread.agentDeleted === true;
  const empty = !rows.some(
    (r) => r.kind === "message" || r.kind === "turn" || r.kind === "routine",
  );
  const hasChanges = session?.changes === "uncommitted";
  const commands: CommandContext = {
    running,
    hasChanges,
    hasKept: session?.changes === "committed",
    canOpenPr: session?.canOpenPr ?? false,
    // The server opens a session as soon as the agent exists, so "already new" means nothing
    // has been said since the last fresh start (a compacted conversation still counts).
    hasConversation: running || saidSinceFreshStart(rows),
    hasHistory: !empty,
  };

  const stop = () => {
    if (!live) return;
    cancelRun(live.runId).catch(() =>
      toast({ title: "Couldn't stop it. Try again.", variant: "danger" }),
    );
  };

  const keep = (note = "") => {
    if (!session) return;
    commit.mutate(
      { id: session.id, message: note || KEEP_MESSAGE },
      {
        onSuccess: (res) => {
          setChangesOpen(false);
          toast({
            title: "Changes kept",
            description:
              res.skipped.length > 0
                ? `${res.skipped.length} private ${res.skipped.length === 1 ? "file" : "files"} left out.`
                : undefined,
            variant: "success",
          });
        },
        onError: (err) => fail(err, "Couldn't keep the changes. Try again."),
      },
    );
  };

  /**
   * `/new` and `/clear`. The server settles waiting changes itself: without an answer it refuses
   * with 409 `unsaved_work`, the dialog asks, and the same call goes again with the decision.
   */
  const reset = async (mode: ResetMode, answer: ResetAnswer) => {
    setResetBusy(answer);
    try {
      await resetThread(
        threadId,
        mode,
        answer === "plain"
          ? undefined
          : { decision: answer, ...(answer === "commit" ? { commitMessage: KEEP_MESSAGE } : {}) },
      );
      await refresh().catch(() => undefined);
      scroll.stick();
      setResetMode(null);
      setUnsaved(null);
      if (mode === "clear") toast({ title: "Chat cleared", variant: "success" });
      else if (answer === "commit")
        toast({ title: "Changes kept. New conversation.", variant: "success" });
    } catch (err) {
      const question = unsavedWorkOf(err);
      if (question && answer === "plain") {
        // Ask, then repeat with the answer (the dialog's buttons call `reset` again).
        setUnsaved(question);
        setResetMode(mode);
      } else fail(err, "Couldn't do that. Try again.");
    } finally {
      setResetBusy(null);
    }
  };

  const command = (id: CommandId, note: string) => {
    switch (id) {
      case "new":
        // Nothing is lost by a new conversation, so it only asks when the server says changes
        // are waiting (and then the dialog opens with the question).
        void reset("new", "plain");
        return;
      case "clear":
        setUnsaved(null);
        setResetMode("clear");
        return;
      case "diff":
        setChangesOpen(true);
        return;
      case "commit":
        keep(note);
        return;
      case "discard":
        setDiscarding(true);
        return;
      case "pr":
        askPr();
        return;
      case "stop":
        stop();
        return;
      case "model":
        setModelOpen(true);
        return;
    }
  };

  /** The same commands from the "…" menu; one that can't run now says why instead of failing. */
  const fromMenu = (id: CommandId, why: string | undefined) => {
    if (why) toast({ title: why, variant: "info" });
    else command(id, "");
  };
  const blocked = running ? "Wait until the agent is done, or stop it first." : undefined;

  const profile = routine
    ? `/automations/${thread.automationId ?? ""}`
    : `/agents/${thread.agentId ?? ""}`;
  const doing = live ? activityOf(live, (id) => agentLook(id).name) : null;
  const face = faceOf({
    thread: thread.state,
    live,
    cheering,
    paused: pausedNow,
  });
  const starters =
    !routine && !gone && agent
      ? startersFor({
          name: agent.name,
          job: agent.job,
          skills: (skills ?? [])
            .filter((s) => agent.skills.includes(s.id))
            .map((s) => skillTitle(s.name)),
          workspace: workspaceName,
          canAsk: (edges ?? []).some((e) => e.fromAgentId === agent.id),
        })
      : [];
  const waiting = data.approvals.filter((a) => a.runId === null);

  return (
    <PageScaffold
      className="thread-screen"
      title={thread.title}
      subtitle={
        <span className="thread-sub">
          <span className="thread-sub__status">
            {gone
              ? "Deleted"
              : reconnecting
                ? "Reconnecting…"
                : (doing?.label ??
                  (pausedNow && thread.state === "idle" ? "Paused" : statusLine(thread, agent)))}
          </span>
          {!routine && workspaceName ? (
            <span className="thread-sub__where"> · in {workspaceName}</span>
          ) : null}
        </span>
      }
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
            state={face.state}
            animated={face.state === "working"}
            {...(face.mood ? { mood: face.mood } : {})}
            data-testid="thread-face"
          />
        )
      }
      titleAction={{
        label: routine ? `${thread.title}: open the automation` : `${thread.title}: open profile`,
        onClick: () => void navigate(profile),
      }}
      actions={
        routine || gone ? null : (
          <Menu
            aria-label="Chat options"
            placement="bottom-end"
            trigger={(p) => <IconButton {...p} icon={<Ellipsis />} aria-label="Chat options" />}
          >
            <MenuItem
              icon={<SquarePen />}
              onSelect={() =>
                fromMenu(
                  "new",
                  blocked ??
                    (commands.hasConversation ? undefined : "This conversation is already new."),
                )
              }
            >
              New conversation
            </MenuItem>
            <MenuItem
              icon={<Eraser />}
              onSelect={() =>
                fromMenu("clear", blocked ?? (empty ? "Nothing to clear yet." : undefined))
              }
            >
              Clear this chat…
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon={<Brain />} onSelect={() => setModelOpen(true)}>
              Thinks with…
            </MenuItem>
            <MenuItem icon={<Folder />} onSelect={() => setWorkspaceOpen(true)}>
              Works in…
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
      bodyRef={scroll.ref}
      onBodyScroll={scroll.onScroll}
      footer={
        <div className="thread-foot">
          {scroll.away ? (
            <Button
              className="thread-jump"
              size="sm"
              leadingIcon={<ArrowDown />}
              onClick={scroll.jumpToLatest}
            >
              {scroll.unseen ? "New messages" : "Jump to latest"}
            </Button>
          ) : null}
          {gone ? (
            <div className="thread-actions">
              <p className="thread-actions__note">
                {thread.title} was deleted. This chat stays here to read, but takes no new messages.
              </p>
            </div>
          ) : routine ? (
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
                    onSuccess: () => {
                      scroll.stick();
                      void refresh().catch(() => undefined);
                    },
                    onError: () =>
                      toast({ title: "Couldn't start it. Try again.", variant: "danger" }),
                  })
                }
              >
                Run now
              </Button>
              <Button variant="ghost" onClick={() => void navigate(profile)}>
                Open the automation
              </Button>
            </div>
          ) : (
            <>
              {pausedNow ? (
                <div className="thread-paused" data-testid="thread-paused">
                  <Banner
                    tone="info"
                    title={`${look.name} is paused`}
                    action={
                      <Button
                        size="sm"
                        variant="primary"
                        loading={pause.isPending}
                        onClick={resume}
                      >
                        Resume
                      </Button>
                    }
                  >
                    It takes no new work until you resume it. What you wrote is still in the box.
                  </Banner>
                </div>
              ) : null}
              <Composer
                autoFocus
                threadId={threadId}
                agentName={look.name}
                running={running}
                commands={commands}
                seed={seed}
                onSend={sendMessage}
                onCommand={command}
                onStop={stop}
                upload={(file) => uploadAttachment(threadId, file)}
                onUploadError={(message) => toast({ title: message, variant: "danger" })}
              />
            </>
          )}
        </div>
      }
    >
      <ChatEnvContext.Provider value={env}>
        <div className="thread-body">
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
              {starters.length > 0 ? (
                <ul className="thread-hello__starters" role="list" aria-label="Ways to start">
                  {starters.map((text) => (
                    <li key={text}>
                      <SuggestionChip onClick={() => setSeed({ text, nonce: Date.now() })}>
                        {text}
                      </SuggestionChip>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {rows.length > 0 ? (
            <Conversation
              rows={rows}
              hasOlder={hasOlder}
              loadingOlder={loadingOlder}
              olderFailed={olderFailed}
              onLoadOlder={loadOlder}
              onRemoveQueued={(id) =>
                removeQueued.mutate(id, {
                  onError: (err) => fail(err, "Couldn't remove it. Try again."),
                  onSettled: () => void refresh().catch(() => undefined),
                })
              }
            />
          ) : null}
          {waiting.length > 0 ? (
            <div className="chat chat--waiting" aria-label="Waiting for you">
              {waiting.map((a) => (
                <ApprovalCard key={a.id} approval={a} />
              ))}
            </div>
          ) : null}
          {lost ? (
            <div className="chat">
              <Banner
                tone="warning"
                title="Lost the connection."
                action={
                  <Button size="sm" onClick={() => void refresh().catch(() => undefined)}>
                    Reload
                  </Button>
                }
              >
                What you see may be behind. The agent keeps working either way.
              </Banner>
            </div>
          ) : null}
        </div>
      </ChatEnvContext.Provider>

      <ResetDialog
        mode={resetMode}
        agentName={look.name}
        unsaved={unsaved}
        busy={resetBusy}
        onClose={() => {
          setResetMode(null);
          setUnsaved(null);
        }}
        onReset={(answer) => resetMode && void reset(resetMode, answer)}
      />
      <ChangesSheet
        open={changesOpen}
        onClose={() => setChangesOpen(false)}
        session={session}
        workspaceName={workspaceName}
        keeping={commit.isPending}
        onKeep={() => keep()}
        onDiscard={() => setDiscarding(true)}
      />
      <DiscardChanges
        open={discarding}
        sessionId={session?.id ?? null}
        onClose={() => setDiscarding(false)}
        onDiscarded={() => setChangesOpen(false)}
      />
      <ApprovalSheet approval={prApproval} onClose={() => setPrApproval(null)} />
      <ModelSheet open={modelOpen} onClose={() => setModelOpen(false)} thread={thread} />
      <WorkspaceSheet
        open={workspaceOpen}
        onClose={() => setWorkspaceOpen(false)}
        thread={thread}
      />
    </PageScaffold>
  );
}

function saidSinceFreshStart(rows: readonly Row[]): boolean {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.kind === "divider" && (r.reason === "new" || r.reason === "workspace-changed"))
      return false;
    if (r.kind === "message" || r.kind === "turn" || r.kind === "routine") return true;
  }
  return false;
}
