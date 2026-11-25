// Session actions (architecture 6.3): what the owner does with an agent's work. Status and diff
// are always allowed; commit and discard refuse while a run holds the checkout (CHAT-28); pushing
// and opening a pull request are outward, so they go through an approval bound to the exact
// branch, commit and remote (CHAT-27).
//
// Split by concern (health design 6.1): this file builds the context (`actions/ctx.ts`), makes the
// proposals service with the actions it reads chats' copies with, and returns the public object.
//
//   actions/types.ts     public types              actions/ctx.ts            context, shared reads
//   actions/checkout.ts  status, diff, commit      actions/pull-requests.ts  push, pull request
//   actions/folders.ts   mirrors, fetch, sync      actions/github.ts         GitHub folders
import type { SpaceRef } from "@polvo/kernel";
import type { Session, SessionWorkspace } from "@polvo/db";
import type { CheckoutRef, FilePatch, Release } from "@polvo/workspaces";

import type { SpaceRuntime } from "../core/context.js";
import { isEngineError } from "../core/errors.js";
import { createProposals } from "../proposals/service.js";
import { neverComputerRun } from "./adopt.js";
import {
  commit,
  commitRef,
  diff,
  diffFile,
  discard,
  discardRef,
  listStale,
  rangeDiff,
  saveAttachment,
  status,
} from "./actions/checkout.js";
import type { SessionActionsCtx } from "./actions/ctx.js";
import {
  checksOf,
  load,
  onPublished,
  refuseOnMergedChild,
  tellPublished,
  writeupOf,
} from "./actions/ctx.js";
import { freshness, gitCredentialFor, prepareWorkspace, sync } from "./actions/folders.js";
import { executeApproved, remoteNameFor, requestPr } from "./actions/pull-requests.js";
import type { PrBinding, SessionActionsDeps } from "./actions/types.js";
import { createWriteups } from "./writeup.js";

export type {
  FolderFreshness,
  PrBinding,
  SessionActionsDeps,
  SessionStatus,
  SyncResult,
} from "./actions/types.js";
export {
  GITHUB_PLUGIN_ID,
  GITHUB_TOKEN_SLOT,
  cloneProblem,
  isGithubUrl,
} from "./actions/github.js";
export { HELPER_SESSION_REFUSAL } from "./actions/ctx.js";
export { nextRemoteNames, remoteNameCandidates } from "../proposals/publish.js";
export { asEngineError, shortReason } from "./errors.js";
export type { PublishedInfo } from "./errors.js";

export function createSessionActions(d: SessionActionsDeps) {
  const { spaces, workspaces, approvals, audit, redactor } = d;
  const c = {
    d,
    spaces,
    workspaces,
    approvals,
    audit,
    redactor,
    isComputerRun: d.isComputerRun ?? neverComputerRun,
    writeups: createWriteups({ ...(d.ask ? { ask: d.ask } : {}), redactor, log: d.log }),
    redactPatch: (p: FilePatch): FilePatch =>
      p.patch === null ? p : { ...p, patch: redactor.redact(p.patch) },
    state: { fetchedAt: new Map(), published: new Set() } satisfies SessionActionsCtx["state"],
  } as Omit<SessionActionsCtx, "proposals"> as SessionActionsCtx;
  /** A module function with the context bound. */
  const bind =
    <A extends unknown[], R>(fn: (c: SessionActionsCtx, ...a: A) => R) =>
    (...a: A): R =>
      fn(c, ...a);

  /** Commits the working tree as the owner (`checkout.ts`). */
  const commitRefOf = (
    space: SpaceRef,
    rt: SpaceRuntime,
    session: Session,
    ref: CheckoutRef,
    o: {
      message?: string;
      by: { userId: string };
      folder?: SessionWorkspace | null;
      lease?: Release;
    },
  ) => commitRef(c, space, { rt, session, ref }, o);
  /** Removes the checkout and its branch (`checkout.ts`). */
  const discardRefOf = (
    space: SpaceRef,
    session: Session,
    ref: CheckoutRef,
    o: { confirm?: boolean; by: { userId: string } },
    folder: SessionWorkspace | null = null,
  ) => discardRef(c, space, { session, ref, folder }, o);

  // Proposals (pr-proposals design 2.3) read and commit the chat's copy with the actions above.
  c.proposals = createProposals({
    workspaces,
    credentials: d.credentials,
    audit,
    redactor,
    events: d.events,
    log: d.log.child({ area: "proposals" }),
    session: {
      load: bind(load),
      commitRef: commitRefOf,
      writeupOf: bind(writeupOf),
      checksOf: bind(checksOf),
      remoteNameFor: bind(remoteNameFor),
      refuseOnMergedChild,
      rangeDiff: bind(rangeDiff),
      tellPublished: bind(tellPublished),
    },
  });
  const proposals = c.proposals;
  // The owner denied the card of a proposal: the proposal is rejected. Expired or cancelled cards
  // leave it proposed, on the lead chat, for a later decision.
  approvals.onResolved((space, approval) => {
    const b = approval.binding as PrBinding | null;
    if (approval.status !== "denied" || approval.origin.kind !== "session_action" || !b?.proposalId)
      return;
    return proposals
      .decide(space, b.proposalId, {
        decision: "reject",
        by: { userId: approval.decidedBy ?? "" },
      })
      .then(
        () => undefined,
        (err: unknown) => {
          if (!isEngineError(err, "not_open"))
            d.log.warn({ err }, "a denied proposal card was not applied");
        },
      );
  });

  return {
    proposals,
    load: bind(load),
    status: bind(status),
    freshness: bind(freshness),
    sync: bind(sync),
    gitCredentialFor: bind(gitCredentialFor),
    diff: bind(diff),
    diffFile: bind(diffFile),
    rangeDiff: bind(rangeDiff),
    commit: bind(commit),
    commitRef: commitRefOf,
    isComputerRun: c.isComputerRun,
    discard: bind(discard),
    discardRef: discardRefOf,
    requestPr: bind(requestPr),
    executeApproved: bind(executeApproved),
    onPublished: bind(onPublished),
    listStale,
    saveAttachment: bind(saveAttachment),
    prepareWorkspace: bind(prepareWorkspace),
  };
}

export type SessionActions = ReturnType<typeof createSessionActions>;
