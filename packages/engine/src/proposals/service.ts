// Pull request proposals (pr-proposals design 2.3, 2.4): "this chat's branch, at this commit,
// should become a pull request into this base". The agent proposes (a tool, S6) or the owner (the
// chat's button); a proposal shows on the lead chat, and nothing leaves the machine until the owner
// approves it. Approval holds for the pinned commit only: a moved tip is re-pinned and waits for a
// fresh approval. A stacked child's proposal sits on its lead's (`stack.ts`) and publishes after it.
//
// Every change of one lead chat's proposals runs inside `locks` of that lead chat; publishing runs
// outside it (it talks to the remote) and moves rows only by compare-and-set on the state.
//
// An owner's approval names what the owner looked at: the commit (`tipSha`) and the text's version
// (`textVersion`, a hash of title, body and draft). A row that moved or was rewritten since is
// answered `changed` inside the lock, before anything moves, so an agent's late refresh or edit is
// never sent under an approval the owner gave to something else.
//
// The service is split by concern (health design 6.3): this file builds the context (`ctx.ts`),
// wires the modules' cross-calls (`c.ops`) and returns the public object.
//
//   types.ts       constants, notes and types     text.ts        text cleaning and versions
//   ctx.ts         context, shared reads, moves   views.ts       views and lists
//   propose.ts     propose, update, withdraw      decide.ts      the owner's decisions, and the
//                                                                host's for a folder that opens
//                                                                pull requests without asking
//   publishing.ts  push and pull request, stacks  remote.ts      retarget, watcher reads, sync
//   recovery.ts    after a restart
import type { SpaceRef } from "@polvo/kernel";
import { KeyedMutex } from "@polvo/workspaces";

import { Tasks } from "../core/util.js";
import { asEngineError, plainReason, shortReason } from "../sessions/errors.js";
import type { ProposalCtx, ProposalOps } from "./ctx.js";
import { mustRow, onChanged, recorder } from "./ctx.js";
import { approveFromCard, approveStack, decide, openUnasked, pinOf } from "./decide.js";
import { propose, update, withdraw } from "./propose.js";
import {
  blockAbove,
  parentOpened,
  publishAbove,
  say,
  settle,
  startPublish,
  toPublishing,
} from "./publishing.js";
import { recover, ready } from "./recovery.js";
import {
  checked,
  prBaseMoved,
  remoteMoved,
  remoteMovedOn,
  retarget,
  syncRemote,
  unstrand,
} from "./remote.js";
import type { AuditActor, ProposalActor, ProposalDeps } from "./types.js";
import { diff, forThread, get, list, liveOf, viewOf, viewsOf, waiting } from "./views.js";

export {
  BASE_MOVED_NOTE,
  DIVERGED_NOTE,
  MERGED_UNKNOWN_NOTE,
  NEEDS_SYNC_NOTE,
  PROPOSAL_BODY_MAX,
  PROPOSAL_LIVE_PER_LEAD,
  PROPOSAL_LIVE_PER_SPACE,
  PROPOSAL_REFUSALS,
  PROPOSAL_TITLE_MAX,
  REMOTE_MOVED_NOTE,
  STALE_NOTE,
  UNSAVED_NOTE,
  landedNote,
  unaskedOpenedNote,
  unaskedPushedNote,
} from "./types.js";
export { unaskedAllowed } from "./ctx.js";
export type {
  ProposalActor,
  ProposalChange,
  ProposalDecision,
  ProposalDeps,
  ProposalDiff,
  ProposalOutcome,
  ProposalRefusal,
  ProposalSeen,
  ProposalSessionOps,
  ProposalUpdate,
  ProposalView,
  ProposeInput,
} from "./types.js";
export { cleanBody, cleanTitle, proposalTextVersion } from "./text.js";
export { isWaiting } from "./views.js";

export function createProposals(d: ProposalDeps) {
  const { workspaces, redactor, audit, log } = d;
  const ops = {} as ProposalOps;
  const c: ProposalCtx = {
    d,
    workspaces,
    redactor,
    audit,
    log,
    session: d.session,
    locks: new KeyedMutex(),
    tasks: new Tasks(),
    state: { inFlight: new Set<string>(), recovered: new Map<string, Promise<void>>() },
    listeners: new Set(),
    record: recorder(audit),
    redactErr: (err: unknown) => redactor.redactError(asEngineError(err, redactor)),
    reasonOf: (err: unknown) => shortReason(plainReason(asEngineError(err, redactor), redactor)),
    actorOf: (by: ProposalActor): AuditActor =>
      by.kind === "owner" ? { kind: "owner", ref: by.userId } : { kind: "agent", ref: by.agentId },
    ops,
  };
  /** A module function with the context bound. */
  const bind =
    <A extends unknown[], R>(fn: (c: ProposalCtx, ...a: A) => R) =>
    (...a: A): R =>
      fn(c, ...a);

  // Filled in before anything can call them: nothing runs until the object below is returned.
  Object.assign(ops, {
    ready: bind(ready),
    viewOf,
    viewsOf,
    pinOf: bind(pinOf),
    toPublishing,
    startPublish: bind(startPublish),
    publishAbove: bind(publishAbove),
    blockAbove: bind(blockAbove),
    say,
    unstrand: bind(unstrand),
    remoteMovedOn: bind(remoteMovedOn),
  } satisfies ProposalOps);

  return {
    propose: bind(propose),
    update: bind(update),
    withdraw: bind(withdraw),
    decide: bind(decide),
    approveStack: bind(approveStack),
    approveFromCard: bind(approveFromCard),
    openUnasked: bind(openUnasked),
    settle: bind(settle),
    parentOpened: bind(parentOpened),
    retarget: bind(retarget),
    checked: bind(checked),
    blockAbove: async (space: SpaceRef, id: string) =>
      blockAbove(c, space, await mustRow(space, id)),
    recover: bind(recover),
    prBaseMoved: bind(prBaseMoved),
    remoteMoved: bind(remoteMoved),
    syncRemote: bind(syncRemote),
    list: bind(list),
    forThread: bind(forThread),
    waiting: bind(waiting),
    get,
    diff: bind(diff),
    liveOf: bind(liveOf),
    onChanged: bind(onChanged),
    /** For tests and shutdown: resolves when no publish is in flight. */
    idle: () => c.tasks.idle(),
  };
}

export type Proposals = ReturnType<typeof createProposals>;
