import { ArchiveIcon } from "@phosphor-icons/react/dist/csr/Archive";
import { ArrowDownIcon } from "@phosphor-icons/react/dist/csr/ArrowDown";
import { ListBulletsIcon } from "@phosphor-icons/react/dist/csr/ListBullets";
import { CaretLeftIcon } from "@phosphor-icons/react/dist/csr/CaretLeft";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { EraserIcon } from "@phosphor-icons/react/dist/csr/Eraser";
import { ArrowsInIcon } from "@phosphor-icons/react/dist/csr/ArrowsIn";
import { NotePencilIcon } from "@phosphor-icons/react/dist/csr/NotePencil";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { PhoneIcon } from "@phosphor-icons/react/dist/csr/Phone";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { UserIcon } from "@phosphor-icons/react/dist/csr/User";
import {
  AgentAvatar,
  Banner,
  Button,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  SkeletonList,
  SuggestionChip,
  useToast,
  type AgentAvatarState,
} from "@polvo/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";

import {
  COMMIT_MUTATION_KEY,
  PR_MUTATION_KEY,
  cancelRun,
  deleteAttachment,
  dictationRefusalOf,
  errorMessage,
  resetThread,
  transcribeRecording,
  unsavedWorkOf,
  uploadAttachment,
  useAgents,
  useCommitSession,
  useDictationStatus,
  useEdges,
  useInvalidateSpace,
  useMarkThreadRead,
  useRefreshThread,
  useRemoveQueuedMessage,
  useRequestPullRequest,
  useRunAutomation,
  useSessionActionPending,
  useCreateThread,
  useEditThread,
  useSendThreadMessage,
  useSkills,
  useThread,
  type Approval,
  type Thread,
  type UnsavedWorkDetails,
} from "../../api";
import { isPausedRefusal, useAgentSkills, useAgentStatus, usePauseAgent } from "../../api/agentProfile";
import { PageScaffold } from "../../components/PageScaffold";
import { BarContext } from "../../layout/barSlot";
import { usePaneShown } from "../../layout/panes/paneContext";
import { CallButton } from "../call/CallButton";
import { useCallWriteUp, useIsOnCall } from "../../layout/LiveCall";
import { OpenChatsButton } from "../../layout/OpenChatsMenu";
import { RoutineMark } from "../../components/RoutineMark";
import { lookOf, UNKNOWN_AGENT, useAgentLook } from "../../lib/agents";
import { useGoBack } from "../../lib/back";
import { skillTitle } from "../../lib/skills";
import { useIsPhone } from "../../lib/viewport";
import { usePageVisible } from "../../lib/visible";
import { ApprovalCard, DiscardChanges } from "./cards";
import { ChildrenStrip } from "./ChildrenStrip";
import { DeleteChat } from "./DeleteChat";
import { FolderSync } from "./FolderSync";
import { BranchState, StatusLine } from "./StatusLine";
import { WorkRows } from "./WorkRows";
import { RenameChat } from "./RenameChat";
import type { CommandContext, CommandId } from "./commands";
import { Composer, type VoiceInput } from "./Composer";
import { compactingLock } from "./composerStatus";
import { MIC_ON_CALL, VOICE_PLUGIN_PATH } from "./dictation";
import { Conversation } from "./Conversation";
import { ChatEnvContext, type ChatEnv } from "./env";
import { buildTimeline, scrollIds, type Row } from "./history";
import { parentOfThread } from "./parent";
import { activityOf, isRunning, pendingApproval, type RunView } from "./run";
import {
  ApprovalSheet,
  ChangesSheet,
  ResetDialog,
  type ResetAnswer,
  type ResetMode,
} from "./sheets";
import { startersFor } from "./starters";
import { barStatus, ParentLink, PhoneSubLine, ThreadStatus, useIsNarrowPhone } from "./ThreadBar";
import { useLiveRun } from "./useLiveRun";
import { useThreadHistory } from "./useThreadHistory";
import { useThreadScroll } from "./useThreadScroll";

import "./chat.css";

/** How the status line under the name reads: sky while it works, lime when it is your turn. */
export type StatusTone = "plain" | "working" | "needs" | "failed";

