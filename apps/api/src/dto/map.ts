// Row -> DTO mappers. Pure functions over what the packages return; the contract tests parse every
// result with shared's zod schemas, so a drift here fails a test instead of reaching the web app.
import { attachmentPreviewOf, isRecord } from "@polvo/base";
import { sha256Hex } from "@polvo/base/node";
import { isPolvoBranch } from "@polvo/engine";
import type { ApprovalView, HarnessInstallStatus, LoginStatus } from "@polvo/engine";
import type {
  Agent,
  CredentialMeta,
  Message,
  Run,
  RunEgress,
  Session,
  SessionWork,
  SessionWorkspace,
  SpaceEgressRow,
  Skill,
  SkillFile,
  Space,
  SpaceSettings,
  Thread,
  Workspace,
} from "@polvo/db";
import type {
  AgentDtoOutput,
  ApprovalDto,
  AttachmentDto,
  CredentialDto,
  HarnessInstallDto,
  HarnessSignInDto,
  MessageDto,
  RunDto,
  RunEgressDto,
  SessionDto,
  SessionWorkDto,
  SpaceEgressDto,
  SkillDto,
  SpaceDto,
  SpaceSettingsDtoOutput,
  ThreadDto,
  ThreadDtoOutput,
  ThreadSegment,
  WorkspaceDtoOutput,
} from "@polvo/shared";
import { credentialProxyConfigSchema, traitsInInstructions } from "@polvo/shared";
import type { CredentialProxyConfig } from "@polvo/shared";

export const iso = (d: Date): string => d.toISOString();
export const isoOrNull = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
export const usd = (microusd: number): number => microusd / 1_000_000;
export const usdOrNull = (microusd: number | null | undefined): number | null =>
  microusd === null || microusd === undefined ? null : usd(microusd);
export const microusd = (dollars: number): number => Math.round(dollars * 1_000_000);
export const microusdOrNull = (dollars: number | null | undefined): number | null =>
  dollars === null || dollars === undefined ? null : microusd(dollars);

/** A short, stable id for a space, shown in the switcher. */
export const shortIdOf = (id: string): string => id.replace(/-/g, "").slice(0, 8);

export function spaceDto(s: Space, role: "owner" | "member" = "owner"): SpaceDto {
  return {
    id: s.id,
    name: s.name,
    slug: s.slug,
    shortId: shortIdOf(s.id),
    role,
    timeZone: s.timezone,
    createdAt: iso(s.createdAt),
  };
}

/** `problem`: why its last prepare failed, in the screen's words (settings `problemOf`); null when fine. */
export function workspaceDto(w: Workspace, problem: WorkspaceDtoOutput["problem"] = null): WorkspaceDtoOutput {
  return {
    id: w.id,
    name: w.name,
    source:
      w.sourceKind === "clone"
        ? { kind: "clone", url: w.cloneUrl ?? "" }
        : { kind: "path", path: w.sourcePath ?? "" },
    defaultBranch: w.baseBranch ?? "main",
    status: w.status === "ready" || w.status === "cloning" || w.status === "error" ? w.status : "error",
    problem,
    managedBy: w.managedByPlugin ?? null,
    signedIn: w.cloneCredentialId !== null,
    checkCommand: w.checkCommand ?? null,
    openPrsUnasked: w.openPrsUnasked,
    createdAt: iso(w.createdAt),
    updatedAt: iso(w.updatedAt),
  };
}

/**
 * A credential's proxy settings (`config.proxy`, #330). A stored value the schema does not take (an
 * older or hand-edited row) reads as none, which is what the proxy will do with it too.
 */
