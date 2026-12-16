import { MAX_ATTACHMENT_BYTES, type AttachmentPreview } from "@polvo/base";
import { z } from "zod";

import { isoDate } from "./common.js";
import {
  APPROVAL_STATUSES,
  END_REASONS,
  RUN_STATES,
  type RunEvent,
} from "./run-events.js";

/**
 * PROVISIONAL (frozen at `contract-freeze`). Replaces ref-a's chats.
 *
 * A session is the engine's unit: one harness conversation with one agent in one workspace. Its
 * harness and model are pinned at the first prompt (by the owner or the router) and never change.
 * It works on its own worktree branch `agent/<slug>`. Each prompt starts a run (see run-events.ts).
 *
 * The product's unit is the thread (threads.ts): a session is one *segment* of a thread. The web
 * app talks to `/threads`; `/sessions` stays for the engine and for delegated work.
 */

export const runStateSchema = z.enum(RUN_STATES);
export const endReasonSchema = z.enum(END_REASONS);

export const SESSION_STATUSES = [
  "idle",
  "running",
  "awaiting_approval",
  "error",
  "archived",
] as const;
export const sessionStatus = z.enum(SESSION_STATUSES);
export type SessionStatus = z.infer<typeof sessionStatus>;

/** What happened to the worktree changes. */
export const SESSION_CHANGES = [
  "none",
  "uncommitted",
  "committed",
  "discarded",
  "pr_open",
] as const;
export const sessionChanges = z.enum(SESSION_CHANGES);
export type SessionChanges = z.infer<typeof sessionChanges>;

export const sessionSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  agentId: z.uuid(),
  /** Null = per-space scratch directory, no git actions. */
  workspaceId: z.uuid().nullable(),
  /** Harness plugin id (`claude`, `cursor`). Pinned. */
  harness: z.string(),
  /** Model id within the harness. Pinned. */
  model: z.string(),
  /** Who picked harness + model. */
  pickedBy: z.enum(["owner", "router", "agent"]),
  /** `agent/<slug>`; null without a workspace. */
  branch: z.string().nullable(),
  status: sessionStatus,
  changes: sessionChanges,
  /** Set once a PR was opened. */
  prUrl: z.string().nullable(),
  /**
   * The workspace has a remote the app may push to and the session still has its checkout to push
   * from, so "Open a pull request" can be offered. False for a merged child: its copy is gone.
   */
  canOpenPr: z.boolean(),
  /**
   * The session's checkouts of its agent's extra folders, beside the default one (`workspaceId`).
   * Session actions take `workspaceId` to act on one of them. Absent = none.
   */
  folders: z
    .array(
      z.object({
        workspaceId: z.uuid(),
        name: z.string(),
        branch: z.string(),
        changes: sessionChanges,
        prUrl: z.string().nullable(),
      }),
    )
    .optional(),
  /** Parent session when this one was started by a delegation. */
  parentSessionId: z.uuid().nullable(),
  /** The thread this session is a segment of. Null for delegated work (see `parentSessionId`). */
  threadId: z.uuid().nullable(),
  /** Position in the thread: 0 for the first segment, +1 on every `/new` or `/clear`. */
  segmentIndex: z.number().int().nonnegative(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type SessionDto = z.infer<typeof sessionSchema>;

export const sessionCreateInput = z.object({
  agentId: z.uuid(),
  /** Omitted → the agent's default workspace. Null → scratch. */
  workspaceId: z.uuid().nullable().optional(),
  /** Omitted → the router picks from the first prompt. */
  harness: z.string().min(1).max(64).optional(),
  model: z.string().min(1).max(200).optional(),
  title: z.string().trim().max(200).optional(),
});
export type SessionCreateInput = z.input<typeof sessionCreateInput>;

export const sessionPatchInput = z.object({
  title: z.string().trim().max(200).optional(),
  archived: z.boolean().optional(),
});
export type SessionPatchInput = z.input<typeof sessionPatchInput>;

/**
 * A file attached to a message (#718): any type, at most four per message and 50 MB each
 * (`MAX_ATTACHMENT_BYTES`). `mediaType` is the server's word, from the bytes and the name, never
 * the sender's; `preview` says how the app may show it (`attachmentPreviewOf`). `url` is served by
 * the host with `?space=`: a picture inline, anything else as a download. The agent gets the
 * original bytes by path.
 */
export { MAX_ATTACHMENT_BYTES };
/** The picture types shown inline, from their magic bytes. */
export const ATTACHMENT_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const ATTACHMENT_PREVIEWS = ["image", "html", "pdf", "text", "none"] as const satisfies readonly AttachmentPreview[];
export const MAX_ATTACHMENTS = 4;

export const attachmentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  mediaType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  url: z.string(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  preview: z.enum(ATTACHMENT_PREVIEWS),
});
export type AttachmentDto = z.infer<typeof attachmentSchema>;