/** The colour of the chat's status, from the run being watched, else the thread. */
export function statusTone(a: {
  thread: Thread["state"];
  live: RunView | null;
  /** Deleted, reconnecting or paused: the line says so in plain ink. */
  quiet: boolean;
}): StatusTone {
  if (a.quiet) return "plain";
  if (a.live && isRunning(a.live)) return pendingApproval(a.live) ? "needs" : "working";
  switch (a.thread) {
    case "working":
    case "compacting":
      return "working";
    case "waiting_approval":
      return "needs";
    case "error":
      return "failed";
    case "idle":
      return "plain";
  }
}

const AVATAR_STATE: Record<Thread["state"], AgentAvatarState> = {
  idle: "idle",
  working: "working",
  compacting: "working",
  waiting_approval: "needs-you",
  error: "failed",
};

/** How long the agent looks pleased after finishing something while you watched. */
const CHEER_MS = 2600;
/** "Open a pull request" in a folder that opens them without asking: no card, it goes out now. */
export const PR_UNASKED_TOAST =
  "Sending it now, without asking, as this folder's settings allow. The pull request shows in this chat when it is open.";
/** The server answered "Open a pull request" with a card that is neither waiting nor approved. */
export const PR_NOT_SENT = "The pull request did not go out. Try again.";

/**
 * The face in the header: the agent's expression right now. It follows the run you are watching,
 * so it reacts the moment something happens rather than when the thread is next read: it thinks
 * when your message lands, gets busy, talks while it writes to you, raises an arm when it needs
 * your OK, and wears "done" for a moment when it finishes. Paused, it sleeps. Faces are swapped,
 * not animated, so this holds under reduced motion too.
 */
export function faceOf(a: {
  thread: Thread["state"];
  live: RunView | null;
  cheering: boolean;
  paused: boolean;
}): AgentAvatarState {
  const doing = a.live ? activityOf(a.live) : null;
  if (a.live && doing) {
    if (pendingApproval(a.live)) return "needs-you";
    // Your message landed and it has not started yet: it is reading it.
    if (doing.tone === "starting") return "thinking";
    return doing.tone === "writing" ? "talking" : "working";
  }
  const state = AVATAR_STATE[a.thread];
  if (state !== "idle") return state;
  if (a.cheering) return "done";
  return a.paused ? "sleeping" : "idle";
}

/**
 * What a child's chat calls the chat that started it: a lead's own named chat by its title, the
 * lead's main chat by the lead's name, and before either has loaded just "the lead's chat".
 */
export function parentName(
  parent: Pick<Thread, "title" | "isDefault"> | undefined,
  leadName: string | undefined,
): string {
  if (!parent) return "the lead's chat";
  return parent.isDefault === false ? parent.title : (leadName ?? parent.title);
}

/** The chevron left of the avatar in a child's chat: straight back to the lead's chat. */
function ParentBack({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <IconButton
      icon={<Icon icon={CaretLeftIcon} />}
      aria-label={`Back to ${name}`}
      data-testid="parent-back"
      onClick={onClick}
    />
  );
}

/**
 * Route `/chat/:threadId`: the chat the address names. A child's chat links to its lead's with
 * `?prs=open`: the pull requests are in the Changes sheet, so it opens where it was pointed to.
 * The address is read once and then dropped, so a `/clear` (which mounts the frame afresh), a
 * reload or a way back does not open it again.
 */
export function ThreadScreen() {
  const { threadId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const openChanges = params.get("prs") === "open";
  useEffect(() => {
    if (!openChanges) return;
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        next.delete("prs");
        return next;
      },
      { replace: true },
    );
  }, [openChanges, setParams]);
  return <ChatPane threadId={threadId} openChanges={openChanges} />;
}

/**
 * One chat, by id: what the route renders, and what a pane host renders for a chat pane. Keyed by
 * id so all live state resets when switching threads, and by each `/clear` sent from here, so the
 * cleared chat gets a new scroll: a phone's browser can keep the size of the old, tall one on the
 * same element. `openChanges`: open the Changes sheet when the chat first shows.
 */
export function ChatPane({
  threadId,
  openChanges = false,
}: {
  threadId: string;
  openChanges?: boolean;
}) {
  const [cleared, setCleared] = useState({ threadId, count: 0 });
  const count = cleared.threadId === threadId ? cleared.count : 0;
  const onCleared = useCallback(
    () => setCleared((c) => ({ threadId, count: (c.threadId === threadId ? c.count : 0) + 1 })),
    [threadId],
  );
  return (
    <ThreadFrame
      key={`${threadId}:${count}`}
      threadId={threadId}
      pointedToChanges={openChanges}
      onCleared={onCleared}
    />
  );
}

