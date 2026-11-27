import type {
  EgressRefusal,
  RunEgressDto,
  RunEgressList,
  SessionWorkDto,
  SessionWorkList,
  SpaceEgressDto,
  SpaceEgressList,
  WorkChecksState,
  WorkDiff,
  WorkPrState,
} from "@polvo/shared";

import { useQuery } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { request } from "./client";
import { useSpaceQuery } from "./hooks";
import { spaceKey } from "./queryClient";

/**
 * The agent's computer, read-only (agent-computer design 8.5 and 10; the API's
 * `modules/work/work.routes.ts` and `modules/runs/runs.routes.ts`). Nothing here changes anything:
 * the host keeps these rows from GitHub and from the egress proxy, and any member of the space may
 * read them.
 *
 * - `GET /api/threads/:id/work` → `{ items }`: the chat's folders with pushed or unpushed work,
 *   then its children's. The Changes sheet's work rows.
 * - `GET /api/runs/:id/egress` → `{ items }`: the hosts one run reached or was refused, most
 *   connections first. Host names only. The run's Network section.
 * - `GET /api/space/egress?days=7&refused=false` → `{ items }`: the same across the space's runs,
 *   the last `days` days (1 to 30). Settings › Security.
 * - `GET /api/sessions/:id/work/diff?workspaceId=` → what a pushed folder's branch changes, base
 *   to the tip the host recorded, from the host's mirror. A Work row's "View changes".
 */
export type SessionWork = SessionWorkDto;
export type RunEgress = RunEgressDto;
export type SpaceEgress = SpaceEgressDto;
export type { EgressRefusal, WorkChecksState, WorkDiff, WorkPrState };

/**
 * How often a chat's work on GitHub is read again. The work watcher reads GitHub on its own rounds;
 * this only picks up what it wrote.
 */
export const WORK_REFRESH_MS = 30_000;

export const listThreadWork = async (threadId: string) =>
  (await request<SessionWorkList>(`/threads/${encodeURIComponent(threadId)}/work`)).items;
export const listRunEgress = async (runId: string) =>
  (await request<RunEgressList>(`/runs/${encodeURIComponent(runId)}/egress`)).items;
export const listSpaceEgress = async (o: { days: number; refused: boolean }) =>
  (
    await request<SpaceEgressList>(
      `/space/egress?days=${encodeURIComponent(String(o.days))}&refused=${o.refused ? "true" : "false"}`,
    )
  ).items;
export const getWorkDiff = (sessionId: string, workspaceId: string) =>
  request<WorkDiff>(
    `/sessions/${encodeURIComponent(sessionId)}/work/diff?workspaceId=${encodeURIComponent(workspaceId)}`,
  );

export function useThreadWork(threadId: string) {
  const spaceId = useActiveSpaceId();
  return useQuery({
    queryKey: spaceKey(spaceId, "work", "thread", threadId),
    queryFn: () => listThreadWork(threadId),
    enabled: spaceId !== null && threadId !== "",
    refetchInterval: WORK_REFRESH_MS,
  });
}

export const useWorkDiff = (sessionId: string, workspaceId: string, enabled = true) =>
  useSpaceQuery(
    ["work", "diff", sessionId, workspaceId],
    () => getWorkDiff(sessionId, workspaceId),
    sessionId !== "" && enabled,
  );

export const useRunEgress = (runId: string, enabled = true) =>
  useSpaceQuery(["work", "egress", "run", runId], () => listRunEgress(runId), runId !== "" && enabled);

export const useSpaceEgress = (o: { days: number; refused: boolean }) =>
  useSpaceQuery(["work", "egress", "space", o.days, o.refused], () => listSpaceEgress(o));
