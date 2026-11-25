// Session actions: the context the action modules share (health design 6.1), and the reads every
// module uses: the session and checkout an action is about, the writeup, the published listeners.
import type { Disposable, SpaceRef } from "@polvo/kernel";
import {
  getAgent,
  getChildByThread,
  getSession,
  getSessionWorkspace,
  getThread,
  listAudit,
} from "@polvo/db";
import type { Session } from "@polvo/db";
import type { CheckoutRef, FilePatch, Release, Workspaces } from "@polvo/workspaces";

import type { EngineApprovals } from "../../approvals/index.js";
import type { EngineAudit } from "../../audit/index.js";
import { CHECKS_AUDIT_ACTION } from "../../checks/index.js";
import type { Spaces } from "../../core/context.js";
import { EngineError } from "../../core/errors.js";
import { MERGED_INTO_LEAD_REFUSAL, sentences } from "../../orchestration/refusals.js";
import type { Proposals } from "../../proposals/service.js";
import type { SecretRedactor } from "../../redact/index.js";
import type { IsComputerRun } from "../adopt.js";
import type { PublishedInfo } from "../errors.js";
import { checkoutRefOf, extraCheckoutRefOf } from "../workdir.js";
import type { ChecksNote, Writeup, WriteupFacts, createWriteups } from "../writeup.js";
import type { SessionActionsDeps } from "./types.js";

export interface SessionActionsCtx {
  d: SessionActionsDeps;
  spaces: Spaces;
  workspaces: Workspaces;
  approvals: EngineApprovals;
  audit: EngineAudit;
  redactor: SecretRedactor;
  isComputerRun: IsComputerRun;
  writeups: ReturnType<typeof createWriteups>;
  /** A patch with known secrets masked. */
  redactPatch: (p: FilePatch) => FilePatch;
  state: {
    /** workspace id → when its base was last fetched. */
    fetchedAt: Map<string, number>;
    published: Set<(space: SpaceRef, info: PublishedInfo) => void | Promise<void>>;
  };
  /** Made by the factory after the context, with the actions it reads chats' copies with. */
  proposals: Proposals;
}

/**
 * `EngineError.detail.reason` of a session action refused on a helper's session. Commit, discard
 * and pull requests exist only on the root session (architecture 8): a helper works in its
 * caller's folder, and only the caller's thread may act on it.
 */
export const HELPER_SESSION_REFUSAL = "helper_session";

export function refuseOnHelper(session: Session): void {
  if (session.parentSessionId)
    throw new EngineError(
      "refused",
      "This is a helper's part of the work. Commit, discard or open a pull request from the chat that asked for it.",
      { reason: HELPER_SESSION_REFUSAL, rootSessionId: session.rootSessionId },
    );
}

/**
 * The writeup of this copy's work (decisions 11, 14). The agent is asked only when nothing holds
 * the copy: a run's lock would make the ask wait for the whole run.
 */
export async function writeupOf(
  c: SessionActionsCtx,
  space: SpaceRef,
  session: Session,
  ref: CheckoutRef,
  o: Pick<WriteupFacts, "kind" | "files" | "baseBranch"> & { lease?: Release | undefined },
): Promise<{ writeup: Writeup; agentName: string }> {
  const agent = session.agentId
    ? await getAgent(space, session.agentId).catch((err: unknown) => {
        c.d.log.warn(
          { err, sessionId: session.id },
          "could not read a chat's agent: the writeup names none",
        );
        return null;
      })
    : null;
  const facts: WriteupFacts = {
    ...o,
    chatTitle: session.title ?? "",
    agentName: agent?.name ?? "",
  };
  const free = !o.lease && !c.workspaces.isRunning(ref.checkoutPath);
  const writeup = free
    ? await c.writeups.writeup(space, session.id, facts)
    : c.writeups.plain(facts);
  return { writeup, agentName: facts.agentName };
}

