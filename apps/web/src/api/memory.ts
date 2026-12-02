import type {
  MemoryFileChange,
  MemoryFolderDto,
  MemoryFolderFile,
  RunDto,
  RunMemoryChanges,
  RunMemoryUndoResult,
} from "@polvo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useActiveSpaceId } from "../state/activeSpace";
import { ApiError, request } from "./client";
import { useSpaceQuery } from "./hooks";
import { spaceKey } from "./queryClient";

/**
 * An agent's memory as the owner sees it (agent memory design, phase 2; the API's
 * `modules/runs/memory.routes.ts` and `modules/agents/agent-memory.routes.ts`). Every run's memory
 * change is a commit in the space's memory repository; a run says how many files it changed in
 * `RunDto.memory`.
 *
 * - `GET /api/runs/:id/memory` → the files the run changed, with their diffs. 404 when it changed
 *   no memory.
 * - `POST /api/runs/:id/memory/undo` → `{ run, files }`: a new commit that puts those files back.
 *   Only the space's owner (403 otherwise). 409 with `details.reason`: `memory_undone`,
 *   `memory_conflict` (with `details.files`), `memory_unchanged`.
 * - `GET /api/agents/:id/memory` → the agent's folder, read-only: each file with its size and
 *   when it changed. Empty when the agent wrote nothing yet.
 */
export type MemoryChanges = RunMemoryChanges;
export type MemoryFolder = MemoryFolderDto;
export type { MemoryFileChange, MemoryFolderFile, RunMemoryUndoResult };

const run = (id: string) => `/runs/${encodeURIComponent(id)}/memory`;

export const getRunMemory = (runId: string) => request<MemoryChanges>(run(runId));
export const undoRunMemory = (runId: string) =>
  request<RunMemoryUndoResult>(`${run(runId)}/undo`, { method: "POST" });
export const getAgentMemory = (agentId: string) =>
  request<MemoryFolder>(`/agents/${encodeURIComponent(agentId)}/memory`);

/** What a run changed in its agent's memory. Read only while someone looks (the sheet is open). */
export const useRunMemory = (runId: string, enabled = true) =>
  useSpaceQuery(["memory", "run", runId], () => getRunMemory(runId), runId !== "" && enabled);

/** An agent's memory folder, read-only. */
export const useAgentMemory = (agentId: string) =>
  useSpaceQuery(["memory", "agent", agentId], () => getAgentMemory(agentId), agentId !== "");

export type MemoryRefusal =
  | { reason: "memory_undone" }
  | { reason: "memory_conflict"; files: string[] }
  | { reason: "memory_unchanged" };

/** The 409 an undo answers when it cannot be done, or null for any other failure. */
export function memoryRefusalOf(err: unknown): MemoryRefusal | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const d = err.details;
  if (typeof d !== "object" || d === null) return null;
  const { reason, files } = d as { reason?: unknown; files?: unknown };
  if (reason === "memory_undone" || reason === "memory_unchanged") return { reason };
  if (reason === "memory_conflict")
    return {
      reason,
      files: Array.isArray(files) ? files.filter((f): f is string => typeof f === "string") : [],
    };
  return null;
}

/** `data` with `fresh` in place of the run of the same id, wherever a cached read holds runs. */
function withRun(data: unknown, fresh: RunDto): unknown {
  if (typeof data !== "object" || data === null) return data;
  const d = data as { runs?: unknown; activeRun?: unknown };
  if (!Array.isArray(d.runs)) return data;
  const runs = d.runs as RunDto[];
  if (!runs.some((r) => r.id === fresh.id)) return data;
  const active = d.activeRun as RunDto | null | undefined;
  return {
    ...d,
    runs: runs.map((r) => (r.id === fresh.id ? fresh : r)),
    ...(active && active.id === fresh.id ? { activeRun: fresh } : {}),
  };
}

/**
 * Undo a run's memory change. On success the run, now `memory.undone`, replaces the cached one in
 * every transcript that holds it (a chat's newest page, a piece of handed-off work), and the run's
 * changes and its agent's folder are read again.
 */
export function useUndoRunMemory() {
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  return useMutation({
    mutationFn: (runId: string) => undoRunMemory(runId),
    onSuccess: (res, runId) => {
      for (const root of ["threads", "sessions"])
        qc.setQueriesData({ queryKey: spaceKey(spaceId, root) }, (data: unknown) =>
          withRun(data, res.run),
        );
      return Promise.all([
        qc.invalidateQueries({ queryKey: spaceKey(spaceId, "memory", "run", runId) }),
        qc.invalidateQueries({ queryKey: spaceKey(spaceId, "memory", "agent", res.run.agentId) }),
      ]);
    },
    // Already undone: what is on screen is behind.
    onError: (err, runId) =>
      memoryRefusalOf(err)?.reason === "memory_undone"
        ? qc.invalidateQueries({ queryKey: spaceKey(spaceId, "memory", "run", runId) })
        : undefined,
  });
}
