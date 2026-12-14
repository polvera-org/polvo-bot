// The kernel's `Sessions` key, plus the session actions and the voice calls' reads and delete
// the API calls.
import { CALL_HARNESS } from "@polvo/kernel";
import type { Author, EventBus, SessionService, SpaceRef } from "@polvo/kernel";
import {
  appendMessage,
  createSession,
  endOpenCallSessions,
  endSession,
  getAgent,
  getMainAgent,
  getSession,
  getThread,
  listCallSessions,
  listCallSessionsWithout,
  readCallSession,
} from "@polvo/db";
import type { CallDetail, CallSessionRow, Session } from "@polvo/db";

import { EngineError, pausedError } from "../core/errors.js";
import type { SecretRedactor } from "../redact/index.js";
import type { EngineThreads } from "../threads/service.js";
import type { SessionActions } from "./actions.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Which calls `listCalls` reads: one agent's or all, newest first, paged by start time. */
export interface CallListQuery {
  agentId?: string;
  /** Only calls that began before this. */
  before?: Date;
  /** With `before`: the previous page's last call, so one begun in the same millisecond is not lost. */
  beforeId?: string;
  /** Default 50. */
  limit?: number;
}

/** Voice calls as the API's calls routes read and delete them (voice design 7). */
export interface EngineCalls {
  /** The space's call sessions, newest first, each with its first line and task count. */
  listCalls(space: SpaceRef, q?: CallListQuery): Promise<CallSessionRow[]>;
  /** One call with its transcript and the sessions handed off from it, each with its latest run. Null: no such call. */
  getCall(space: SpaceRef, sessionId: string): Promise<CallDetail | null>;
  /** `EngineThreads.deleteCall`: the call and the sessions under it. Throws `not_found`, `busy`. */
  deleteCall(space: SpaceRef, sessionId: string, o: { by: { userId: string } }): Promise<void>;
  /**
   * Ends every call session still open, at its last activity (its last line, or its start). For
   * start-up only: a restart has no live call, so one left open was cut off by the restart.
   * Answers the ids it ended.
   */
  endOpenCalls(space: SpaceRef): Promise<string[]>;
  /**
   * Call sessions active since `activeSince` with no message keyed `<keyPrefix><id><keySuffix>`,
   * oldest first. The API finds the calls its hang-up never wrote up with it.
   */
  callsWithout(
    space: SpaceRef,
    o: { keyPrefix: string; keySuffix: string; activeSince: Date },
  ): Promise<Session[]>;
}

export type EngineSessions = SessionService &
  EngineCalls &
  Pick<
    SessionActions,
    | "status"
    | "diff"
    | "diffFile"
    | "rangeDiff"
    | "commit"
    | "discard"
    | "requestPr"
    | "listStale"
    | "saveAttachment"
    | "prepareWorkspace"
    | "freshness"
    | "workspaceBranches"
    | "checkBaseBranch"
    | "folderTree"
    | "folderFile"
    | "folderImage"
    | "folderSource"
    | "diskTree"
    | "diskFile"
    | "diskImage"
    | "sync"
    | "gitCredentialFor"
  >;

const authorRow = (
  a: Author,
): { kind: "owner" | "automation" | "system" | "channel" | "agent"; ref?: string } => {
  switch (a.kind) {
    case "owner":
      return { kind: "owner", ref: a.userId };
    case "automation":
      return { kind: "automation", ref: a.automationId };
    case "channel":
      return { kind: "channel", ref: a.channelId };
    case "system":
      return { kind: "system" };
    case "agent":
      return { kind: "agent", ref: a.agentId };
  }
};