/**
 * A thread: the header that is the agent, one scroll that never ends, and the message box. A
 * routine's thread is the same frame with run cards in the scroll and "Run now" where the box
 * would be.
 */
function ThreadFrame({
  threadId,
  pointedToChanges,
  onCleared,
}: {
  threadId: string;
  pointedToChanges: boolean;
  onCleared: () => void;
}) {
  const { tail, history, behind, hasOlder, loadingOlder, olderFailed, loadOlder } =
    useThreadHistory(threadId);
  const agents = useAgents().data ?? [];
  const skills = useSkills().data;
  const edges = useEdges().data;
  const agentLook = useAgentLook();
  const refresh = useRefreshThread(threadId);
  const send = useSendThreadMessage(threadId);
  const removeQueued = useRemoveQueuedMessage(threadId);
  const commit = useCommitSession();
  const requestPr = useRequestPullRequest();
  const queryClient = useQueryClient();
  // The writeup can take a while (up to 90 s): one Keep and one pull request request at a time,
  // whichever way it was sent (the changes sheet or a command).
  const keeping = useSessionActionPending("commit");
  const inFlight = (mutationKey: readonly string[]) =>
    queryClient.isMutating({ mutationKey: [...mutationKey] }) > 0;
  const runNow = useRunAutomation();
  const { mutate: markRead, isPending: marking } = useMarkThreadRead();
  const navigate = useNavigate();
  const phone = useIsPhone();
  const narrow = useIsNarrowPhone();
  const { toast } = useToast();
  const heldRuns = history?.runs;
  const { live, running, lost, reconnecting, follow } = useLiveRun(tail.data?.activeRun, refresh, {
    at: tail.dataUpdatedAt,
    statusOf: (runId) => heldRuns?.[runId]?.status,
  });

  // The microphone: whether this space writes out recordings (the Voice calls plugin), read when
  // the chat opens and again when a recording is refused.
  const dictation = useDictationStatus();
  // A voice call has the microphone: two recorders at once would hear each other.
  const onCall = useIsOnCall();
  const writingUp = useCallWriteUp(threadId, tail.data?.thread?.agentId ?? null);
  /** The agent's skills, offered after "/" in the box. */
  const agentSkills = useAgentSkills(tail.data?.thread?.agentId ?? "");
  const voice: VoiceInput = {
    busy: onCall ? MIC_ON_CALL : null,
    status: dictation.data ?? null,
    transcribe: async (audio) => {
      try {
        return await transcribeRecording(audio);
      } catch (err) {
        if (dictationRefusalOf(err)) void dictation.refetch();
        throw err;
      }
    },
    openSettings: () => void navigate(VOICE_PLUGIN_PATH),
  };

  // A run that ended well while this thread was open: the agent looks pleased for a moment.
  const [wasRunning, setWasRunning] = useState(running);
  const [cheering, setCheering] = useState(false);
  if (wasRunning !== running) {
    setWasRunning(running);
    if (!running && live?.status === "succeeded") setCheering(true);
  }
  const invalidate = useInvalidateSpace();
  const sessionId = tail.data?.session?.id ?? null;
  const ranBefore = useRef(running);
  useEffect(() => {
    if (ranBefore.current && !running) {
      // What the folder holds moved with the turn: the Changes sheet reads it again, and the
      // status line counts again how far the branch is from its base.
      if (sessionId) {
        void invalidate("sessions", sessionId, "diff");
        void invalidate("sessions", sessionId, "freshness");
      }
    }
    ranBefore.current = running;
  }, [running, invalidate, sessionId]);
  // Keeping, discarding or a pull request going out moves the branch against its base: the status
  // line counts again, rather than at its next minute.
  const changesNow = tail.data?.session?.changes;
  const changesBefore = useRef(changesNow);
  useEffect(() => {
    if (changesBefore.current !== changesNow && sessionId)
      void invalidate("sessions", sessionId, "freshness");
    changesBefore.current = changesNow;
  }, [changesNow, invalidate, sessionId]);
  useEffect(() => {
    if (!cheering) return;
    const timer = setTimeout(() => setCheering(false), CHEER_MS);
    return () => clearTimeout(timer);
  }, [cheering]);

  const [resetMode, setResetMode] = useState<ResetMode | null>(null);
  /** `/compact` sent from here and not answered yet: the line shows before the server says so. */
  const [compactingHere, setCompactingHere] = useState(false);
  const [resetBusy, setResetBusy] = useState<ResetAnswer | null>(null);
  /** What the server said is unsaved when it refused `/new` or `/clear` (409). */
  const [unsaved, setUnsaved] = useState<UnsavedWorkDetails | null>(null);
  // Pointed to the Changes sheet (`?prs=open`, read by the route): it opens with the frame.
  const [changesOpen, setChangesOpen] = useState(pointedToChanges);
  const [discarding, setDiscarding] = useState(false);
  // The setup panel under the message box: "/model" opens it too.
  const [setupOpen, setSetupOpen] = useState(false);
  const [prApproval, setPrApproval] = useState<Approval | null>(null);
  const [seed, setSeed] = useState<{ text: string; nonce: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const createChat = useCreateThread();
  const editChat = useEditThread();

  const rows = useMemo(() => (history ? buildTimeline({ history, live }) : []), [history, live]);
  const ids = useMemo(() => rows.map((r) => r.id), [rows]);
  const anchors = useMemo(() => scrollIds(rows), [rows]);
  const scroll = useThreadScroll({
    ids: anchors,
    revision: rows,
    memoryKey: threadId,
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
  // A child chat: the lead's chat it belongs to, whose agent asked for the work.
  const parentQuery = useThread(thread?.parentThreadId ?? "");
  const parent = parentQuery.data;
  const parentAgentId = parent?.agentId ?? null;
  // Up: the chat's parent screen (`parent.ts`). A pop when it is behind, else a replace; never a push.
  const parentPath = thread ? parentOfThread(thread, !parentQuery.isError) : "/";
  const goUp = useGoBack(parentPath);
  const asker = useMemo(
    () => (parentAgentId ? agentLook(parentAgentId) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [parentAgentId, agents],
  );
  const workspaceName = thread?.segment.workspaceName ?? null;
  // A child its lead merged: its work goes out with the lead's pull request.
  const leadThreadId = thread?.child?.state === "merged" ? thread.parentThreadId : null;
  const leadTitle = parentName(parent, asker?.name);
  const mergedInto = useMemo(
    () => (leadThreadId ? { threadId: leadThreadId, title: leadTitle } : null),
    [leadThreadId, leadTitle],
  );
  const waitingApprovals = data?.approvals;

  // A thread is read when its end has been seen: it is open, the window is in front, and the
  // owner is at the latest message. A reply that lands while they are looking is read at once
  // (the list must not count it as new); one that lands while they are scrolled up or in another
  // window waits until they come back to the end. A pane hidden by zoom is not looked at.
  const unread = thread?.unreadCount ?? 0;
  const shown = usePaneShown();
  const inFront = usePageVisible() && shown;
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

  const openChanges = useCallback(() => setChangesOpen(true), []);
  const askPr = useCallback(() => {
    if (!session || inFlight(PR_MUTATION_KEY)) return;
    requestPr.mutate(
      // The server has the agent write the branch, title and description for the approval card.
      { id: session.id },
      {
        // The approval card is the only thing shown: the sheet it was asked from steps aside. A
        // folder that opens pull requests without asking answers with the card already approved:
        // nothing to confirm, the pull request is on its way.
        onSuccess: (approval) => {
          setChangesOpen(false);
          if (approval.status === "pending") setPrApproval(approval);
          else if (approval.status === "approved")
            toast({ title: PR_UNASKED_TOAST, variant: "success" });
          // Denied, expired or cancelled: it is not on its way.
          else fail(null, PR_NOT_SENT);
        },
        onError: (err) => fail(err, "Couldn't prepare that. Try again."),
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id, look.name, fail]);

  const env = useMemo<ChatEnv>(
    () => ({
      threadId,
      agent: look,
      asker,
      lookOf: agentLook,
      session,
      workspaceName,
      readOnly: thread?.agentDeleted === true,
      paused: pausedNow,
      say: (text) => void sendMessage(text).catch(() => undefined),
      mergedInto,
      approvalKind: (id) => waitingApprovals?.find((a) => a.id === id)?.kind,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      threadId,
      look,
      asker,
      session,
      workspaceName,
      sendMessage,
      mergedInto,
      agents,
      thread?.agentDeleted,
      waitingApprovals,
      pausedNow,
    ],
  );

  if (tail.isPending) {
    return (
      <PageScaffold title="Chat" back="/" backOn="phone" bar={phone}>
        <SkeletonList label="Loading chat" />
      </PageScaffold>
    );
  }
  // A page that failed after one was read leaves the chat on screen, saying it may be behind.
  if (tail.isLoadingError || !thread || !data || !history) {
    return (
      <PageScaffold title="Chat" back="/" backOn="phone" bar={phone}>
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
    (r) =>
      r.kind === "message" ||
      r.kind === "turn" ||
      r.kind === "routine" ||
      r.kind === "note" ||
      r.kind === "call",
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
    if (!session || inFlight(COMMIT_MUTATION_KEY)) return;
    commit.mutate(
      // Only a note the owner typed (`/commit <note>`); otherwise the server writes the message.
      { id: session.id, ...(note.trim() ? { message: note.trim() } : {}) },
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
   * `/clear`. The server settles waiting changes itself: without an answer it refuses with 409
   * `unsaved_work`, the dialog asks, and the same call goes again with the decision. (`/new` is
   * gone: another conversation is another chat, `newChat`.)
   */
  const reset = async (mode: ResetMode, answer: ResetAnswer) => {
    if (mode !== "clear") return;
    setResetBusy(answer);
    try {
      await resetThread(threadId, mode, answer === "plain" ? undefined : { decision: answer });
      await refresh().catch(() => undefined);
      scroll.stick();
      setResetMode(null);
      setUnsaved(null);
      toast({ title: "Chat cleared", variant: "success" });
      // A new scroll for the cleared chat; the fresh page is in the cache, so no loading flash.
      onCleared();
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

  /** `/compact`: the server sums up the conversation and opens the next part from the summary. */
  const compact = async () => {
    setCompactingHere(true);
    scroll.stick();
    try {
      await resetThread(threadId, "compact");
      await refresh().catch(() => undefined);
      scroll.stick();
    } catch (err) {
      fail(err, "Couldn't compact the conversation. Try again.");
    } finally {
      setCompactingHere(false);
    }
  };

  const command = (id: CommandId, note: string) => {
    switch (id) {
      case "compact":
        void compact();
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
        setSetupOpen(true);
        return;
    }
  };

  /** The same commands from the "…" menu; one that can't run now says why instead of failing. */
  const fromMenu = (id: CommandId, why: string | undefined) => {
    if (why) toast({ title: why, variant: "info" });
    else command(id, "");
  };
  const compactingNow = compactingHere || thread.state === "compacting";
  const blocked = compactingNow
    ? "Wait until the conversation is compacted."
    : running
      ? "Wait until the agent is done, or stop it first."
      : undefined;

  // Many chats per agent: the default chat is the agent's; the others have a title of their own,
  // and a child chat belongs to the lead chat that started it.
  const isMain = thread.isDefault !== false;
  const isChild = thread.origin === "child" || thread.parentThreadId != null;
  const archived = thread.archived === true;
  const newChat = () => {
    if (!thread.agentId) return;
    createChat.mutate(
      { agentId: thread.agentId },
      {
        onSuccess: (t) => void navigate(`/chat/${t.id}`),
        onError: (err) => fail(err, "Couldn't start a chat. Try again."),
      },
    );
  };
  const setArchived = (on: boolean) =>
    editChat.mutate(
      { id: threadId, archived: on },
      {
        onSuccess: () => {
          // Its tab stays while it is on screen and closes once you leave it (layout/tabs.ts).
          toast({ title: on ? "Chat archived" : "Chat back in your list", variant: "success" });
          void refresh().catch(() => undefined);
        },
        onError: (err) => fail(err, on ? "Couldn't archive it." : "Couldn't bring it back."),
      },
    );

  const profile = routine
    ? `/automations/${thread.automationId ?? ""}`
    : `/agents/${thread.agentId ?? ""}`;
  const doing = live ? activityOf(live) : null;
  // The expression and the words beside it say the same thing, always.
  const face: AgentAvatarState = gone
    ? "idle"
    : faceOf({ thread: thread.state, live, cheering, paused: pausedNow });
  const tone = statusTone({
    thread: thread.state,
    live,
    quiet: gone || reconnecting || (doing === null && face === "sleeping"),
  });
  const status = barStatus({
    tone,
    gone,
    reconnecting,
    paused: face === "sleeping",
    compacting: compactingNow,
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
  // Who it is (the tab's label) and which of its chats (the tab's detail).
  const name = routine ? thread.title : look.name;
  const chatTitle = !isMain && !routine && !gone ? thread.title : null;
    // The Call button (`routes/call`): shown while calls are on, for an agent that takes a call.
  const callButton =
    thread.agentId && agent ? (
      <CallButton
        className="on-band"
        agentId={thread.agentId}
        agentName={look.name}
        threadId={threadId}
        callable={!routine && !gone && !archived && !pausedNow && agent.directChat}
      />
    ) : null;

  // A deleted agent's chat keeps one thing in its "…" menu: deleting it, when the server allows.
  const goneMenu =
    gone && thread.canDelete === true ? (
      <Menu
        aria-label="Chat options"
        placement="bottom-end"
        trigger={(p) => (
          <IconButton
            {...p}
            className="on-band"
            icon={<Icon icon={DotsThreeIcon} />}
            aria-label="Chat options"
          />
        )}
      >
        <MenuItem danger icon={<Icon icon={TrashIcon} />} onSelect={() => setDeleting(true)}>
          Delete chat…
        </MenuItem>
      </Menu>
    ) : null;
  // The "…" menu, built once: in the top bar on wide screens, in the header on a phone.
  const moreMenu =
    routine || gone ? goneMenu : (
      <Menu
        aria-label="Chat options"
        placement="bottom-end"
        trigger={(p) => (
          <IconButton
            {...p}
            className="on-band"
            icon={<Icon icon={DotsThreeIcon} />}
            aria-label="Chat options"
          />
        )}
      >
        <MenuItem icon={<Icon icon={NotePencilIcon} />} onSelect={newChat}>
          New chat
        </MenuItem>
        <MenuItem
          icon={<Icon icon={ListBulletsIcon} />}
          onSelect={() => void navigate(`/chats/${thread.agentId ?? ""}`)}
        >
          All chats with {look.name}
        </MenuItem>
        {/* Calls are kept while the Voice calls plugin can work here (on, with its key). */}
        {dictation.data?.available === true ? (
          <MenuItem
            icon={<Icon icon={PhoneIcon} />}
            onSelect={() => void navigate(`/chats/${thread.agentId ?? ""}/calls`)}
          >
            Calls with {look.name}
          </MenuItem>
        ) : null}
        {/* The server refuses a default chat (`default_chat`) and an archived one (`archived`). */}
        {isMain || archived ? null : (
          <MenuItem icon={<Icon icon={PencilSimpleIcon} />} onSelect={() => setRenaming(true)}>
            Rename this chat…
          </MenuItem>
        )}
        {isMain || isChild ? null : (
          <MenuItem
            icon={<Icon icon={ArchiveIcon} />}
            onSelect={() =>
              archived
                ? setArchived(false)
                : running
                  ? toast({
                      title: "Wait until the agent is done, or stop it first.",
                      variant: "info",
                    })
                  : setArchived(true)
            }
          >
            {archived ? "Bring back from the archive" : "Archive this chat"}
          </MenuItem>
        )}
        <MenuSeparator />
        {/* An archived chat is read-only on the server (409 `archived`): nothing to change. */}
        {archived ? null : (
          <MenuItem
            icon={<Icon icon={EraserIcon} />}
            onSelect={() =>
              fromMenu("clear", blocked ?? (empty ? "Nothing to clear yet." : undefined))
            }
          >
            Clear this chat…
          </MenuItem>
        )}
        {archived ? null : (
          <MenuItem
            icon={<Icon icon={ArrowsInIcon} />}
            onSelect={() =>
              fromMenu(
                "compact",
                blocked ?? (commands.hasConversation ? undefined : "Nothing to compact yet."),
              )
            }
          >
            Compact the conversation
          </MenuItem>
        )}
        {archived ? null : <MenuSeparator />}
        <MenuItem icon={<Icon icon={UserIcon} />} onSelect={() => void navigate(profile)}>
          View profile
        </MenuItem>
        <MenuItem
          icon={<Icon icon={PencilSimpleIcon} />}
          onSelect={() => void navigate(`${profile}/edit`)}
        >
          Edit {look.name}
        </MenuItem>
        {/* Hidden, not greyed: the server refuses a main chat, a plugin's and a child's. */}
        {thread.canDelete === true ? <MenuSeparator /> : null}
        {thread.canDelete === true ? (
          <MenuItem danger icon={<Icon icon={TrashIcon} />} onSelect={() => setDeleting(true)}>
            Delete chat…
          </MenuItem>
        ) : null}
      </Menu>
    );

  return (
    <PageScaffold
      className="thread-screen"
      // Wide screens: no header of its own. The tab says who it is; the h1 stays for screen
      // readers, and the controls go to the end of the top bar (`BarContext`, below).
      bar={phone}
      title={phone ? name : chatTitle ? `${name} · ${chatTitle}` : name}
      documentTitle={thread.title}
      subtitle={narrow ? undefined : <PhoneSubLine title={chatTitle} status={status} tone={tone} />}
      // Under 480px the status has its own line under the bar, the width of the screen.
      belowBar={
        narrow && (chatTitle || status) ? (
          <PhoneSubLine title={chatTitle} status={status} tone={tone} />
        ) : null
      }
      // A child's chat has one way back: its chevron to the lead's chat. The phone's arrow to the
      // chat list would be a second one, so it is left out there.
      {...(isChild && thread.parentThreadId ? {} : { back: parentPath, backOn: "phone" as const })}
      leading={
        isChild && thread.parentThreadId ? (
          <ParentBack name={parentName(parent, asker?.name)} onClick={goUp} />
        ) : null
      }
      media={
        routine ? (
          <RoutineMark size="sm" />
        ) : (
          <AgentAvatar
            seed={look.seed}
            size={40}
            state={face}
            // It moves only while something is happening; at rest the header is still.
            animated={face === "working" || face === "thinking" || face === "talking"}
            data-testid="thread-face"
          />
        )
      }
      titleAction={{
        label: routine ? `${thread.title}: open the automation` : `${name}: open profile`,
        onClick: () => void navigate(profile),
      }}
      actions={
        <>
          {callButton}
          <OpenChatsButton />
          {moreMenu}
        </>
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
              leadingIcon={<Icon icon={ArrowDownIcon} />}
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
          ) : archived ? (
            <div className="thread-actions" data-testid="thread-archived">
              <p className="thread-actions__note">
                {isChild
                  ? "This child's work is done and its chat is archived. It stays here to read."
                  : "This chat is archived. It stays here to read; bring it back to write in it again."}
              </p>
              {isChild ? null : (
                <Button loading={editChat.isPending} onClick={() => setArchived(false)}>
                  Bring it back
                </Button>
              )}
            </div>
          ) : routine ? (
            <div className="thread-actions">
              <p className="thread-actions__note">
                A routine reports here after every run. It doesn't read messages.
              </p>
              {/* Starting work is sky; ink is kept for what needs the owner's OK. */}
              <Button
                variant="sky"
                leadingIcon={<Icon icon={PlayIcon} weight="fill" />}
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
                // Printed above the box, not boxed: who is paused, what that means, the way back.
                <div className="thread-paused" data-testid="thread-paused" role="status">
                  <p className="thread-paused__text">
                    <b>{look.name} is paused.</b> It takes no new work until you resume it. What you
                    wrote is still in the box.
                  </p>
                  <Button size="sm" variant="sky" loading={pause.isPending} onClick={resume}>
                    Resume
                  </Button>
                </div>
              ) : null}
              {/* A lead's chat: its helpers, one line above the box. Nothing about the folder or
                  its pull requests stands here: the status line under the box says it. */}
              {isChild ? null : <ChildrenStrip threadId={threadId} />}
              <Composer
                autoFocus
                threadId={threadId}
                agentName={look.name}
                running={running}
                locked={compactingNow ? compactingLock(look.name) : null}
                commands={commands}
                skills={agentSkills.data ?? []}
                seed={seed}
                onSend={sendMessage}
                onCommand={command}
                onStop={stop}
                upload={(file) => uploadAttachment(threadId, file)}
                discard={(attachmentId) => deleteAttachment(threadId, attachmentId)}
                onUploadError={(message) => toast({ title: message, variant: "danger" })}
                voice={voice}
                writingUp={writingUp}
              />
            </>
          )}
          {/* The setup and what the last message left, said once and quietly: the setup opens
              its panel, the rest the Changes sheet. */}
          {routine ? null : (
            <StatusLine
              threadId={threadId}
              segment={thread.segment}
              session={session}
              rows={rows}
              mergedInto={mergedInto}
              onOpen={gone || archived ? null : openChanges}
              agentName={look.name}
              busy={running || compactingNow}
              open={setupOpen}
              onOpenChange={setSetupOpen}
            />
          )}
        </div>
      }
    >
      {routine ? null : (
        <BarContext>
          {isChild && thread.parentThreadId ? (
            <ParentLink name={parentName(parent, asker?.name)} onClick={goUp} />
          ) : null}
          <ThreadStatus status={status} />
          {callButton}
          {moreMenu}
        </BarContext>
      )}
      <ChatEnvContext.Provider value={env}>
        <div className={`thread-body${empty ? " thread-body--empty" : ""}`}>
          {/* First, so right after a `/clear` "Earlier messages hidden" is at the top, above the
              hello. */}
          {rows.length > 0 ? (
            <Conversation
              rows={rows}
              hasOlder={hasOlder}
              loadingOlder={loadingOlder}
              olderFailed={olderFailed}
              onLoadOlder={loadOlder}
              compacting={compactingNow}
              onRemoveQueued={(id) =>
                removeQueued.mutate(id, {
                  onError: (err) => fail(err, "Couldn't remove it. Try again."),
                  onSettled: () => void refresh().catch(() => undefined),
                })
              }
            />
          ) : null}
          {empty ? (
            <div className="thread-hello">
              {routine ? (
                <RoutineMark size="lg" />
              ) : (
                <AgentAvatar seed={look.seed} size="xl" alive mood="happy" />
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
          {waiting.length > 0 ? (
            <div className="chat chat--waiting" aria-label="Waiting for you">
              {waiting.map((a) => (
                <ApprovalCard key={a.id} approval={a} />
              ))}
            </div>
          ) : null}
          {lost || behind ? (
            <div className="chat">
              <Banner
                tone="warning"
                // Lost: the run's stream gave up. Behind: the chat's newest messages could not be
                // read (it is asked for again with every reading of the chat list).
                title={lost ? "Lost the connection." : "Couldn't load the newest messages."}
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
        keeping={keeping}
        busy={running || compactingNow}
        onKeep={() => keep()}
        onDiscard={() => setDiscarding(true)}
        onRequestPr={mergedInto ? null : askPr}
        // What stood above the message box: syncing a folder that is behind, then, quietly, the
        // chat's pull requests (a child's show on its lead) and its work as GitHub has it.
        sync={
          <>
          <BranchState
            threadId={threadId}
            session={session}
            workspaceName={workspaceName}
            mergedInto={mergedInto}
          />
          <FolderSync
            sessionId={thread.segment.sessionId}
            busy={running || compactingNow}
            agentName={look.name}
            // A sync that would conflict is handed to the agent: an ordinary message, sent as if
            // typed, so it shows in the conversation and runs as a normal turn.
            onAsk={(text) => {
              setChangesOpen(false);
              void sendMessage(text).catch(() => undefined);
            }}
          />
          </>
        }
        more={<WorkRows threadId={threadId} />}
      />
      <DiscardChanges
        open={discarding}
        sessionId={session?.id ?? null}
        onClose={() => setDiscarding(false)}
        onDiscarded={() => setChangesOpen(false)}
      />
      <ApprovalSheet approval={prApproval} onClose={() => setPrApproval(null)} />
      {isMain ? null : (
        <RenameChat
          open={renaming}
          title={thread.title}
          busy={editChat.isPending}
          onClose={() => setRenaming(false)}
          onRename={(title) =>
            editChat.mutate(
              { id: threadId, title },
              {
                onSuccess: () => {
                  setRenaming(false);
                  void refresh().catch(() => undefined);
                },
                onError: (err) => fail(err, "Couldn't rename it. Try again."),
              },
            )
          }
        />
      )}
      {thread.canDelete === true ? (
        <DeleteChat
          open={deleting}
          threadId={threadId}
          agentId={thread.agentId}
          agentDeleted={thread.agentDeleted === true}
          onClose={() => setDeleting(false)}
        />
      ) : null}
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
