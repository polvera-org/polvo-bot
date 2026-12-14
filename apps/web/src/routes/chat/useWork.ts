import { useCallback, useMemo } from "react";

import { useSession, useSessions, useThread } from "../../api";
import { useAgentLook } from "../../lib/agents";
import type { ChatEnv } from "./env";
import { buildTimeline, historyOfSession } from "./history";
import { useLiveRun } from "./useLiveRun";

/**
 * Handed-off work, read-only: the session's history and its run in flight, as the rows a
 * `Conversation` draws, and the read-only `ChatEnv` to draw them in. `threadId` is the thread it
 * was handed off from. The work screen and a helper's open line both read it.
 */
export function useWork(threadId: string, sessionId: string) {
  const detail = useSession(sessionId);
  const thread = useThread(threadId);
  const sessions = useSessions().data;
  const lookOf = useAgentLook();
  const { refetch } = detail;
  const refresh = useCallback(async () => void (await refetch({ throwOnError: true })), [refetch]);
  const heldRuns = detail.data?.runs;
  const { live, running, lost } = useLiveRun(detail.data?.activeRun, refresh, {
    at: detail.dataUpdatedAt,
    statusOf: (runId) => heldRuns?.find((r) => r.id === runId)?.status,
  });

  const rows = useMemo(
    () => (detail.data ? buildTimeline({ history: historyOfSession(detail.data), live }) : []),
    [detail.data, live],
  );

  const session = detail.data?.session ?? null;
  const helper = lookOf(session?.agentId);
  const askerId =
    sessions?.find((s) => s.id === session?.parentSessionId)?.agentId ?? thread.data?.agentId;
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
      say: null,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [threadId, helper.name, helper.seed, asker.name, session],
  );
  return { detail, thread, live, running, lost, rows, session, helper, asker, lookOf, env };
}
