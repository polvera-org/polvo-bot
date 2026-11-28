// What a run changed in its agent's memory (agent memory design, phase 2): the memory commit made
// after a run is recorded on the run (`recordRunMemory`, from finalize.ts); the owner reads its
// files and diffs, undoes it as a new commit, and lists an agent's folder (`createRunMemory`). A
// voice call's talker gets the head of the agent's MEMORY.md, read as a run reads it (`index`).
import path from "node:path";

import type { SpaceRef } from "@polvo/kernel";
import { getAgent, getRun, setRunMemory, setRunMemoryUndo } from "@polvo/db";
import type { Run } from "@polvo/db";
import { isWorkspaceError } from "@polvo/workspaces";
import type { MemoryChanges, MemoryFolder, MemoryIndex, Workspaces } from "@polvo/workspaces";

import type { Spaces } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import type { SecretRedactor } from "../redact/index.js";
import { asEngineError } from "../sessions/errors.js";

/**
 * Records the memory commit made after a run on the run, when it changed the run's own agent
 * folder (`memoryDir`, a direct child of the memory root). The commit holds only that folder and
 * the space's shared `_shared/` (finalize.ts); a commit that changed only `_shared/` records
 * nothing: the change is in the commit, but the run's changes and undo cover the agent's own
 * folder only.
 */
export async function recordRunMemory(
  space: SpaceRef,
  runId: string,
  memoryDir: string,
  m: { sha: string | null; files: string[] },
): Promise<void> {
  if (!m.sha) return;
  const dir = path.basename(memoryDir);
  const files = m.files.filter((f) => f.startsWith(`${dir}/`)).length;
  if (files > 0) await setRunMemory(space, runId, { sha: m.sha, dir, files });
}

export interface RunMemoryView extends MemoryChanges {
  run: Run;
}

export interface EngineMemory {
  /** What the run's memory commit changed in its agent's folder. `not_found` without one. */
  changes(space: SpaceRef, runId: string): Promise<RunMemoryView>;
  /**
   * Undoes the run's memory change as a new commit and records it on the run. `conflict` with
   * `detail.reason`: `memory_undone` (once only), `memory_conflict` (the folder changed since in
   * the same places; `detail.files`), `memory_unchanged` (already as before).
   */
  undo(space: SpaceRef, runId: string): Promise<{ run: Run; files: string[] }>;
  /** An agent's memory folder, read-only. Empty when it has none yet. */
  folder(space: SpaceRef, agentId: string): Promise<MemoryFolder>;
  /**
   * The head of the agent's `MEMORY.md`, read as the run user (`readMemoryIndex`, as a run's context
   * reads it) and redacted, cut at `maxBytes` on a line. Null when the agent has no folder or no
   * index yet, or the file is empty. For a voice call's talker.
   */
  index(
    space: SpaceRef,
    agentId: string,
    o?: { maxBytes?: number },
  ): Promise<Pick<MemoryIndex, "text" | "truncated"> | null>;
}

export function createRunMemory(d: {
  spaces: Spaces;
  workspaces: Pick<Workspaces, "memoryChanges" | "undoMemory" | "listMemory" | "readMemoryIndex">;
  redactor: SecretRedactor;
}): EngineMemory {
  const { spaces, workspaces, redactor } = d;

  async function withMemory(space: SpaceRef, runId: string) {
    const run = await getRun(space, runId);
    if (!run || !run.memorySha || !run.memoryDir)
      throw new EngineError("not_found", "That run changed no memory.");
    const rt = await spaces.resolve(space);
    return { run, sha: run.memorySha, dir: run.memoryDir, root: spaces.paths(rt).memoryRoot, rt };
  }

  /** A commit gone from the repository is a 404; anything else as the session actions map it. */
  const mapped = (err: unknown): unknown =>
    isWorkspaceError(err, "notfound")
      ? new EngineError("not_found", "That memory change is no longer in the agent's memory history.", undefined, {
          cause: err,
        })
      : asEngineError(err, redactor);

  /** The agent's memory folder, or not_found for an agent that is gone. */
  async function agentDir(space: SpaceRef, agentId: string) {
    const agent = await getAgent(space, agentId);
    if (!agent || agent.deletedAt) throw new EngineError("not_found", "That agent does not exist.");
    const rt = await spaces.resolve(space);
    return { dir: path.join(spaces.paths(rt).memoryRoot, agent.slug), runAs: rt.runAs };
  }

  return {
    async changes(space, runId) {
      const { run, sha, dir, root } = await withMemory(space, runId);
      try {
        const c = await workspaces.memoryChanges({ root, dir, sha });
        return {
          run,
          ...c,
          patches: c.patches.map((p) => (p.patch === null ? p : { ...p, patch: redactor.redact(p.patch) })),
        };
      } catch (err) {
        throw mapped(err);
      }
    },

    async undo(space, runId) {
      const { run, sha, dir, root, rt } = await withMemory(space, runId);
      if (run.memoryUndoSha)
        throw new EngineError("conflict", "That memory change was undone already.", { reason: "memory_undone" });
      let r;
      try {
        r = await workspaces.undoMemory({
          root,
          dir,
          sha,
          runAs: rt.runAs,
          message: `Undo memory after run ${run.id}`,
        });
      } catch (err) {
        throw mapped(err);
      }
      if (!r.ok)
        throw r.reason === "conflict"
          ? new EngineError(
              "conflict",
              "The memory changed since in the same places, so this change cannot be undone cleanly.",
              { reason: "memory_conflict", files: r.files },
            )
          : new EngineError("conflict", "The memory is already as it was before this run.", {
              reason: "memory_unchanged",
            });
      const done = await setRunMemoryUndo(space, run.id, r.sha);
      if (!done)
        throw new EngineError("conflict", "That memory change was undone already.", { reason: "memory_undone" });
      return { run: done, files: r.files };
    },

    async folder(space, agentId) {
      const { dir, runAs } = await agentDir(space, agentId);
      try {
        return await workspaces.listMemory({ dir, runAs });
      } catch (err) {
        if (isWorkspaceError(err, "notfound")) return { files: [], totalFiles: 0, totalBytes: 0, truncated: false, partial: false };
        throw asEngineError(err, redactor);
      }
    },

    async index(space, agentId, o = {}) {
      const { dir, runAs } = await agentDir(space, agentId);
      try {
        const got = await workspaces.readMemoryIndex({ dir, runAs, ...(o.maxBytes ? { maxBytes: o.maxBytes } : {}) });
        return got ? { text: redactor.redact(got.text), truncated: got.truncated } : null;
      } catch (err) {
        if (isWorkspaceError(err, "notfound")) return null;
        throw asEngineError(err, redactor);
      }
    },
  };
}
