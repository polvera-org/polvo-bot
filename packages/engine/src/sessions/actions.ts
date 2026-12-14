// Session actions (architecture 6.3): what the owner does with an agent's work. Status and diff
// are always allowed; commit and discard refuse while a run holds the checkout (CHAT-28); pushing
// and opening a pull request are outward, so they go through an approval bound to the exact
// branch, commit and remote (CHAT-27).
//
// Split by concern (health design 6.1): this file builds the context (`actions/ctx.ts`) and returns
// the public object. Pull request proposals are not made here: the extension that provides them
// (`pullRequests` on `SessionActionsDeps`) is read at each call, and builds its service from the
// functions returned below.
//
//   actions/types.ts     public types              actions/ctx.ts            context, shared reads
//   actions/checkout.ts  status, diff, commit      actions/pull-requests.ts  push, pull request
//   actions/folders.ts   mirrors, fetch, sync      actions/github.ts         GitHub folders
import type { SpaceRef } from "@polvo/kernel";
import type { Session, SessionWorkspace } from "@polvo/db";
import type { CheckoutRef, FilePatch, Release } from "@polvo/workspaces";

import type { SpaceRuntime } from "../core/context.js";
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
import { checkBaseBranch, workspaceBranches } from "./actions/branches.js";
import { diskFile, diskImage, diskTree, folderSource } from "./actions/folder-disk.js";
import { folderFile, folderImage, folderTree } from "./actions/folder-files.js";
import type { SessionActionsCtx } from "./actions/ctx.js";
import { checksOf, load, onPublished, tellPublished, writeupOf } from "./actions/ctx.js";
import { freshness, gitCredentialFor, prepareWorkspace, sync } from "./actions/folders.js";
import { executeApproved, remoteNameFor, requestPr } from "./actions/pull-requests.js";
import type { SessionActionsDeps } from "./actions/types.js";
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
export { asEngineError, shortReason } from "./errors.js";
export type { PublishedInfo } from "./errors.js";

export function createSessionActions(d: SessionActionsDeps) {
  const { spaces, workspaces, approvals, audit, redactor } = d;
  const c: SessionActionsCtx = {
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
    state: { fetchedAt: new Map(), published: new Set() },
  };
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

  return {
    load: bind(load),
    status: bind(status),
    freshness: bind(freshness),
    workspaceBranches: bind(workspaceBranches),
    checkBaseBranch: bind(checkBaseBranch),
    folderTree: bind(folderTree),
    folderFile: bind(folderFile),
    folderImage: bind(folderImage),
    folderSource: bind(folderSource),
    diskTree: bind(diskTree),
    diskFile: bind(diskFile),
    diskImage: bind(diskImage),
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
    // What pull request proposals read and tell chats with (`proposals/extension.ts`).
    writeupOf: bind(writeupOf),
    checksOf: bind(checksOf),
    remoteNameFor: bind(remoteNameFor),
    tellPublished: bind(tellPublished),
  };
}

export type SessionActions = ReturnType<typeof createSessionActions>;
