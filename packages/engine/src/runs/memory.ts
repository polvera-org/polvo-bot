// What a run changed in its agent's memory (agent memory design, phase 2): the memory commit made
// after a run is recorded on the run (`recordRunMemory`, from finalize.ts); the owner reads its
// files and diffs, undoes it as a new commit, and lists an agent's folder (`createRunMemory`). A
// voice call's talker gets the head of the agent's MEMORY.md, read as a run reads it (`index`), and
// may read the agent's memory folder and the space's shared folder (`files`, the kernel's
// `AgentFiles`): every path rule is `@polvo/workspaces`' (memory-files.ts); here the agent's two
// folders are found, lines are cut and text is redacted. A file is redacted whole before any line
// is cut from it (`redactLines`), so a secret that spans lines, such as a PEM key, is masked
// whatever lines are asked for. An agent merge (#242) reads an agent folder's committed tree, copies
// the folder into a draft, replaces it from the draft and restores it to an earlier commit
// (`tree`, `copyTo`, `replaceFrom`, `restoreTo`: `@polvo/workspaces`' memory-merge.ts), and reads
// the draft's folder as the one root `merged` (`draftFiles`).
import path from "node:path";

import type {
  AgentFileRefused,
  AgentFileRoot,
  AgentFilesService,
  AgentFileText,
  SpaceRef,
} from "@polvo/kernel";
import { getAgent, getRun, setRunMemory, setRunMemoryUndo } from "@polvo/db";
import type { Run } from "@polvo/db";
import { SHARED_DIR, isWorkspaceError } from "@polvo/workspaces";
import type {
  CopyMemoryResult,
  MemoryChanges,
  MemoryFilesInput,
  MemoryFolder,
  MemoryIndex,
  MemoryTree,
  MemoryWriteResult,
  Workspaces,
} from "@polvo/workspaces";

import type { Spaces } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import { REDACTED } from "../redact/index.js";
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
  /** Read-only access to the agent's memory folder and the space's shared folder, for a voice call. */
  files: AgentFilesService;
  /**
   * One note of the space's shared memory folder (`_shared/<name>`), read as the run user with
   * every path rule of `@polvo/workspaces` and redacted whole (work loop first run design 2.2).
   * `not_found` when it is not there; any other refusal is `unreadable`. Throws on a failed read.
   */
  sharedNote(space: SpaceRef, name: string): Promise<SharedNote>;
  /**
   * The agent's memory folder at the last commit, after what was uncommitted in it is committed
   * alone (`memoryTree`): `{ commit, tree }`, `tree` null for a folder with no committed file. An
   * agent merge compares it with its draft's, and keeps `commit` to restore to.
   */
  tree(space: SpaceRef, agentId: string): Promise<MemoryTree>;
  /** Copies the agent's memory folder into `to` (a draft chat's folder), regular files only (`copyMemory`). */
  copyTo(space: SpaceRef, agentId: string, to: string): Promise<CopyMemoryResult>;
  /** Makes the agent's memory folder hold exactly the regular files under `from`, as one commit (`replaceMemory`). */
  replaceFrom(
    space: SpaceRef,
    agentId: string,
    from: string,
    message: string,
  ): Promise<MemoryWriteResult & { skipped: number }>;
  /** Puts the agent's memory folder back as it was at `commit`, as a new commit (`restoreMemory`). */
  restoreTo(space: SpaceRef, agentId: string, commit: string, message: string): Promise<MemoryWriteResult>;
  /**
   * Read-only access to a draft's memory folder `dir` as the one root `merged`, with the rules and
   * redaction of `files`. The returned service reads `dir` as this space's run user; the space and
   * agent its methods are given are not read.
   */
  draftFiles(space: SpaceRef, dir: string): AgentFilesService;
}

/** A note of the shared memory folder, as `EngineMemory.sharedNote` answers it. */
export type SharedNote =
  /** `modifiedAt`: ISO, null when the folder's listing did not reach the note. */
  | { ok: true; text: string; modifiedAt: string | null }
  | { ok: false; reason: "not_found" | "unreadable" };

/**
 * `text` redacted whole, with every line break kept: a masked span becomes `[redacted]` followed by
 * the line breaks it held, so a masked key keeps its line count and line numbers stay true.
 */
function redactLines(redactor: Pick<SecretRedactor, "ranges">, text: string): string {
  const rs = redactor.ranges(text);
  if (!rs.length) return text;
  let out = "";
  let pos = 0;
  for (const [s, e] of rs) {
    out += text.slice(pos, s) + REDACTED + "\n".repeat(text.slice(s, e).split("\n").length - 1);
    pos = e;
  }
  return out + text.slice(pos);
}

/**
 * A line that is one long base64 or hex run, such as a line of a key's body: no shape matches it
 * on its own, so a search hit on it is masked whole, and a read masks a run of them (`maskKeyRuns`).
 */