/**
 * `POST /threads/:id/attachments` as the in-browser mock takes it: the file as a data URL in JSON.
 * The real API takes multipart (one file part) and refuses this. Only `uploadAttachment` in the
 * web client knows the difference.
 */
export const attachmentCreateInput = z.object({
  name: z.string().max(1000),
  dataUrl: z.string().startsWith("data:"),
});
export type AttachmentCreateInput = z.infer<typeof attachmentCreateInput>;

/** Who wrote a message. Agent output is not a message: it lives in the run event stream. */
export const MESSAGE_AUTHORS = ["owner", "agent", "automation", "system", "channel"] as const;

/**
 * Something said by anyone but the agent itself. `agent` as author means another agent wrote it:
 * the task at the top of handed-off work.
 */
export const messageSchema = z.object({
  id: z.uuid(),
  sessionId: z.uuid(),
  author: z.enum(MESSAGE_AUTHORS),
  /**
   * `queued`: sent while the agent was busy. It waits its turn and starts a run when the current
   * one ends; until then it can be removed.
   */
  status: z.enum(["sent", "queued"]),
  /** The run this prompt started. Null while queued. */
  runId: z.uuid().nullable(),
  text: z.string(),
  attachments: z.array(attachmentSchema),
  createdAt: isoDate,
});
export type MessageDto = z.infer<typeof messageSchema>;

/**
 * What happens to work nobody kept or discarded when a conversation ends (`/new`, `/clear`, or a
 * program or workspace change): keep it in the project's history, throw it away, or take it along
 * into the next conversation. The engine's `WorkDecision`.
 */
export const WORK_DECISIONS = ["commit", "discard", "carry"] as const;
export const workDecision = z.enum(WORK_DECISIONS);
export type WorkDecision = z.infer<typeof workDecision>;

/** The owner's answer to "unsaved work", sent again with the call that was refused. */
export const workAnswer = {
  decision: workDecision.optional(),
  /** With `decision: "commit"`. Omitted: a message the app writes. */
  commitMessage: z.string().trim().min(1).max(2000).optional(),
};

/** A branch of a repository the owner picks as a folder's target. Never an agent's own branch. */
export const branchName = z
  .string()
  .min(1)
  .max(200)
  .refine((b) => !b.startsWith("agent/"), "Pick a branch of the repository");

/** One main folder plus Sandcrab's budget of four extra folders. */
export const MAX_PICKED_FOLDERS = 5;

/** One folder of a chat's pick. */
export const workspaceFolderPick = z.object({
  workspaceId: z.uuid(),
  /** Null or absent: the folder's default base. Git folders only. */
  baseBranch: branchName.nullable().optional(),
});
export type WorkspaceFolderPick = z.infer<typeof workspaceFolderPick>;

/** Ordered: `[0]` is where the agent works (its cwd). `[]`: just chat, no folder. */
export const pickedFolders = z
  .array(workspaceFolderPick)
  .max(MAX_PICKED_FOLDERS)
  .refine((fs) => new Set(fs.map((f) => f.workspaceId)).size === fs.length, "A folder appears twice");

/**
 * What the composer sends with a message (`messageCreateInput.workspace`): what the chat thinks
 * with and where it works, from this message on. Every field optional: absent = unchanged. With
 * unsaved work in the way, the same 409 as `PATCH /threads/:id`; the answer rides here too.
 */
export const workspacePick = z
  .object({
    harness: z.string().min(1).max(64),
    model: z.string().min(1).max(200),
    folders: pickedFolders,
  })
  .partial()
  .extend(workAnswer);
export type WorkspacePick = z.infer<typeof workspacePick>;

/** `GET /api/workspaces/:id/branches?q=&limit=`: a folder's branches, newest commit first. */
export const workspaceBranchesSchema = z.object({
  defaultBranch: z.string().nullable(),
  items: z.array(
    z.object({ name: z.string(), sha: z.string(), committedAt: z.string().nullable() }),
  ),
  /** When the folder last fetched its remote; `?refresh=true` asks for a fetch first. */
  fetchedAt: z.string().nullable(),
});
export type WorkspaceBranchesDto = z.infer<typeof workspaceBranchesSchema>;