export function credentialProxyOf(c: Pick<CredentialMeta, "config">): CredentialProxyConfig | null {
  const raw = isRecord(c.config) ? c.config.proxy : undefined;
  const parsed = credentialProxyConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Shared's credential types are a subset of the store's; `token` is shown as `oauth`. */
export function credentialDto(c: CredentialMeta): CredentialDto {
  const type =
    c.type === "api_key" || c.type === "bearer" || c.type === "basic"
      ? c.type
      : c.type === "token"
        ? "oauth"
        : "api_key";
  return {
    id: c.id,
    name: c.label,
    type,
    allowedHosts: c.allowedHosts ?? [],
    pluginId: c.pluginId,
    proxy: credentialProxyOf(c),
    lastUsedAt: isoOrNull(c.lastUsedAt),
    createdAt: iso(c.createdAt),
    updatedAt: iso(c.updatedAt),
  };
}

/** Where an installed copy stands against its catalog entry. */
export interface SourceFacts {
  /** The catalog has a newer version. */
  updateAvailable: boolean;
}

const edited = (row: { sourceHash: string | null; contentHash: string | null }): boolean =>
  row.sourceHash !== null && row.contentHash !== null && row.sourceHash !== row.contentHash;

/**
 * The seed an agent is drawn from, as every DTO sends it: its own, else (none, or blank) its slug.
 * One rule for chat, calls, the profile and the market, so one agent is one face (#329).
 */
export const agentSeedOf = (a: Pick<Agent, "avatarSeed" | "slug">): string => a.avatarSeed?.trim() || a.slug;

export function agentDto(
  a: Agent,
  grants: { skillIds: string[]; credentialIds: string[]; traits?: string[]; extraWorkspaceIds?: string[] },
  source: SourceFacts = { updateAvailable: false },
): AgentDtoOutput {
  const bundled = a.sourcePlugin !== null;
  const isEdited = bundled && edited(a);
  return {
    id: a.id,
    name: a.name,
    slug: a.slug,
    job: a.description,
    instructions: a.instructions,
    harness: a.harness,
    model: a.model,
    defaultWorkspaceId: a.defaultWorkspaceId,
    // Every folder it may use, the default first (extras without a default are not written).
    workspaceIds: [
      ...(a.defaultWorkspaceId ? [a.defaultWorkspaceId] : []),
      ...(grants.extraWorkspaceIds ?? []).filter((id) => id !== a.defaultWorkspaceId),
    ],
    allowedTools: a.allowedTools,
    skills: grants.skillIds,
    // The seed every view draws it from: one saved before seeds defaulted to the slug has none.
    avatarSeed: agentSeedOf(a),
    directChat: a.directChat,
    // Stored as the style block in the instructions (shared `agentStyle.ts`), read back from it.
    traits: grants.traits ?? traitsInInstructions(a.instructions),
    credentialIds: grants.credentialIds,
    perRunLimitUsd: usdOrNull(a.runCapMicrousd),
    weeklyLimitUsd: usdOrNull(a.weekCapMicrousd),
    canLead: a.canLead,
    autonomy: a.autonomy,
    canReadDiagnostics: a.canReadDiagnostics,
    characterStyle: a.characterStyle,
    characterLook: a.characterLook,
    voiceId: a.voiceId,
    compactAtPct: a.compactAtPct,
    isBundled: bundled,
    bundledVersion: a.sourceVersion,
    updateAvailable: bundled && !isEdited && source.updateAvailable,
    editedSinceInstall: isEdited,
    createdByKind: "user",
    createdById: "owner",
    createdAt: iso(a.createdAt),
    updatedAt: iso(a.updatedAt),
  };
}

/** A skill's support files as responses list them: path and UTF-8 size, never the content. */
const skillFilesInfo = (files: Skill["files"]): SkillDto["files"] =>
  Array.isArray(files)
    ? (files as SkillFile[]).map((f) => ({ path: f.path, bytes: Buffer.byteLength(f.content, "utf8") }))
    : [];

export function skillDto(s: Skill): SkillDto {
  const bundled = s.sourcePlugin !== null;
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    body: s.body,
    files: skillFilesInfo(s.files),
    isBundled: bundled,
    bundledVersion: s.sourceVersion,
    editedSinceInstall: bundled && edited(s),
    createdByKind: "user",
    createdById: "owner",
    createdAt: iso(s.createdAt),
    updatedAt: iso(s.updatedAt),
  };
}

