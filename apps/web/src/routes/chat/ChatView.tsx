import {
  AgentAvatar,
  Badge,
  Banner,
  Button,
  IconButton,
  Markdown,
  Menu,
  MenuItem,
  SkeletonList,
  useToast,
} from "@polvo/ui";
import { Archive, Ellipsis, List, SquarePen } from "lucide-react";
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";

import type { RunEvent } from "@polvo/shared";

import {
  ApiError,
  cancelRun,
  isTerminal,
  subscribeRun,
  useRefreshSession,
  useSendMessage,
  useSession,
  useUpdateSession,
  type Session,
} from "../../api";
import { UNTITLED_CHAT } from "../../layout/nav";
import { useAgentLook, type AgentLook } from "../../lib/agents";
import { ApprovalCard, DelegationCard, DiffCard, ToolLine } from "./cards";
import { Composer } from "./Composer";
import { applyRunEvent, newLiveRun, type Block, type LiveRun } from "./liveRun";
import { buildTranscript } from "./transcript";

import "./chat.css";

type LiveAction =
  | { type: "attach"; runId: string; status?: LiveRun["status"] }
  | { type: "event"; event: RunEvent }
  | { type: "clear" };

function liveReducer(state: LiveRun | null, a: LiveAction): LiveRun | null {
  switch (a.type) {
    case "attach":
      return state?.runId === a.runId ? state : newLiveRun(a.runId, a.status);
    case "event":
      return state ? applyRunEvent(state, a.event) : state;
    case "clear":
      return null;
  }
}

function BlockView({
  block,
  run,
  live,
  session,
  latestDiff,
}: {
  block: Block;
  run: LiveRun;
  live: boolean;
  session: Session;
  latestDiff: boolean;
}) {
  switch (block.kind) {
    case "text":
      return <Markdown compact>{block.text}</Markdown>;
    case "tool":
      return <ToolLine block={block} />;
    case "approval":
      return (
        <ApprovalCard
          block={block}
          {...(live ? { runId: run.runId } : {})}
          runEnded={!live || isTerminal(run.status)}
        />
      );
    case "delegation":
      return <DelegationCard block={block} />;
    case "diff":
      return <DiffCard block={block} session={session} actionable={latestDiff} />;
  }
}

function AssistantTurn({
  agent,
  children,
  ...rest
}: {
  agent: AgentLook;
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <div className="msg msg--assistant" {...rest}>
      <span className="msg__avatar">
        <AgentAvatar seed={agent.seed} name={agent.name} size="sm" />
      </span>
      <div className="msg__body">{children}</div>
    </div>
  );
}

function RunFailure({ message }: { message: string }) {
  return (
    <p className="form-error" role="alert">
      Something went wrong: {message}
    </p>
  );
}

const STATUS_NOTE: Partial<Record<LiveRun["status"], string>> = {
  queued: "Getting started…",
  running: "Working on it…",
  awaiting_approval: "Waiting for your approval",
};

function ThreadHeader({ session, agent }: { session: Session; agent: AgentLook }) {
  const navigate = useNavigate();
  const update = useUpdateSession();
  const title = session.title || UNTITLED_CHAT;
  return (
    <header className="chat__header">
      <AgentAvatar seed={agent.seed} size="md" />
      <div className="chat__heading">
        <h1 className="chat__title" title={title}>
          {title}
        </h1>
        <p className="chat__agent">
          with {agent.name} · {session.harness}/{session.model}
          {session.branch ? ` · ${session.branch}` : ""}
        </p>
      </div>
      {session.parentSessionId ? (
        <Link className="link" to={`/chat/${session.parentSessionId}`}>
          Delegated from another chat
        </Link>
      ) : null}
      {session.status === "archived" ? <Badge>Archived</Badge> : null}
      <Menu
        aria-label="Chat actions"
        trigger={(p) => <IconButton {...p} icon={<Ellipsis />} aria-label="Chat actions" />}
      >
        <MenuItem icon={<SquarePen />} onSelect={() => void navigate("/")}>
          New chat
        </MenuItem>
        <MenuItem icon={<List />} onSelect={() => void navigate("/chats")}>
          All chats
        </MenuItem>
        <MenuItem
          icon={<Archive />}
          onSelect={() =>
            update.mutate({ id: session.id, patch: { archived: session.status !== "archived" } })
          }
        >
          {session.status === "archived" ? "Unarchive" : "Archive"}
        </MenuItem>
      </Menu>
    </header>
  );
}

/** Route `/chat/:sessionId`. Keyed by id so all live state resets when switching sessions. */
export function ChatView() {
  const { sessionId = "" } = useParams();
  return <ChatThread key={sessionId} sessionId={sessionId} />;
}

