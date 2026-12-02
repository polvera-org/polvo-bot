// Small types shared by the contracts (architecture 11.5). Types only; no behaviour.
import type { PluginOp } from "./guard.js";
import type { PluginHealth } from "./plugin.js";
import type { Origin } from "./services.js";

/** Structured logger. pino satisfies it; `createMemoryLogger` in `@polvo/kernel/testing` records it. */
export interface Logger {
  debug(o: object | string, msg?: string): void;
  info: Logger["debug"];
  warn: Logger["debug"];
  error: Logger["debug"];
  child(bindings: object): Logger;
}

/** Who wrote a message or did an audited action. */
export type Author =
  | { kind: "owner"; userId: string }
  | { kind: "automation"; automationId: string }
  | { kind: "channel"; channelId: string; name?: string }
  | { kind: "system" }
  /** An agent speaking on its own (a routine's digest, a helper's report), not a run's output. */
  | { kind: "agent"; agentId: string };

export const CREDENTIAL_TYPES = ["api_key", "bearer", "basic", "token", "ssh_key"] as const;
export type CredentialType = (typeof CREDENTIAL_TYPES)[number];

export const APPROVAL_STATUSES = ["pending", "approved", "denied", "expired", "cancelled"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** What a caller hands to `Approvals.request`. The row stores `binding`; execution acts on it and nothing else. */
export interface ApprovalDraft {
  origin: Origin | { kind: "session_action"; sessionId: string; action: "pr" | "discard" };
  tool?: string;
  toolCallId?: string;
  sessionId?: string;
  agentId?: string;
  /** Short verb phrase for the card title: "Publish page", "Post to #launch". */
  action: string;
  summary: string;
  details?: { label: string; value: string }[];
  /** What will be done, exactly. JSON-serialisable. */
  binding: unknown;
  expiresInMs: number;
}

export interface Approval extends Omit<ApprovalDraft, "expiresInMs"> {
  id: string;
  status: ApprovalStatus;
  decidedBy?: string;
  decidedVia?: "app" | "channel";
  decidedAt?: string;
  /** Set when the approved action was executed. An approval is used at most once. */
  consumedAt?: string;
  expiresAt: string;
  createdAt: string;
  /** The run that asked, when an agent's run asked: that run finishes it, nobody else. */
  runId?: string | null;
  /**
   * The root of the run that asked: the run itself when nobody delegated to it, else the run at
   * the top of its delegation chain (a voice call's hand-off for its delegates). Read-only.
   */
  rootRunId?: string | null;
}

export interface PluginStatus {
  pluginId: string;
  enabled: boolean;
  /** Set when `enable` (or `load`) threw. `enabled` stays true so the next boot or settings save retries. */
  error?: string;
  /** The last result of `kernel.health(spaceId, pluginId)`. Absent until health was checked once. */
  health?: PluginHealth;
  /** Automation ids that use this plugin's nodes. The kernel always returns []; `apps/api` fills it in. */
  requiredBy: string[];
  /**
   * `off`: not enabled. `error`: enabled but not running (`error` is set, or health is
   * `unavailable`). `degraded`: running with degraded health. `ok`: otherwise.
   */
  state: "off" | "ok" | "degraded" | "error";
  /** Recent failures of calls into the plugin (the failure ledger). Absent until there is one. */
  failures?: {
    count: number;
    windowMs: number;
    lastError: string;
    lastOp: PluginOp;
    lastAt: string;
    degradedSince: string | null;
  };
  /** The plugin's kernel jobs in this space. */
  jobs?: { id: string; lastOkAt: string | null; lastError: string | null; nextAt: string | null }[];
}

/** Also exported by `packages/workspaces`. */
export interface DiffStat {
  files: number;
  additions: number;
  deletions: number;
}