/** `sha-256` of a JSON value with sorted keys: the same shape `contentHash` in the kernel uses. */
export function stableHash(value: unknown): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v as Record<string, unknown>)
              .sort()
              .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
          )
        : v;
  return sha256Hex(JSON.stringify(sort(value)));
}

// ── Runs, messages, sessions, threads ──────────────────────────────────────

export function runDto(r: Run): RunDto {
  return {
    id: r.id,
    sessionId: r.sessionId,
    agentId: r.agentId,
    status: r.status as RunDto["status"],
    endReason: (r.endReason as RunDto["endReason"]) ?? null,
    error: r.errorMessage,
    lastSeq: r.lastSeq,
    costUsd: usd(r.costMicrousd + r.toolCostMicrousd + r.delegatedCostMicrousd),
    startedAt: isoOrNull(r.startedAt),
    finishedAt: isoOrNull(r.finishedAt),
    createdAt: iso(r.createdAt),
    memory:
      r.memorySha && r.memoryFiles ? { files: r.memoryFiles, undone: r.memoryUndoSha !== null } : null,
  };
}

const ATTACHMENT_DIR_RE = /^\.polvo\/attachments\/([0-9a-f-]{36})\/([^/]+)$/;

/** Builds the URL the web app shows an attachment from (served by the threads routes). */
export type AttachmentUrl = (attachmentId: string) => string;

/**
 * A stored attachment as the DTO. An upload kept by the host (#718) is stored as `{ path, mime,
 * id, name, bytes }`; a picture from before as `{ path, mime }` (path relative to the checkout),
 * named by its file and of unknown size. Dimensions are unknown here: see `dto/pending.ts`.
 */
export function attachmentDto(stored: unknown, url: AttachmentUrl): AttachmentDto | null {
  if (!stored || typeof stored !== "object") return null;
  const { path, mime, id, name, bytes } = stored as { path?: unknown; mime?: unknown; id?: unknown; name?: unknown; bytes?: unknown };
  if (typeof path !== "string" || typeof mime !== "string") return null;
  const m = ATTACHMENT_DIR_RE.exec(path);
  if (!m) return null;
  const kept = typeof id === "string" && id === m[1];
  return {
    id: m[1]!,
    name: kept && typeof name === "string" ? name : m[2]!,
    mediaType: mime,
    sizeBytes: kept && typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : 0,
    url: url(m[1]!),
    width: null,
    height: null,
    preview: attachmentPreviewOf(mime),
  };
}

export function messageDto(m: Message, url: AttachmentUrl): MessageDto {
  const attachments = (Array.isArray(m.attachments) ? m.attachments : [])
    .map((a) => attachmentDto(a, url))
    .filter((a): a is AttachmentDto => a !== null);
  return {
    id: m.id,
    sessionId: m.sessionId,
    // The engine authors a handed-off task as "system" with the parent run as its ref; the
    // screens read it as the asking agent's words ("Lead asked").
    author: (m.authorKind === "system" && m.authorRef ? "agent" : m.authorKind) as MessageDto["author"],
    status: m.status === "queued" ? "queued" : "sent",
    runId: m.runId,
    text: m.text,
    attachments,
    createdAt: iso(m.createdAt),
  };
}

const pickedByDto = (p: string | null): "owner" | "router" | "agent" | null =>
  p === null ? null : p === "owner" ? "owner" : p === "agent_default" ? "agent" : "router";