export const messageCreateInput = z
  .object({
    text: z.string().trim().max(20_000).default(""),
    /** Ids from `POST /threads/:id/attachments`. */
    attachmentIds: z.array(z.uuid()).max(MAX_ATTACHMENTS).default([]),
    /** Client timezone, so the agent reads "today" in local time. */
    timezone: z.string().max(64).optional(),
    /** The composer's pick, applied before the message is stored; refused = not sent. */
    workspace: workspacePick.optional(),
  })
  .refine((v) => v.text !== "" || v.attachmentIds.length > 0, {
    message: "Write something or attach a picture",
  });
export type MessageCreateInput = z.input<typeof messageCreateInput>;

/**
 * What a run changed in its agent's memory folder (agent memory, phase 2): how many files, and
 * whether the owner undid it. `GET /api/runs/:id/memory` has the files and diffs.
 */
export const runMemorySchema = z.object({
  files: z.number().int().positive(),
  undone: z.boolean(),
});
export type RunMemoryDto = z.infer<typeof runMemorySchema>;

export const runSchema = z.object({
  id: z.uuid(),
  sessionId: z.uuid(),
  agentId: z.uuid(),
  status: runStateSchema,
  /** Why it ended, when it did not simply succeed (`user`: stopped, `budget`: hit a limit). */
  endReason: endReasonSchema.nullable(),
  /** What went wrong, in plain words. Never a stack trace or a host path. */
  error: z.string().nullable(),
  /** Last event seq; the transcript is complete up to here. */
  lastSeq: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative().nullable(),
  startedAt: isoDate.nullable(),
  finishedAt: isoDate.nullable(),
  createdAt: isoDate,
  /**
   * The run's memory change; null when it changed no memory (untrusted runs never do). The API
   * always sends it; optional only for payloads built before it existed.
   */
  memory: runMemorySchema.nullable().optional(),
});
export type RunDto = z.infer<typeof runSchema>;

/** `run` is null when the message was queued behind a run that is still going. */
export const messageCreateResult = z.object({
  message: messageSchema,
  run: runSchema.nullable(),
});
export type MessageCreateResult = z.infer<typeof messageCreateResult>;

/**
 * `GET /sessions/:id`: everything to draw the transcript. `events` holds every event of the
 * session's finished runs (replayed through the same reducer as the live view); the active run,
 * if any, is streamed from `/runs/:id/events`.
 */
export interface SessionDetail {
  session: SessionDto;
  messages: MessageDto[];
  runs: RunDto[];
  events: RunEvent[];
  activeRun: RunDto | null;
}

/* ---- approvals: a resource of their own, because not every approval has a run ---- */

/** What is being asked: a tool call of a run, or an action the owner started (a pull request). */
export const APPROVAL_KINDS = ["tool", "pull_request"] as const;

export const approvalSchema = z.object({
  id: z.uuid(),
  kind: z.enum(APPROVAL_KINDS),
  status: z.enum(APPROVAL_STATUSES),
  /** Short name of the action: "Run a command", "Open a pull request". */
  action: z.string(),
  /** One sentence: exactly what will happen. */
  summary: z.string(),
  /** The exact target: command, branch, address. Approve does precisely this. */
  details: z.array(z.object({ label: z.string(), value: z.string() })),
  /** The run that waits on it. Null for an action the owner started. */
  runId: z.uuid().nullable(),
  sessionId: z.uuid().nullable(),
  threadId: z.uuid().nullable(),
  requestedAt: isoDate,
  /** After this, nobody answered: the agent is told no. */
  expiresAt: isoDate,
  decidedAt: isoDate.nullable(),
});
export type ApprovalDto = z.infer<typeof approvalSchema>;

/**
 * "Always allow": approving also lets this agent (or anything in this workspace) do the same
 * thing again without asking. Only with `decision: "approve"`; the engine's `RememberChoice`.
 */
export const APPROVAL_REMEMBER_SCOPES = ["agent", "workspace"] as const;
export const approvalRemember = z.object({ scope: z.enum(APPROVAL_REMEMBER_SCOPES) });
export type ApprovalRemember = z.infer<typeof approvalRemember>;

/**
 * `POST /approvals/:id/decision`. The first decision wins; a second one answers 409 `conflict`
 * with `details: { status }`, the answer that was stored (an expired approval says `expired`).
 */
export const approvalDecisionInput = z.object({
  decision: z.enum(["approve", "deny"]),
  remember: approvalRemember.optional(),
});
export type ApprovalDecisionInput = z.infer<typeof approvalDecisionInput>;

/** 409 details of a second answer to the same approval. */
export const approvalDecidedDetails = z.object({ status: z.enum(APPROVAL_STATUSES) });
export type ApprovalDecidedDetails = z.infer<typeof approvalDecidedDetails>;

/* ---- session actions: diff, commit, discard, open PR ---- */

