// Agent memory as the wire carries it (agent memory design, phase 2): what a run's memory commit
// changed in its agent's folder, and an agent's folder. Patches were redacted by the engine. And the
// Work loop's goals, read from the shared folder (work loop first run design 2.4).
import type { RunMemoryView, WorkGoals } from "@polvo/engine";
import type { MemoryFolderDto, MemoryFileChange, RunMemoryChanges, WorkLoopGoalsDto } from "@polvo/shared";
import type { MemoryFolder } from "@polvo/workspaces";

import { iso } from "./map.js";

const STATUS: Record<"A" | "M" | "D" | "T", MemoryFileChange["status"]> = {
  A: "added",
  M: "modified",
  D: "deleted",
  T: "type_changed",
};

export function runMemoryChangesDto(v: RunMemoryView): RunMemoryChanges {
  const patches = new Map(v.patches.map((p) => [p.path, p]));
  return {
    runId: v.run.id,
    agentId: v.run.agentId,
    sha: v.run.memorySha ?? "",
    folder: v.run.memoryDir ?? "",
    files: v.stat.files.map((f) => {
      const p = patches.get(f.path);
      return {
        path: f.path,
        status: STATUS[f.status],
        additions: f.ins,
        deletions: f.del,
        binary: f.binary,
        hidden: f.hidden,
        patch: f.hidden ? null : (p?.patch ?? null),
        truncated: p?.truncated ?? false,
      };
    }),
    total: v.total,
    additions: v.stat.ins,
    deletions: v.stat.del,
    truncated: v.truncated,
    undoSha: v.run.memoryUndoSha,
  };
}

export function memoryFolderDto(agentId: string, f: MemoryFolder): MemoryFolderDto {
  return {
    agentId,
    files: f.files.map((x) => ({ path: x.path, bytes: x.bytes, modifiedAt: iso(x.modifiedAt) })),
    totalFiles: f.totalFiles,
    totalBytes: f.totalBytes,
    truncated: f.truncated,
  };
}

export function workLoopGoalsDto(g: WorkGoals & { modifiedAt: string | null }): WorkLoopGoalsDto {
  return { state: g.state, goals: g.state === "set" ? g.goals : [], modifiedAt: g.modifiedAt };
}