/** The newest folder check recorded for the session by `run_checks`. */
export async function checksOf(
  c: SessionActionsCtx,
  space: SpaceRef,
  sessionId: string,
): Promise<ChecksNote | null> {
  const rows = await listAudit(space, {
    target: sessionId,
    action: CHECKS_AUDIT_ACTION,
    limit: 1,
  }).catch((err: unknown) => {
    c.d.log.warn({ err, sessionId }, "could not read a chat's folder checks: none shown");
    return [];
  });
  const row = rows[0];
  if (!row) return null;
  const x = row.detail as { result?: unknown; sha?: unknown; dirty?: unknown; detail?: unknown };
  if (x.result !== "passed" && x.result !== "failed") return null;
  return {
    result: x.result,
    sha: typeof x.sha === "string" ? x.sha : null,
    dirty: x.dirty === true,
    detail: typeof x.detail === "string" ? x.detail : "",
  };
}

/** Called at the end of `executeApproved`, whether it worked or not. A throw is logged. */
export function onPublished(
  c: SessionActionsCtx,
  fn: (space: SpaceRef, info: PublishedInfo) => void | Promise<void>,
): Disposable {
  c.state.published.add(fn);
  return { dispose: () => void c.state.published.delete(fn) };
}

export async function tellPublished(
  c: SessionActionsCtx,
  space: SpaceRef,
  info: PublishedInfo,
): Promise<void> {
  for (const fn of [...c.state.published]) {
    try {
      await fn(space, info);
    } catch (err) {
      c.d.log.error({ err }, "a published listener failed");
    }
  }
}
/**
 * The session and the checkout an action is about: the default folder when `workspaceId` is
 * absent or the session's own, else the session's checkout of that extra folder (`folder`).
 */
export async function load(
  c: SessionActionsCtx,
  space: SpaceRef,
  sessionId: string,
  workspaceId?: string | null,
) {
  const rt = await c.spaces.resolve(space);
  const session = await getSession(space, sessionId);
  if (!session) throw new EngineError("not_found", "That chat does not exist.");
  if (!workspaceId || workspaceId === session.workspaceId)
    return { rt, session, ref: checkoutRefOf(c.spaces, rt, session), folder: null };
  const folder = await getSessionWorkspace(space, session.id, workspaceId);
  if (!folder) throw new EngineError("no_checkout", "This chat has no checkout of that folder.");
  return { rt, session, ref: extraCheckoutRefOf(c.spaces, rt, folder), folder };
}

/**
 * A stacked child its lead merged has no copy or branch left: its work is in the lead's branch
 * and goes out with the lead's pull request. Said as that, not as "no workspace folder".
 */
export async function refuseOnMergedChild(space: SpaceRef, session: Session): Promise<void> {
  if (!session.threadId) return;
  const threadId = session.threadId;
  const merged = await (async () => {
    const child = await getChildByThread(space, threadId);
    if (child?.state !== "merged") return null;
    const lead = await getThread(space, child.parentThreadId);
    const leadAgent = lead?.agentId ? await getAgent(space, lead.agentId) : null;
    const title = lead
      ? lead.title.trim() || (lead.isDefault ? (leadAgent?.name ?? "the lead") : "New chat")
      : "the lead's chat";
    return { leadThreadId: child.parentThreadId, title };
  })();
  if (!merged) return;
  throw new EngineError("refused", sentences.mergedIntoLead(merged.title), {
    reason: MERGED_INTO_LEAD_REFUSAL,
    leadThreadId: merged.leadThreadId,
  });
}

export function need(ref: CheckoutRef | null): CheckoutRef {
  if (!ref) throw new EngineError("no_checkout", "This chat has no workspace folder.");
  return ref;
}

export const changed = (
  c: SessionActionsCtx,
  space: SpaceRef,
  session: Pick<Session, "id" | "threadId">,
) => {
  c.d.events.emit("session.changed", {
    spaceId: space.id,
    sessionId: session.id,
    threadId: session.threadId,
  });
};
/**
 * A patch shows what the agent wrote, and an agent can write a secret into any file (SAFE-4):
 * known secrets (credentials, the checkout's `.env` values, read again now) are masked.
 */
export async function redactedPatches<T extends { patches: FilePatch[] }>(
  c: SessionActionsCtx,
  checkout: CheckoutRef,
  found: T,
): Promise<T> {
  await c.redactor.refreshDotenv(checkout.checkoutPath).catch((err: unknown) => {
    c.d.log.warn({ err }, "could not read the copy's .env: its values are not masked");
  });
  return { ...found, patches: found.patches.map(c.redactPatch) };
}