export function sessionDto(
  s: Session,
  o: {
    workspace: Workspace | null;
    activeRun: Run | null;
    waiting: boolean;
    /** The session's checkouts of its agent's extra folders, with the folder's name. */
    folders?: { row: SessionWorkspace; name: string }[];
  },
): SessionDto {
  const status: SessionDto["status"] = s.archivedAt
    ? "archived"
    : o.waiting
      ? "awaiting_approval"
      : o.activeRun
        ? "running"
        : "idle";
  return {
    id: s.id,
    title: s.title,
    agentId: s.agentId ?? "00000000-0000-0000-0000-000000000000",
    workspaceId: s.workspaceId,
    harness: s.harness ?? "",
    model: s.model ?? "",
    pickedBy: pickedByDto(s.pickedBy) ?? "router",
    branch: s.branch,
    status,
    changes: s.changes as SessionDto["changes"],
    prUrl: s.prUrl,
    // A remote to push to, and a copy to push from: a merged child's copy and branch are gone.
    canOpenPr: Boolean(o.workspace?.remoteUrl ?? o.workspace?.cloneUrl) && s.checkoutPath !== null,
    ...(o.folders && o.folders.length > 0
      ? {
          folders: o.folders.map(({ row, name }) => ({
            workspaceId: row.workspaceId,
            name,
            branch: row.branch,
            changes: row.changes as SessionDto["changes"],
            prUrl: row.prUrl,
          })),
        }
      : {}),
    parentSessionId: s.parentSessionId,
    threadId: s.threadId,
    segmentIndex: s.segmentIndex ?? 0,
    createdAt: iso(s.createdAt),
    updatedAt: iso(s.updatedAt),
  };
}

const THREAD_STATE: Record<string, ThreadDto["state"]> = {
  idle: "idle",
  working: "working",
  compacting: "compacting",
  waiting: "waiting_approval",
  error: "error",
};

export interface ThreadFacts {
  thread: Thread;
  /** The thread's agent was deleted: readable, takes no messages. */
  agentDeleted?: boolean;
  /** The agent's or automation's name. */
  title: string;
  /** The open segment, or null before the first message. */
  segment: Session | null;
  /** Where a new segment would start when there is none (the agent's default). */
  defaultWorkspaceId: string | null;
  /** The agent's extra folders, in order (`workspaces` should hold them). */
  extraWorkspaceIds?: string[];
  workspaces: Map<string, Workspace>;
  /** Time of the newest owner message, to tell who wrote the preview line. */
  lastOwnerMessageAt: Date | null;
  /** When `/clear` last hid earlier messages (its segment's start); null if never. */
  clearedAt: Date | null;
  /** A child chat: its `children` row. */
  child?: { id: string; kind: NonNullable<ThreadDtoOutput["child"]>["kind"]; state: NonNullable<ThreadDtoOutput["child"]>["state"] } | null;
  /** A default chat: how many other chats the agent has (not archived, not children). */
  otherChats?: number;
  /** A lead chat with a child that is not closed: a live agent's chat cannot be deleted then. */
  openChildren?: boolean;
}

/** A chat that is not an agent's default one, with no title of its own yet. */
export const UNTITLED_CHAT = "New chat";

