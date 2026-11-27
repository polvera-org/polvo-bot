import type {
  MemoryFolderDto,
  MemoryFolderFile,
  RunMemoryChanges,
  RunMemoryUndoResult,
} from "@polvo/shared";

import { HttpError, notFound, route } from "../http";
import { strip, T, type AgentRow, type RunRow, type Scoped } from "../types";
import { getInSpace } from "./util";

/**
 * Agent memory (agent memory design, phase 2; the API's `modules/runs/memory.routes.ts` and
 * `modules/agents/agent-memory.routes.ts`): what a run changed in its agent's memory, its undo,
 * and an agent's folder. Seeded in `fixtures/memory.ts`. The mock has no repository: an undo marks
 * the change undone and the run with it; `conflict` on a row makes it answer as a folder that
 * changed since in the same places would.
 */
export const MEMORY = { runs: "runMemory", folders: "agentMemory" } as const;

/** A run's memory commit (`id` = the run's id). */
export type RunMemoryRow = Scoped<
  RunMemoryChanges & {
    id: string;
    /** Demo: the undo would conflict in these files. */
    conflict?: string[];
    /** Demo: the memory is already as it was before the run. */
    unchanged?: boolean;
  }
>;
/** An agent's folder (`id` = the agent's id). */
export type AgentMemoryRow = Scoped<{ id: string; files: MemoryFolderFile[]; truncated: boolean }>;

const refuse = (reason: string, message: string, extra: object = {}) =>
  new HttpError("conflict", message, { reason, ...extra });

const changesOf = (r: RunMemoryRow): RunMemoryChanges => {
  const { id: _id, conflict: _c, unchanged: _u, ...dto } = strip(r);
  return dto;
};

export const routes = [
  route("GET", "/runs/:id/memory", (ctx) => {
    const run = getInSpace<RunRow>(ctx, T.runs, ctx.params.id ?? "", "Run");
    const row = ctx.db.table<RunMemoryRow>(MEMORY.runs).get(run.id);
    if (!row || row.spaceId !== ctx.space()) throw notFound("That run's memory change");
    return changesOf(row);
  }),

  route("POST", "/runs/:id/memory/undo", (ctx): RunMemoryUndoResult => {
    const run = getInSpace<RunRow>(ctx, T.runs, ctx.params.id ?? "", "Run");
    const table = ctx.db.table<RunMemoryRow>(MEMORY.runs);
    const row = table.get(run.id);
    if (!row || row.spaceId !== ctx.space()) throw notFound("That run's memory change");
    if (row.undoSha) throw refuse("memory_undone", "That memory change was undone already.");
    if (row.conflict)
      throw refuse(
        "memory_conflict",
        "The memory changed since in the same places, so this change cannot be undone cleanly.",
        { files: row.conflict },
      );
    if (row.unchanged)
      throw refuse("memory_unchanged", "The memory is already as it was before this run.");
    table.update(row.id, { undoSha: ctx.uuid().replace(/-/g, "").padEnd(40, "0").slice(0, 40) });
    const updated =
      ctx.db.table<RunRow>(T.runs).update(run.id, {
        memory: { files: run.memory?.files ?? row.total, undone: true },
      }) ?? run;
    return { run: strip(updated), files: row.files.map((f) => f.path) };
  }),

  route("GET", "/agents/:id/memory", (ctx): MemoryFolderDto => {
    getInSpace<AgentRow>(ctx, T.agents, ctx.params.id ?? "", "That agent");
    const row = ctx.db.table<AgentMemoryRow>(MEMORY.folders).get(ctx.params.id ?? "");
    const files = row && row.spaceId === ctx.space() ? row.files : [];
    return {
      agentId: ctx.params.id ?? "",
      files,
      totalFiles: files.length,
      totalBytes: files.reduce((n, f) => n + f.bytes, 0),
      truncated: row?.truncated ?? false,
    };
  }),
];