const isKeyLikeLine = (line: string): boolean => {
  const t = line.trim();
  return /^[A-Za-z0-9+/_=-]{40,}$/.test(t) && /[0-9]/.test(t) && /[A-Za-z]/.test(t);
};

/** Key-like lines in a row that `files.read` takes for a key's body and masks. */
const KEY_RUN_LINES = 3;

/**
 * `lines` with every run of KEY_RUN_LINES or more key-like lines in a row masked line by line, so a
 * key's body without its BEGIN line is masked and line counts are kept; one or two such lines (a
 * hash, a commit id, one encoded value) stay readable.
 */
export function maskKeyRuns(lines: string[]): string[] {
  const out = [...lines];
  let start = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && isKeyLikeLine(lines[i]!)) continue;
    if (i - start >= KEY_RUN_LINES) out.fill(REDACTED, start, i);
    start = i + 1;
  }
  return out;
}

/** Lines one `files.read` answers when not told. */
export const FILE_READ_LINES = 200;
/** The most lines one `files.read` answers. */
export const FILE_READ_MAX_LINES = 500;

export function createRunMemory(d: {
  spaces: Spaces;
  workspaces: Pick<
    Workspaces,
    | "memoryChanges"
    | "undoMemory"
    | "listMemory"
    | "readMemoryIndex"
    | "listMemoryFiles"
    | "readMemoryFile"
    | "searchMemoryFiles"
    | "memoryTree"
    | "copyMemory"
    | "replaceMemory"
    | "restoreMemory"
  >;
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

  /**
   * The folders a call to the agent may read, by root name: its own memory folder and the space's
   * shared one. A deleted or unknown agent has none (no other agent's folder, no other space's).
   */
  async function filesOf(space: SpaceRef, agentId: string): Promise<MemoryFilesInput | null> {
    const agent = await getAgent(space, agentId);
    if (!agent || agent.deletedAt) return null;
    const rt = await spaces.resolve(space);
    const root = spaces.paths(rt).memoryRoot;
    return {
      roots: [
        { name: "memory", dir: path.join(root, agent.slug) },
        { name: "shared", dir: path.join(root, SHARED_DIR) },
      ],
      runAs: rt.runAs,
    };
  }
  const noAgent = (p: string): AgentFileRefused => ({ ok: false, reason: "not_found", path: p.trim() });
  const iso = (d: Date) => d.toISOString();

  /** The files service over the folders `inputOf` names; null: none (an agent that is gone). */
  const filesOver = (inputOf: (space: SpaceRef, agentId: string) => Promise<MemoryFilesInput | null>): AgentFilesService => ({
    async roots(space, agentId) {
      const o = await inputOf(space, agentId);
      if (!o) return [];
      try {
        const r = await workspaces.listMemoryFiles(o, "");
        return r.ok ? r.entries.map((e) => e.path as AgentFileRoot) : [];
      } catch (err) {
        throw asEngineError(err, redactor);
      }
    },
    async list(space, agentId, p) {
      const o = await inputOf(space, agentId);
      if (!o) return noAgent(p);
      try {
        const r = await workspaces.listMemoryFiles(o, p);
        if (!r.ok) return r;
        return {
          ...r,
          entries: r.entries.map((e) => ({ path: redactor.redact(e.path), kind: e.kind, bytes: e.bytes, modifiedAt: iso(e.modifiedAt) })),
        };
      } catch (err) {
        throw asEngineError(err, redactor);
      }
    },
    async read(space, agentId, p, q = {}): Promise<AgentFileText> {
      const o = await inputOf(space, agentId);
      if (!o) return noAgent(p);
      let r;
      try {
        r = await workspaces.readMemoryFile(o, p);
      } catch (err) {
        throw asEngineError(err, redactor);
      }
      if (!r.ok) return r;
      // Redacted whole first: a slice that starts inside a key has no BEGIN line to match. A key's
      // body with no BEGIN line is found as a run of key-like lines, on the whole file too.
      const lines = maskKeyRuns(redactLines(redactor, r.text).split("\n"));
      // A last newline ends the last line; it starts no line of its own.
      if (lines.length > 1 && lines.at(-1) === "") lines.pop();
      // Cut at the byte cap: the last line may be partial, so it is left for a read from there.
      if (r.truncated && lines.length > 1) lines.pop();
      const fromLine = Math.max(1, Math.floor(Number(q.fromLine) || 1));
      const want = Math.max(1, Math.min(FILE_READ_MAX_LINES, Math.floor(Number(q.maxLines) || FILE_READ_LINES)));
      const slice = lines.slice(fromLine - 1, fromLine - 1 + want);
      const toLine = fromLine - 1 + slice.length;
      return {
        ok: true,
        path: redactor.redact(r.path),
        text: slice.join("\n"),
        fromLine,
        toLine,
        totalLines: r.truncated ? null : lines.length,
        more: r.truncated || toLine < lines.length,
        bytes: r.bytes,
      };
    },
    async search(space, agentId, query, q = {}) {
      const o = await inputOf(space, agentId);
      if (!o) return noAgent(q.path ?? "");
      try {
        // Each hit file is redacted whole, and a key-like line masked, before its lines are cut.
        const mask = (text: string) =>
          redactLines(redactor, text)
            .split("\n")
            .map((l) => (isKeyLikeLine(l) ? REDACTED : l))
            .join("\n");
        const r = await workspaces.searchMemoryFiles(o, query, q.path ?? "", q.maxHits, { mask });
        if (!r.ok) return r;
        return { ...r, hits: r.hits.map((h) => ({ path: redactor.redact(h.path), line: h.line, text: redactor.redact(h.text) })) };
      } catch (err) {
        throw asEngineError(err, redactor);
      }
    },
  });

  const files = filesOver(filesOf);

  async function sharedNote(space: SpaceRef, name: string): Promise<SharedNote> {
    const rt = await spaces.resolve(space);
    const o: MemoryFilesInput = {
      roots: [{ name: "shared", dir: path.join(spaces.paths(rt).memoryRoot, SHARED_DIR) }],
      runAs: rt.runAs,
    };
    const want = `shared/${name}`;
    try {
      const r = await workspaces.readMemoryFile(o, want);
      if (!r.ok) return { ok: false, reason: r.reason === "not_found" ? "not_found" : "unreadable" };
      // The note's last change, from the folder's listing: null past its first
      // MEMORY_LIST_MAX_ENTRIES entries, which is only a date lost.
      const listed = await workspaces.listMemoryFiles(o, "shared");
      const entry = listed.ok ? listed.entries.find((e) => e.path === want) : undefined;
      return { ok: true, text: redactLines(redactor, r.text), modifiedAt: entry ? iso(entry.modifiedAt) : null };
    } catch (err) {
      throw asEngineError(err, redactor);
    }
  }

  /** The agent's memory folder by slug in the space's memory root, for the merge operations. */
  async function agentFolder(space: SpaceRef, agentId: string) {
    const agent = await getAgent(space, agentId);
    if (!agent || agent.deletedAt) throw new EngineError("not_found", "That agent does not exist.");
    const rt = await spaces.resolve(space);
    return { root: spaces.paths(rt).memoryRoot, dir: agent.slug, runAs: rt.runAs };
  }

  /**
   * A missing folder or commit is a 404; anything else as the session actions map it. `draft`: the
   * workspaces' name of the draft's folder the call takes (`realDir`'s "<name> does not exist" or
   * "<name> is not a directory"), answered with `draftWhat` when that folder is the missing one.
   */
  const mergeError = (
    err: unknown,
    what: string,
    draft?: { name: string; what: string },
  ): unknown => {
    if (!isWorkspaceError(err, "notfound")) return asEngineError(err, redactor);
    const isDraft = draft !== undefined && err.message.startsWith(`${draft.name} `);
    return new EngineError("not_found", isDraft ? draft.what : what, undefined, { cause: err });
  };
  const NO_FOLDER = "That agent has no memory folder.";
  const NO_DRAFT = { name: "draft memory folder", what: "That draft memory folder does not exist." };
  const NO_TARGET = { name: "copy target", what: "The folder to copy the memory into does not exist." };

  return {
    files,
    sharedNote,

    async tree(space, agentId) {
      const { root, dir } = await agentFolder(space, agentId);
      try {
        return await workspaces.memoryTree({ root, dir, message: "Memory before an agent merge" });
      } catch (err) {
        throw mergeError(err, NO_FOLDER);
      }
    },

    async copyTo(space, agentId, to) {
      const { root, dir, runAs } = await agentFolder(space, agentId);
      try {
        return await workspaces.copyMemory({ root, dir, to, runAs });
      } catch (err) {
        throw mergeError(err, NO_FOLDER, NO_TARGET);
      }
    },

    async replaceFrom(space, agentId, from, message) {
      const { root, dir, runAs } = await agentFolder(space, agentId);
      try {
        return await workspaces.replaceMemory({ root, dir, from, runAs, message });
      } catch (err) {
        throw mergeError(err, NO_FOLDER, NO_DRAFT);
      }
    },

    async restoreTo(space, agentId, commit, message) {
      const { root, dir, runAs } = await agentFolder(space, agentId);
      try {
        return await workspaces.restoreMemory({ root, dir, commit, runAs, message });
      } catch (err) {
        throw mergeError(err, "That memory commit, or the agent's memory folder, no longer exists.");
      }
    },

    draftFiles(space, dir) {
      return filesOver(async () => {
        const rt = await spaces.resolve(space);
        return { roots: [{ name: "merged", dir }], runAs: rt.runAs };
      });
    },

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
