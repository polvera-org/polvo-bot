import { ArrowLeftIcon } from "@phosphor-icons/react/dist/csr/ArrowLeft";
import { AgentAvatar, Banner, Button, Icon, SkeletonList } from "@polvo/ui";
import { useCallback, useMemo } from "react";
import { useNavigate, useParams } from "react-router";

import { useHarnesses, useSession, useSessions, useThread } from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { useAgentLook } from "../../lib/agents";
import { Conversation } from "./Conversation";
import { ChatEnvContext, type ChatEnv } from "./env";
import { buildTimeline, historyOfSession } from "./history";
import { activityOf } from "./run";
import { useLiveRun } from "./useLiveRun";
import { useThreadScroll } from "./useThreadScroll";
import { thinksWith } from "./words";

import "./chat.css";

/**
 * Route `/chat/:threadId/work/:sessionId`: what a helper did when the agent you talk to handed it
 * a task, or what an agent step of a routine's run did (`threadId` is then the routine's thread).
 * Read-only: you talk to the agent you asked, not to its helper.
 */
export function WorkScreen() {
  const { threadId = "", sessionId = "" } = useParams();
  return <Work key={sessionId} threadId={threadId} sessionId={sessionId} />;
}

function Work({ threadId, sessionId }: { threadId: string; sessionId: string }) {
  const detail = useSession(sessionId);
  const thread = useThread(threadId);
  const sessions = useSessions().data;
  const harnesses = useHarnesses().data;
  const lookOf = useAgentLook();
  const navigate = useNavigate();
  const { refetch } = detail;
  const refresh = useCallback(async () => void (await refetch()), [refetch]);
  const { live, running, lost } = useLiveRun(detail.data?.activeRun, refresh);
  const parent = `/chat/${threadId}`;
  // An agent step of a routine's run: no agent asked, the routine did.
  const routine = thread.data?.kind === "routine" && !detail.data?.session.parentSessionId;
  const routineName = thread.data?.title ?? "The routine";
  const pageTitle = routine ? `${routineName} run` : "Handed-off work";

  const rows = useMemo(
    () => (detail.data ? buildTimeline({ history: historyOfSession(detail.data), live }) : []),
    [detail.data, live],
  );
  const ids = useMemo(() => rows.map((r) => r.id), [rows]);
  const scroll = useThreadScroll({ ids, revision: rows, onNearTop: null });

  const session = detail.data?.session ?? null;
  const helper = lookOf(session?.agentId);
  const askerId = sessions?.find((s) => s.id === session?.parentSessionId)?.agentId ?? thread.data?.agentId;
  const asker = lookOf(askerId);
  const env = useMemo<ChatEnv>(
    () => ({
      threadId,
      agent: helper,
      asker,
      lookOf,
      session,
      workspaceName: null,
      readOnly: true,
      thinksWith: (h, m) => thinksWith(harnesses, h, m),
      openModel: null,
      openChanges: null,
      say: null,
      requestPr: null,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [threadId, helper.name, helper.seed, asker.name, session, harnesses],
  );

  if (detail.isPending) {
    return (
      <PageScaffold title={pageTitle} back={parent}>
        <SkeletonList label="Loading" />
      </PageScaffold>
    );
  }
  if (detail.isError || !session) {
    return (
      <PageScaffold title={pageTitle} back={parent}>
        <Banner
          tone="danger"
          title="Couldn't open this work."
          action={
            <Button size="sm" onClick={() => void detail.refetch()}>
              Try again
            </Button>
          }
        >
          It may have been removed with its conversation.
        </Banner>
      </PageScaffold>
    );
  }

  const doing = live ? activityOf(live, (id) => lookOf(id).name) : null;
  return (
    <PageScaffold
      className="thread-screen"
      title={helper.name}
      documentTitle={routine ? `${helper.name} in ${pageTitle}` : `${helper.name}'s work`}
      subtitle={doing?.label ?? (routine ? `A step of ${pageTitle}` : `Helping ${asker.name}`)}
      media={
        <AgentAvatar
          seed={helper.seed}
          size={40}
          state={running ? "working" : "idle"}
          animated={running}
        />
      }
      back={parent}
      padded={false}
      bodyRef={scroll.ref}
      onBodyScroll={scroll.onScroll}
      footer={
        <div className="thread-actions">
          <p className="thread-actions__note">
            {routine
              ? `You are reading what ${helper.name} did in this run of ${routineName}. To change it, edit the routine.`
              : `You are reading ${helper.name}'s work. To change anything, tell ${asker.name}.`}
          </p>
          <Button
            leadingIcon={<Icon icon={ArrowLeftIcon} />}
            onClick={() => void navigate(parent)}
          >
            Back to {routine ? routineName : asker.name}
          </Button>
        </div>
      }
    >
      <ChatEnvContext.Provider value={env}>
        <div className="thread-body">
          {rows.length === 0 ? (
            <div className="thread-hello">
              <AgentAvatar seed={helper.seed} size="xl" />
              <p className="thread-hello__title">Nothing here yet</p>
              <p className="thread-hello__text">
                {helper.name} has not started on this. Check back in a moment.
              </p>
            </div>
          ) : (
            <Conversation
              rows={rows}
              hasOlder={false}
              loadingOlder={false}
              olderFailed={false}
              onLoadOlder={() => undefined}
              onRemoveQueued={null}
            />
          )}
          {lost ? (
            <div className="chat">
              <Banner
                tone="warning"
                title="Lost the connection."
                action={
                  <Button size="sm" onClick={() => void detail.refetch()}>
                    Reload
                  </Button>
                }
              >
                What you see may be behind.
              </Banner>
            </div>
          ) : null}
        </div>
      </ChatEnvContext.Provider>
    </PageScaffold>
  );
}