function ChatThread({ sessionId }: { sessionId: string }) {
  const detail = useSession(sessionId);
  const lookOf = useAgentLook();
  const send = useSendMessage(sessionId);
  const refresh = useRefreshSession(sessionId);
  const toast = useToast();
  const [live, dispatch] = useReducer(liveReducer, null);
  const [lost, setLost] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const runId = live?.runId ?? null;
  const activeRun = detail.data?.activeRun ?? null;

  // Attach to an already-running run (page load / returning to the session).
  useEffect(() => {
    if (activeRun && !live)
      dispatch({ type: "attach", runId: activeRun.id, status: activeRun.status });
  }, [activeRun, live]);

  // Stream the attached run from seq 0; the reducer dedupes by seq.
  useEffect(() => {
    if (!runId) return;
    return subscribeRun(runId, {
      onEvent: (event) => {
        dispatch({ type: "event", event });
        if (event.type === "run.status" && event.status === "failed") {
          setFailure(event.error?.message ?? "The agent couldn't finish that. Try again.");
        }
        if (event.type === "diff.summary" || event.type === "delegation.started") {
          void refresh().catch(() => undefined);
        }
      },
      onEnd: (reason) => {
        if (reason === "lost") setLost(true);
        void refresh()
          .catch(() => undefined)
          .then(() => dispatch({ type: "clear" }));
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  const running = live !== null && !isTerminal(live.status);

  const scrollToEnd = useCallback(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, []);
  useEffect(scrollToEnd, [live, detail.data?.messages.length, scrollToEnd]);

  async function onSend(text: string) {
    try {
      const res = await send.mutateAsync(text);
      stick.current = true;
      setLost(false);
      setFailure(null);
      dispatch({ type: "clear" });
      dispatch({ type: "attach", runId: res.run.id, status: res.run.status });
      void refresh().catch(() => undefined);
    } catch (err) {
      toast.toast({
        title:
          err instanceof ApiError && err.status === 409
            ? "The agent is still working on your last message."
            : "Couldn't send your message. Try again.",
        variant: "danger",
      });
      throw err;
    }
  }

  async function onStop() {
    if (!runId) return;
    try {
      await cancelRun(runId);
    } catch {
      toast.toast({ title: "Couldn't stop the run. Try again.", variant: "danger" });
    }
  }

  if (detail.isPending) {
    return (
      <div className="chat__state">
        <SkeletonList label="Loading chat" />
      </div>
    );
  }
  if (detail.isError || !detail.data) {
    return (
      <div className="chat__state">
        <Banner
          tone="danger"
          title="Couldn't load this chat."
          action={
            <Button size="sm" onClick={() => void detail.refetch()}>
              Try again
            </Button>
          }
        />
      </div>
    );
  }

  const { session } = detail.data;
  const items = buildTranscript(detail.data, runId);
  const agent = lookOf(session.agentId);
  // Only the newest diff in the thread carries Commit / Discard / Open PR.
  const lastDiffRun = live?.blocks.some((b) => b.kind === "diff")
    ? live.runId
    : [...items]
        .reverse()
        .find((it) => it.kind === "assistant" && it.run.blocks.some((b) => b.kind === "diff"))
        ?.id.replace(/^run-/, "");
  const blocksOf = (run: LiveRun, isLive: boolean) =>
    run.blocks.map((b) => (
      <BlockView
        key={b.id}
        block={b}
        run={run}
        live={isLive}
        session={session}
        latestDiff={run.runId === lastDiffRun}
      />
    ));

  return (
    <section className="chat">
      <ThreadHeader session={session} agent={agent} />
      <div
        ref={scroller}
        className="chat__scroll polvo-scroll"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <div className="chat__thread" aria-live="polite">
          {items.map((it) =>
            it.kind === "user" ? (
              <div key={it.id} className="msg msg--user">
                {it.text}
              </div>
            ) : (
              <AssistantTurn key={it.id} agent={agent}>
                {blocksOf(it.run, false)}
                {it.run.error ? <RunFailure message={it.run.error.message} /> : null}
                {it.run.status === "canceled" ? (
                  <p className="msg__status text-muted">Stopped.</p>
                ) : null}
              </AssistantTurn>
            ),
          )}
          {live ? (
            <AssistantTurn agent={agent} data-testid="live-run">
              {blocksOf(live, true)}
              {running && STATUS_NOTE[live.status] ? (
                <p className="msg__status text-muted">{STATUS_NOTE[live.status]}</p>
              ) : null}
              {live.error ? <RunFailure message={live.error.message} /> : null}
              {live.status === "canceled" ? (
                <p className="msg__status text-muted">Stopped.</p>
              ) : null}
            </AssistantTurn>
          ) : null}
          {!live && failure ? <RunFailure message={failure} /> : null}
          {lost ? (
            <p className="form-notice" role="status">
              Lost the connection. Reload the page to see the latest.
            </p>
          ) : null}
        </div>
      </div>
      <div className="chat__composer">
        <Composer
          autoFocus
          placeholder={`Ask ${agent.name} to do something…`}
          running={running}
          onStop={() => void onStop()}
          onSend={onSend}
        />
      </div>
    </section>
  );
}