export function threadDto(f: ThreadFacts): ThreadDtoOutput {
  const { thread: t, segment: s } = f;
  const workspaceId = s ? s.workspaceId : f.defaultWorkspaceId;
  const segment: ThreadSegment = {
    index: s?.segmentIndex ?? Math.max(0, t.segmentCount - 1),
    sessionId: s?.id ?? null,
    harness: s?.harness ?? null,
    model: s?.model ?? null,
    pickedBy: pickedByDto(s?.pickedBy ?? null),
    workspaceId,
    workspaceName: workspaceId ? (f.workspaces.get(workspaceId)?.name ?? null) : null,
    branch: s?.branch ?? null,
  };
  // What the next run may also reach: the agent's live extra folders, not the default.
  const extraFolders = (f.extraWorkspaceIds ?? [])
    .filter((id) => id !== workspaceId)
    .map((id) => f.workspaces.get(id))
    .filter((w): w is Workspace => Boolean(w && !w.archivedAt))
    .map((w) => ({ workspaceId: w.id, name: w.name }));
  if (extraFolders.length > 0) segment.extraFolders = extraFolders;
  const from: "owner" | "agent" | "routine" =
    t.kind === "routine"
      ? "routine"
      : f.lastOwnerMessageAt && t.lastMessageAt && f.lastOwnerMessageAt.getTime() >= t.lastMessageAt.getTime()
        ? "owner"
        : "agent";
  return {
    id: t.id,
    kind: t.kind === "routine" ? "routine" : "agent",
    agentId: t.agentId,
    automationId: t.automationId,
    // A default chat (and a routine) is named after its agent (routine); another chat by its own title.
    title: t.kind === "agent" && !t.isDefault ? t.title || UNTITLED_CHAT : f.title || t.title,
    lastMessage:
      t.lastMessageAt && t.lastMessagePreview
        ? { text: t.lastMessagePreview, at: iso(t.lastMessageAt), from }
        : null,
    unreadCount: t.unreadCount,
    state: f.agentDeleted ? "idle" : (THREAD_STATE[t.state] ?? "idle"),
    ...(f.agentDeleted ? { agentDeleted: true } : {}),
    segment,
    clearedAt: t.clearedBefore !== null && f.clearedAt ? iso(f.clearedAt) : null,
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.lastActivityAt),
    isDefault: t.isDefault,
    origin: t.origin === "channel" || t.origin === "child" ? t.origin : "owner",
    parentThreadId: t.parentThreadId,
    archived: t.archivedAt !== null,
    child: f.child ?? null,
    lastOwnerAt: f.lastOwnerMessageAt ? iso(f.lastOwnerMessageAt) : null,
    otherChats: t.isDefault ? (f.otherChats ?? 0) : 0,
    canDelete: canDeleteThread(t, { agentDeleted: f.agentDeleted === true, openChildren: f.openChildren === true }),
  };
}

/**
 * Whether the owner may delete the chat; the engine checks it again (`threads.delete`). A live
 * agent's chat may not while it has open children (`lead_chat`). A deleted agent's chat may go
 * even when it is the main chat, a plugin kept it or it has open children (the delete drops them).
 */
export const canDeleteThread = (
  t: Pick<Thread, "kind" | "isDefault" | "protectedBy" | "origin" | "parentThreadId">,
  o: { agentDeleted?: boolean; openChildren?: boolean } = {},
): boolean =>
  t.kind === "agent" &&
  (o.agentDeleted === true || (!t.isDefault && t.protectedBy === null && o.openChildren !== true)) &&
  t.origin !== "child" &&
  t.parentThreadId === null;

/** `GET` and `PATCH /api/space/settings`: the space's time zone and its orchestration limits. */
export function spaceSettingsDto(
  timezone: string,
  s: SpaceSettings,
  mainAgentId: string | null,
): SpaceSettingsDtoOutput {
  return {
    timezone,
    mainAgentId,
    mergeMaxLines: s.mergeMaxLines,
    mergeMaxFiles: s.mergeMaxFiles,
    mergeMaxConflictFiles: s.mergeMaxConflictFiles,
    maxChildren: s.maxChildren,
    protectProduction: s.protectProduction,
  };
}

// ── Approvals ──────────────────────────────────────────────────────────────

export function approvalDto(a: ApprovalView): ApprovalDto {
  const kind: ApprovalDto["kind"] =
    a.origin.kind === "session_action" && a.origin.action === "pr"
      ? "pull_request"
      : "tool";
  return {
    id: a.id,
    kind,
    status: a.status,
    action: a.action,
    summary: a.summary,
    details: a.details ?? [],
    runId: a.runId,
    sessionId: a.sessionId ?? null,
    threadId: a.threadId,
    requestedAt: new Date(a.createdAt).toISOString(),
    expiresAt: new Date(a.expiresAt).toISOString(),
    decidedAt: a.decidedAt ? new Date(a.decidedAt).toISOString() : null,
  };
}

