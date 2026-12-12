// The one review queue's entry (design 2.9): everything that waits on the owner, one shape for
// every kind. The fields of the shared `QueueEntryDto`, with `Date` where the DTO has an ISO
// string; `QUEUE_*` here equal the ones in `packages/shared/src/review.ts`.
import type { SpaceRef } from "@polvo/kernel";

export const QUEUE_KINDS = [
  "approval",
  "merge",
  "ready_child",
  "child_pr",
  "proposal",
  "change",
  "pr_tick",
  "github",
] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];

export const QUEUE_FROM_KINDS = ["chat", "routine", "child", "automation"] as const;
export type QueueFromKind = (typeof QUEUE_FROM_KINDS)[number];

/** What the owner can do. `open` follows `link` and decides nothing. */
export const QUEUE_ACTIONS = [
  "approve",
  "deny",
  "reject",
  "send_back",
  "merge",
  "close",
  "done",
  "retry",
  "answer",
  "dismiss",
  "open",
] as const;
export type QueueAction = (typeof QUEUE_ACTIONS)[number];

/** `waiting`: on the owner. `in_progress`: decided and being carried out (an approved merge). */
export const QUEUE_STATES = ["waiting", "in_progress"] as const;
export type QueueState = (typeof QUEUE_STATES)[number];

export interface QueueFrom {
  kind: QueueFromKind;
  threadId: string | null;
  agentId: string | null;
  /** The chat's title, or the automation's name. */
  label: string;
}

export interface QueueEntry {
  /** `${kind}:${sourceId}`. */
  id: string;
  kind: QueueKind;
  /** What the kind's decision route takes: the approval, review item, child or proposal id. */
  sourceId: string;
  title: string;
  from: QueueFrom;
  /** One sentence: what yes does. */
  asks: string;
  details: { label: string; value: string }[];
  /** Empty when there is nothing to decide now. */
  actions: QueueAction[];
  /** An app path: the chat, the lead's chat, or the automation run. */
  link: string;
  /**
   * A page outside the app the entry opens: a `github` entry's thread, fix pull request or pull
   * request. Absent for every other kind.
   */
  url?: string;
  /** A `github` question: its text, its options and the one polvo would pick. Absent otherwise. */
  question?: { text: string; options: string[]; recommended: string | null };
  /**
   * A `github` entry with the `retry` action: the pull request to run again, and the automation
   * whose run stopped when the ledger knows it. Absent otherwise.
   */
  retry?: { owner: string; repo: string; number: number; automationId?: string };
  /** A `github` entry whose review today's cap for its repo held back: tried again from `until`. */
  dailyCap?: { until: Date };
  /** A run or an automation step is held until the owner answers. */
  blocking: boolean;
  /** Its run failed, or its copy could not be read. */
  problem: string | null;
  since: Date;
  expiresAt: Date | null;
  state: QueueState;
}

/**
 * One source of entries. The queue asks every source and orders what they give; a new kind of
 * thing that waits on the owner is a new source, nothing else changes. A source only reads.
 */
export interface QueueSource {
  /** For logs and tests: "approvals", "review items", "children". */
  name: string;
  entries(space: SpaceRef): Promise<QueueEntry[]>;
}
