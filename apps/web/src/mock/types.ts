import type {
  AgentDto,
  CompactionNumbers,
  AutomationDto,
  AutomationRunDto,
  CredentialDto,
  DelegationEdgeDto,
  MessageDto,
  PageDetailDto,
  PluginState,
  RunDto,
  RunEvent,
  SessionDiff,
  SessionDto,
  SkillDto,
  SpaceDto,
  ThreadDividerReason,
  ThreadKind,
  ThreadOrigin,
  WorkspaceDto,
} from "@polvo/shared";

import type { Step } from "./player";

/** A row that belongs to one space. Handlers strip `spaceId` before answering. */
export type Scoped<T> = T & { spaceId: string };

export type SpaceRow = SpaceDto;
export type AgentRow = Scoped<AgentDto>;
export type SkillRow = Scoped<SkillDto>;
export type WorkspaceRow = Scoped<WorkspaceDto>;
/** Metadata only. The mock never receives, keeps or returns a secret value. */
export type CredentialRow = Scoped<CredentialDto>;
export type EdgeRow = Scoped<DelegationEdgeDto>;
export type AutomationRow = Scoped<AutomationDto>;
export type AutomationRunRow = Scoped<AutomationRunDto>;
export type PageRow = Scoped<PageDetailDto>;
export type SessionRow = Scoped<SessionDto>;
export type MessageRow = Scoped<MessageDto>;
export type RunRow = Scoped<RunDto>;
/**
 * One conversation: with an agent, or the place a routine posts its runs. Everything the chat
 * list shows (last line, unread, state) is worked out from sessions, runs and events on read.
 */
export type ThreadRow = {
  id: string;
  spaceId: string;
  kind: ThreadKind;
  agentId: string | null;
  automationId: string | null;
  /** Session behind the current segment; null until the segment's first prompt. */
  currentSessionId: string | null;
  /** Index of the current segment. */
  segmentIndex: number;
  /** First segment still shown; `/clear` moves it forward. */
  visibleFrom: number;
  /** When the owner last opened the thread. Anything that finished later is unread. */
  readAt: string;
  /** Dividers: a new conversation, a compacted context, a changed workspace. */
  marks: {
    id: string;
    at: string;
    segmentIndex: number;
    reason: ThreadDividerReason;
    /** `compact`: the counts and the fallback's note, as the real API says them. Absent: a legacy divider. */
    compaction?: CompactionNumbers;
    /** `handover`: what the chat continues on, as the real API says it. */
    handover?: { harness: string | null; model: string | null; workspaceName: string | null };
  }[];
  createdAt: string;
  // Many chats per agent (orchestration). Absent on rows saved before them: the agent's one
  // chat, which is its default.
  /** The agent's first chat. Absent means true. */
  isDefault?: boolean;
  /** A chat's own title; the default chat is titled with the agent's name. */
  title?: string | null;
  origin?: ThreadOrigin;
  /** The lead's chat, for a child chat. */
  parentThreadId?: string | null;
  archived?: boolean;
  /** Who keeps the chat from being deleted: a plugin id (Slack's direct message). Absent: nobody. */
  protectedBy?: string | null;
};
/** `id` is the space id. Spend is worked out from the runs; only the limits are stored. */
export type BudgetRow = {
  id: string;
  spaceId: string;
  monthlyLimitUsd: number | null;
  perRunLimitUsd: number | null;
};
/** `id` is `<runId>:<seq>`. */
export type EventRow = { id: string; spaceId: string; event: RunEvent };
/** `id` is the session id. */
export type DiffRow = Scoped<SessionDiff> & { id: string };
/** `id` is `<spaceId>:<pluginId>`. */
export type PluginStateRow = Scoped<PluginState> & { id: string };
/** `id` is `<spaceId>:<entryId>`. */
export type MarketInstallRow = {
  id: string;
  spaceId: string;
  entryId: string;
  installedId: string;
};
/** What is left to play of a scripted run; survives a reload so the run resumes. */
export type PlaybackRow = {
  id: string;
  spaceId: string;
  steps: Step[];
  awaiting: { approvalId: string; branch: { approve: Step[]; deny: Step[] } } | null;
};

/** Table names, one place so domains and fixtures agree. */
export const T = {
  spaces: "spaces",
  agents: "agents",
  skills: "skills",
  workspaces: "workspaces",
  credentials: "credentials",
  edges: "edges",
  automations: "automations",
  automationRuns: "automationRuns",
  pages: "pages",
  threads: "threads",
  sessions: "sessions",
  messages: "messages",
  runs: "runs",
  events: "events",
  diffs: "diffs",
  pluginStates: "pluginStates",
  marketInstalls: "marketInstalls",
  playback: "playback",
  budgets: "budgets",
  /** Ended voice calls (`domains/calls.ts`); the work started in one is a session under it. */
  calls: "calls",
  /** One row, `id: "install"`: whether setup ran and who is signed in. */
  install: "install",
} as const;

/** `signedIn` false = `/me` answers 401 until the owner signs in again. */
export type InstallRow = { id: "install"; setupDone: boolean; signedIn: boolean };

/** Drop the store-only `spaceId` before a row goes on the wire. */
export function strip<R extends { spaceId: string }>(row: R): Omit<R, "spaceId"> {
  const { spaceId: _drop, ...rest } = row;
  return rest;
}
