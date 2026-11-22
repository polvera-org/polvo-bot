// The kernel's `Sessions` key, plus the session actions the API calls.
import type { Author, EventBus, SessionService, SpaceRef } from "@polvo/kernel";
import { appendMessage, getSession } from "@polvo/db";

import { inSpace } from "../core/context.js";
import { EngineError } from "../core/errors.js";
import type { SecretRedactor } from "../redact/index.js";
import type { EngineThreads } from "../threads/service.js";
import type { SessionActions } from "./actions.js";

export type EngineSessions = SessionService &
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
      const session = await inSpace(space, (db) => getSession(db, sessionId));
      if (!session) throw new EngineError("not_found", "That session does not exist.");
      const { message } = await inSpace(space, (db) =>
        appendMessage(db, {
          sessionId,
          author: authorRow(msg.author),
          // An automation's output may quote anything; the transcript never holds a secret.
          text: redactor.redact(msg.text),
          ...(msg.card ? { card: redactor.redactJson(msg.card) } : {}),
          idempotencyKey: msg.idempotencyKey ?? null,
        }),
      );
      d.events.emit("session.changed", {
        spaceId: space.id,
        sessionId,
        threadId: session.threadId,
      });
      if (session.threadId)
        d.events.emit("thread.changed", { spaceId: space.id, threadId: session.threadId });
      return { messageId: message.id };
    },
    routineThread: (space, automationId) => threads.openRoutine(space, automationId),
    agentThread: (space, agentId) => threads.open(space, agentId),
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
    sync: actions.sync,
    gitCredentialFor: actions.gitCredentialFor,
  };
}
