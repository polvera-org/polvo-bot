// Threads: the context the service's modules share (health design 6.1, 6.4), and the small reads
// every module uses. A module calls another module only through `c.ops`, which `createThreads`
// fills in before it returns.
import type { Logger, Origin, SpaceRef, ThreadRef } from "@polvo/kernel";
import { getThread } from "@polvo/db";
import type { Message, Session, Thread } from "@polvo/db";
import type { KeyedMutex, Workspaces } from "@polvo/workspaces";

import type { EngineAudit } from "../audit/index.js";
import type { EngineConfig, EngineDeps, Spaces } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import type { Deferred, Tasks } from "../core/util.js";
import type { EngineExtension } from "../extension/index.js";
import type { SecretRedactor } from "../redact/index.js";
import type { EngineRuns, FinishedRun } from "../runs/index.js";
import type { SessionActions } from "../sessions/actions.js";
import type { Presence } from "./presence.js";
import type { CommandResult, NextSegment, SendResult } from "./types.js";

/** The cross-module entry points, filled in by `createThreads`. */
export interface ThreadsOps {
  /** Ends the current segment and opens the next. Call under the thread's mutex. */
  nextSegment(space: SpaceRef, thread: Thread, p: NextSegment): Promise<CommandResult>;
  /** A new segment seeded with a summary of `session`. Under the thread lock. */
  compactSegment(
    space: SpaceRef,
    threadId: string,
    session: Session,
    opts?: CompactOptions,
  ): Promise<CommandResult | null>;
  /** Starts the oldest waiting message in the current segment. Call under the thread's mutex. */
  startNext(
    space: SpaceRef,
    threadId: string,
    only: (m: Message) => boolean,
  ): Promise<SendResult | null>;
}

/** How a segment's compaction by the engine is told in its divider. */
export interface CompactOptions {
  trigger: "auto" | "manual";
  /** Who asked, for the folder and the audit trail. Absent: the space's owner. */
  by?: { userId: string };
  /** Why the engine did it and not the harness, as a plain sentence: it is shown in the chat. */
  fallbackPrefix?: string;
}

export interface ThreadsCtx {
  deps: EngineDeps;
  spaces: Spaces;
  runs: EngineRuns;
  actions: SessionActions;
  presence: Presence;
  /** Absent (tests that build the service alone): a deleted chat is not audited. */
  audit: EngineAudit | null;
  /** The registered extensions, read at each call. */
  extensions: () => readonly EngineExtension[];
  config: EngineConfig;
  redactor: SecretRedactor;
  workspaces: Workspaces;
  events: EngineDeps["events"];
  log: Logger;
  locks: KeyedMutex;
  tasks: Tasks;
  idleListeners: Set<(run: FinishedRun) => void | Promise<void>>;
  state: {
    /** Threads whose last run left the context nearly full: a summary is on its way. */
    compacting: Map<string, Deferred<void>>;
    /** Messages queued while this process was up. Only these start by themselves (architecture 5.5). */
    liveQueued: Set<string>;
    /** The origin of each message queued while this process was up. */
    queuedOrigins: Map<string, Origin>;
    /** Hand-over notes made for a switch that is waiting on the owner's unsaved-work answer. */
    handOverNotes: Map<string, { runs: number; note: string }>;
    /** Hand-over notes being made, by session: two switches at once ask the old agent once. */
    handOverAsks: Map<string, { runs: number; note: Promise<string | null> }>;
  };
  ops: ThreadsOps;
}

/** The key of a thread's mutex. */
export const key = (space: SpaceRef, threadId: string) => `${space.id}:${threadId}`;

export const refOf = (threadId: string, s: Session): ThreadRef => ({
  threadId,
  sessionId: s.id,
  segmentIndex: s.segmentIndex ?? 0,
});

export async function threadOf(space: SpaceRef, threadId: string): Promise<Thread> {
  const thread = await getThread(space, threadId);
  if (!thread) throw new EngineError("not_found", "That thread does not exist.");
  return thread;
}
