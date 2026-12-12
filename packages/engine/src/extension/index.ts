// EXTENSION POINT: what the engine's product layer (delegation, orchestration, proposals) adds to
// the core, which imports none of it.
//
// The engine's core does not know delegation. What delegation needs from the core is here:
//
//   - `HostTool`: a tool the host itself serves through the MCP proxy (`delegate`). It runs inside
//     the proxy's hold mechanism, so `call` may take as long as a child run takes: past the
//     harness's hold limit the agent gets a handle and calls `wait`.
//   - `EngineExtension.onRunEnding`: called when a run begins to end, before its report is
//     written, so children can be stopped (DEL-6) and their cost is in the parent's report.
//   - `HostToolContext.scope`: the calling run (its grants, depth, root, meter and event log, for
//     `delegation.started` / `delegation.finished`).
//   - `EngineExtension.pullRequests`: pull request proposals behind the owner's push and pull
//     request (`sessions/actions/`). One extension may provide it (`proposals`, registered by
//     orchestration); the session actions read it at each call. Absent: every card is a plain card.
//   - `EngineExtension.orphanChatDeleting`: a deleted agent's chat is being deleted, so its open
//     children (which only that agent could stop or merge) are closed first (`threads/chats.ts`).
//
// Register with `engine.extend(extension)` (see `createEngine` in ../compose). Starting a child
// run is `engine.runs.start(space, input, { parent: scope, ... })`; see `InternalStart` in
// ../runs. `src/delegation/` implements this without editing files outside its folder.
import type { Agent, Session } from "@polvo/db";
import type { EndReason, Grants, Origin, RunState, SpaceRef } from "@polvo/kernel";
import type { z } from "zod";

import type { QueueClass } from "../runs/slots.js";
import type { RunScope } from "../tools/scope.js";

/** What an extension decides for one run before its row is created (`planRun`). */
export interface ExtensionRunPlan {
  /** Default "first". */
  queueClass?: QueueClass;
  /** Used instead of the agent's own grants, unless the caller passed grants itself. */
  grants?: Grants;
}

export type HostToolResult =
  /** `output` is JSON-serialisable; it is redacted before the agent sees it. */
  | { ok: true; output: unknown; summary?: string }
  | { ok: false; status: "refused" | "error"; reason?: string; message: string };

export interface HostToolContext {
  /** The calling run. */
  scope: RunScope;
  /** The id of the `tool.started` event the proxy wrote for this call. */
  toolCallId: string;
  /** Aborted when the calling run begins to end. */
  signal: AbortSignal;
}

export interface HostTool {
  /** Same shape as a plugin tool's name. A host tool wins over a plugin tool of the same name. */
  name: string;
  /** Shown to the model. The fallback when `describe` is absent or throws. */
  description: string;
  /**
   * The description for one run, read when `tools/list` is answered for it (after `available`
   * said yes). Lets a tool name what this caller may do, such as who it can delegate to.
   */
  describe?(scope: RunScope): string | Promise<string>;
  input: z.ZodType;
  /** Offered in `tools/list` and callable only when this answers true. Default: always. */
  available?(scope: RunScope): boolean | Promise<boolean>;
  /** Observes a denied authenticated call without receiving arguments or changing its outcome. */
  onRefused?: (scope: RunScope, reason: "unavailable" | "invalid_input") => void | Promise<void>;
  /** Shown on the tool's row in the transcript. Default: the name. */
  summarize?(input: unknown): string;
  /** Never throws for an expected failure; a throw becomes `{ status: "error" }` with a redacted message. */
  call(input: unknown, ctx: HostToolContext): Promise<HostToolResult>;
}

/**
 * What the product layer adds to the owner's push and pull request (`sessions/actions/`).
 * One extension may provide it. Absent: every card is a plain card.
 */