export const diffFileSchema = z.object({
  path: z.string(),
  status: z.enum(["added", "modified", "deleted", "renamed"]),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  /** A private file (keys, `.env`): listed, never shown, never committed. `patch` is empty. */
  hidden: z.boolean(),
  /** Unified diff for this file. */
  patch: z.string(),
});
export type DiffFile = z.infer<typeof diffFileSchema>;

export const sessionDiffSchema = z.object({
  sessionId: z.uuid(),
  /** The folder this diff is about: null = the default one. */
  workspaceId: z.uuid().nullable().optional(),
  branch: z.string(),
  base: z.string(),
  files: z.array(diffFileSchema),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type SessionDiff = z.infer<typeof sessionDiffSchema>;

/** `GET /sessions/:id/freshness`: each git folder of the chat against its base, fetched at most once a minute. */
export const folderFreshnessSchema = z.object({
  workspaceId: z.uuid(),
  name: z.string(),
  baseBranch: z.string(),
  /** Commits the base gained since this chat's copy was made or synced. Null: could not tell. */
  behind: z.number().int().nonnegative().nullable(),
  /** Commits the chat's branch holds that the base does not have. Null or absent: could not tell. */
  ahead: z.number().int().nonnegative().nullable().optional(),
});
export type FolderFreshness = z.infer<typeof folderFreshnessSchema>;
export const sessionFreshnessSchema = z.object({ items: z.array(folderFreshnessSchema) });
export type SessionFreshness = z.infer<typeof sessionFreshnessSchema>;

/** `POST /sessions/:id/sync`: fetch the base and move a clean copy to it. Absent: the default folder. */
export const sessionSyncInput = z.object({ workspaceId: z.uuid().optional() });
export type SessionSyncInput = z.infer<typeof sessionSyncInput>;
/**
 * `synced` / `current`: up to date. `merged`: the copy had kept changes not sent yet, and the base
 * was merged into them (a merge commit); they stay kept. `conflicts`: that merge would conflict in
 * `conflicts` (paths), so nothing moved. `unsaved`: changes nobody kept or discarded. `diverged`:
 * the base was rewritten. Nothing moves in those three. Kept changes that already landed in the
 * base (their pull request was merged) sync like a clean copy. `kept_changes`: kept changes the
 * sync could not merge (no longer answered by the app; kept for older clients). `fetchError`:
 * fetching the base failed (a short reason), so the result is against what Polvo already had.
 */
export const sessionSyncResultSchema = z.object({
  status: z.enum(["synced", "current", "unsaved", "kept_changes", "conflicts", "diverged"]),
  behind: z.number().int().nonnegative().nullable(),
  merged: z.boolean().optional(),
  conflicts: z.array(z.string()).optional(),
  fetchError: z.string().optional(),
});
export type SessionSyncResult = z.infer<typeof sessionSyncResultSchema>;

/** Which folder a session action is about: absent = the default one (the session's `workspaceId`). */
const folderField = { workspaceId: z.uuid().optional() };

/**
 * `POST /sessions/:id/commit`. `message` is only what the owner typed (`/commit <note>`). Absent:
 * the server writes it, a Conventional Commit by the chat's agent for reviewers, or a plain one
 * from the changed files. Never the agent's chat reply.
 */
export const commitInput = z.object({
  message: z.string().trim().min(1).max(2000).optional(),
  ...folderField,
});

/**
 * `POST /sessions/:id/discard`. Discarding also drops commits made in the app; then the first call
 * answers 409 with `details.reason = "needs_confirm"` and the screen repeats it with `confirm`.
 */
export const discardInput = z
  .object({ confirm: z.boolean().optional(), ...folderField })
  .optional();
export type DiscardInput = z.input<typeof discardInput>;
export type CommitInput = z.infer<typeof commitInput>;

export const commitResult = z.object({
  session: sessionSchema,
  commit: z.object({ sha: z.string(), message: z.string() }),
  /** Private files that were left out of the commit. */
  skipped: z.array(z.string()),
});
export type CommitResult = z.infer<typeof commitResult>;

/**
 * `POST /sessions/:id/pr`. Title and body are optional: absent, the server asks the chat's agent
 * for a writeup (title, a `polvo/<slug>` branch, a body with what and why, the checks done and
 * technical context) and shows it on the approval card.
 */
export const pullRequestInput = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  body: z.string().max(20_000).optional(),
  ...folderField,
});
export type PullRequestInput = z.infer<typeof pullRequestInput>;

/**
 * `POST /sessions/:id/pr` does not act: pushing is outward, so it answers with a pending approval
 * (kind `pull_request`). The pull request opens when the owner approves it; the session then
 * reads `changes: "pr_open"` and carries `prUrl`.
 */
export type PullRequestResult = ApprovalDto;