// ── Automation runs ────────────────────────────────────────────────────────

// Automation runs: `dto/automation.ts` (the automations domain).
export { automationRunDto, automationRunStatus } from "./automation.js";

/**
 * The installer's status of one harness CLI, without its host path. `missing`: the plugin's other
 * parts that are not at their pin (name and version), when it owns more than one.
 */
export function harnessInstallDto(pluginId: string, s: HarnessInstallStatus, missing: string[] = []): HarnessInstallDto {
  return {
    pluginId,
    name: s.name,
    managed: s.managed,
    pinned: s.pinned,
    installed: s.installed,
    state: s.state,
    phase: s.phase,
    receivedBytes: s.receivedBytes,
    totalBytes: s.totalBytes,
    error: s.error,
    ...(missing.length ? { missing } : {}),
  };
}

/**
 * A harness sign-in's status. The link and the one-time code are the ones the CLI printed, already
 * checked by the recipe. `slot` null with `signedIn`: a sign-in kept as a login file.
 */
export function harnessSignInDto(s: LoginStatus, slot: string | null, signedIn: boolean | null): HarnessSignInDto {
  return {
    pluginId: s.pluginId,
    name: s.name,
    available: s.available,
    reason: s.reason,
    installed: s.installed,
    slot,
    signedIn,
    session: s.session
      ? {
          id: s.session.id,
          state: s.session.state,
          url: s.session.url,
          code: s.session.code,
          paste: s.session.paste,
          expiresAt: s.session.expiresAt,
          error: s.session.error,
        }
      : null,
  };
}

/**
 * A chat folder's row of the Work strip (agent-computer design 8.5), as the work watcher last read
 * it from GitHub. `outsidePrefix`: pushed under a name other than Polvo's own `polvo/` (or `agent/`).
 */
export function sessionWorkDto(
  w: SessionWork,
  threadId: string,
  workspaceName: string | null,
): SessionWorkDto {
  return {
    sessionId: w.sessionId,
    threadId,
    workspaceId: w.workspaceId,
    workspaceName,
    remoteBranch: w.remoteBranch,
    remoteSha: w.remoteSha,
    tipSha: w.tipSha,
    unpushed: w.unpushed,
    outsidePrefix: w.remoteBranch !== null && !isPolvoBranch(w.remoteBranch),
    pr:
      w.prNumber !== null && w.prState !== null
        ? {
            number: w.prNumber,
            url: w.prUrl ?? "",
            state: w.prState as NonNullable<SessionWorkDto["pr"]>["state"],
            draft: w.prDraft,
            title: w.prTitle ?? "",
            base: w.prBase ?? "",
          }
        : null,
    checks: { state: w.checksState as SessionWorkDto["checks"]["state"], url: w.checksUrl },
    rewrittenAt: isoOrNull(w.rewrittenAt),
    seenAt: isoOrNull(w.seenAt),
  };
}

/** One host a run reached or was refused (design 10). Host names only. */
export function runEgressDto(e: RunEgress): RunEgressDto {
  return {
    host: e.host,
    port: e.port,
    allowed: e.allowed,
    reason: e.allowed ? null : (e.reason as RunEgressDto["reason"]),
    connects: e.connects,
    firstAt: iso(e.firstAt),
    lastAt: iso(e.lastAt),
  };
}

/** One host across the space's runs (Settings › Security). */
export function spaceEgressDto(e: SpaceEgressRow): SpaceEgressDto {
  return {
    host: e.host,
    port: e.port,
    allowed: e.allowed,
    reason: e.allowed ? null : e.reason,
    connects: e.connects,
    runs: e.runs,
    lastAt: iso(e.lastAt),
  };
}