export function createSessions(d: {
  threads: EngineThreads;
  actions: SessionActions;
  redactor: SecretRedactor;
  events: EventBus;
}): EngineSessions {
  const { threads, actions, redactor } = d;
  return {
    async post(space: SpaceRef, sessionId, msg) {
      const session = await getSession(space, sessionId);
      if (!session) throw new EngineError("not_found", "That session does not exist.");
      const { message } = await appendMessage(space, {
        sessionId,
        author: authorRow(msg.author),
        // An automation's output may quote anything; the transcript never holds a secret.
        text: redactor.redact(msg.text),
        ...(msg.card ? { card: redactor.redactJson(msg.card) } : {}),
        idempotencyKey: msg.idempotencyKey ?? null,
      });
      d.events.emit("session.changed", {
        spaceId: space.id,
        sessionId,
        threadId: session.threadId,
      });
      if (session.threadId)
        d.events.emit("thread.changed", { spaceId: space.id, threadId: session.threadId });
      return { messageId: message.id };
    },
    async createCall(space, input) {
      const agent = await getAgent(space, input.agentId);
      if (!agent || agent.deletedAt)
        throw new EngineError("agent_unavailable", "That agent does not exist.");
      if (agent.pausedAt) throw pausedError(agent.name);
      const session = await createSession(space, {
        kind: "call",
        agentId: agent.id,
        title: `Call with ${agent.name}`,
        workspaceId: null,
        harness: CALL_HARNESS,
        originKind: "owner",
        // The chat it came from rides with the owner: the write-up reads it, also after a restart.
        originRef: {
          kind: "owner",
          userId: input.userId,
          ...(input.threadId ? { threadId: input.threadId } : {}),
        },
      });
      d.events.emit("session.changed", { spaceId: space.id, sessionId: session.id, threadId: null });
      return { sessionId: session.id };
    },
    async endCall(space, sessionId) {
      const session = await getSession(space, sessionId);
      if (!session || session.kind !== "call")
        throw new EngineError("not_found", "That call does not exist.");
      // Null: it had ended already, and a second hang-up changes nothing.
      if (await endSession(space, sessionId))
        d.events.emit("session.changed", { spaceId: space.id, sessionId, threadId: null });
    },
    async endOpenCalls(space) {
      const ended = await endOpenCallSessions(space);
      for (const s of ended)
        d.events.emit("session.changed", { spaceId: space.id, sessionId: s.id, threadId: null });
      return ended.map((s) => s.id);
    },
    callsWithout: (space, o) => listCallSessionsWithout(space, o),
    listCalls: (space, q = {}) => listCallSessions(space, q),
    getCall: (space, sessionId) => readCallSession(space, sessionId),
    deleteCall: (space, sessionId, o) => threads.deleteCall(space, sessionId, o),
    routineThread: (space, automationId) => threads.openRoutine(space, automationId),
    agentThread: (space, agentId) => threads.open(space, agentId),
    async thread(space, threadId) {
      // Not an id the table could hold (a hand-written graph): no such thread, not a query error.
      if (!UUID.test(threadId)) return null;
      const t = await getThread(space, threadId);
      if (!t) return null;
      return {
        threadId: t.id,
        kind: t.kind === "routine" ? "routine" : "agent",
        agentId: t.agentId,
        archived: t.archivedAt !== null,
        child: t.parentThreadId !== null || t.origin === "child",
      };
    },
    async mainAgent(space) {
      const main = await getMainAgent(space);
      return main ? { id: main.id } : null;
    },
    startSegment: (space, threadId, input) => threads.startSegment(space, threadId, input),
    status: actions.status,
    diff: actions.diff,
    diffFile: actions.diffFile,
    rangeDiff: actions.rangeDiff,
    commit: actions.commit,
    discard: actions.discard,
    requestPr: actions.requestPr,
    listStale: actions.listStale,
    saveAttachment: actions.saveAttachment,
    prepareWorkspace: actions.prepareWorkspace,
    freshness: actions.freshness,
    workspaceBranches: actions.workspaceBranches,
    checkBaseBranch: actions.checkBaseBranch,
    folderTree: actions.folderTree,
    folderFile: actions.folderFile,
    folderImage: actions.folderImage,
    folderSource: actions.folderSource,
    diskTree: actions.diskTree,
    diskFile: actions.diskFile,
    diskImage: actions.diskImage,
    sync: actions.sync,
    gitCredentialFor: actions.gitCredentialFor,
  };
}