export interface PullRequestProposals {
  /**
   * Throws an `EngineError("refused")` when this chat's work does not go out on its own (a
   * stacked child its lead merged). Called before anything else is read.
   */
  refuse(space: SpaceRef, session: Session): Promise<void>;
  /** The owner's "Open a pull request" on a chat's main folder: made or re-pinned as a proposal. */
  propose(
    space: SpaceRef,
    input: {
      sourceThreadId: string;
      sessionId: string;
      title?: string;
      body?: string;
      commitUnsaved: false;
      by: { kind: "owner"; userId: string };
    },
  ): Promise<ProposedPullRequest>;
  /** The owner approved a card bound to a proposal, as it showed these values. */
  approveFromCard(
    space: SpaceRef,
    proposalId: string,
    seen: { userId: string; tipSha: string; title: string; body: string; textVersion?: string },
  ): Promise<"publishing" | "waiting_parent" | "changed" | "rejected">;
}

/** What the card needs of a proposal. `ProposalView` has every field. */
export interface ProposedPullRequest {
  id: string;
  remoteBranch: string | null;
  tipSha: string;
  baseBranch: string;
  baseKind: "folder" | "stack";
  title: string;
  body: string;
  textVersion: string;
}

export interface EngineExtension {
  name: string;
  hostTools?: HostTool[];
  /** Pull request proposals for the owner's cards. At most one extension provides this. */
  pullRequests?: PullRequestProposals;
  /**
   * Called by `engine.openSpace(space)` before the engine's own recovery, so an extension can
   * close what a restart left half-written in the logs of interrupted runs (after that, nothing
   * can be appended to them). Must be idempotent: a host may still call it itself first. A throw
   * is logged and does not stop the space from opening.
   */
  recoverSpace?(space: SpaceRef): Promise<unknown>;
  /**
   * A run is ending with this state. Awaited (bounded by the engine) before the run's commits are
   * folded and its report is written.
   */
  onRunEnding?(
    scope: RunScope,
    end: { state: RunState; endReason: EndReason | null },
  ): Promise<void>;
  /**
   * Asked once for every run, before its row is created. The first extension that returns a plan
   * wins. A throw is logged and counts as null.
   */
  planRun?(
    space: SpaceRef,
    input: { session: Session; agent: Agent; origin: Origin },
  ): Promise<ExtensionRunPlan | null> | ExtensionRunPlan | null;
  /**
   * Text added to the end of a run's instructions. Asked once per run, when its request is built,
   * with the run's scope. Null or "" adds nothing. A throw is logged and adds nothing.
   */
  guide?(scope: RunScope): Promise<string | null> | string | null;
  /** Called at the end of `engine.openSpace`, after the engine's own recovery of that space. */
  spaceOpened?(space: SpaceRef): Promise<void>;
  /**
   * The owner deletes a chat whose agent was deleted (`threads.delete`): close what hangs on it
   * that its agent can no longer close (orchestration stops and drops its open children). Awaited
   * before the delete, outside the chat's lock. A throw refuses the delete.
   */
  orphanChatDeleting?(
    space: SpaceRef,
    threadId: string,
    o: { by: { userId: string } },
  ): Promise<void>;
}

/** The extensions registered with one engine. */
export class Extensions {
  private readonly list: EngineExtension[] = [];

  register(ext: EngineExtension): void {
    if (this.list.some((e) => e.name === ext.name))
      throw new Error(`engine extension "${ext.name}" is already registered`);
    const taken = new Set(this.hostTools().map((t) => t.name));
    for (const tool of ext.hostTools ?? []) {
      if (taken.has(tool.name) || RESERVED_TOOL_NAMES.includes(tool.name))
        throw new Error(`host tool "${tool.name}" is already registered`);
    }
    const provider = this.list.find((e) => e.pullRequests);
    if (ext.pullRequests && provider)
      throw new Error(`pull request proposals are already provided by "${provider.name}"`);
    this.list.push(ext);
  }

  all(): readonly EngineExtension[] {
    return this.list;
  }

  hostTools(): HostTool[] {
    return this.list.flatMap((e) => e.hostTools ?? []);
  }

  hostTool(name: string): HostTool | undefined {
    return this.hostTools().find((t) => t.name === name);
  }

  /** The registered provider of pull request proposals, or null. */
  pullRequests(): PullRequestProposals | null {
    return this.list.find((e) => e.pullRequests)?.pullRequests ?? null;
  }
}

/** Served by the proxy itself. No plugin or extension can take these names. */
export const RESERVED_TOOL_NAMES: readonly string[] = ["wait", "permission"];
