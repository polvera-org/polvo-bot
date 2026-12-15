import {
  LIVE_PROPOSAL_STATES,
  PROPOSAL_LIVE_PER_LEAD,
  proposalCreateInput,
  proposalDecisionInput,
  proposalPatchInput,
  proposalStackInput,
  type ProposalDecisionResult,
  type ProposalDiff,
  type ProposalDto,
  type ProposalOutcome,
  type ProposalState,
  type QueueEntryDto,
} from "@polvo/shared";

import { proposalReasonWords } from "../../lib/children";
import { HttpError, parse, route } from "../http";
import type { MockContext } from "../http";
import {
  strip,
  T,
  type AgentRow,
  type Scoped,
  type SessionRow,
  type ThreadRow,
  type WorkspaceRow,
} from "../types";
import { ORCH, type ChildRow } from "./orchestration";
import { getInSpace, inSpace } from "./util";

/**
 * Pull request proposals (pr-proposals design 2.2 to 2.4), for the mock: the API's proposal routes
 * (`apps/api/src/modules/proposals/`) were removed in #650, so these shapes stay until the web's
 * last readers go. A chat's branch, pinned at a commit, that became a pull request once the owner
 * approved it. The mock keeps the engine's state machine: approve
 * publishes (or waits for the proposal under it to be open), a publish turns `open` a moment
 * later, reject and withdraw block what sits on top.
 * Nothing is pushed anywhere: an opened pull request gets a made-up address on example.com's
 * GitHub stand-in.
 */

/** Table name (seeded in `fixtures/proposals.ts`). */
export const PROPOSALS = "proposals";
export type ProposalRow = Scoped<ProposalDto>;

/** How long a publish takes before its pull request is open (scaled by the server's pace). */
const PUBLISH_MS = 1500;

const LIVE: ReadonlySet<ProposalState> = new Set(LIVE_PROPOSAL_STATES);
const isLive = (p: Pick<ProposalDto, "state">) => LIVE.has(p.state);
/** The proposal under it will not land: what sits on it is blocked. */
const WONT_LAND: ReadonlySet<ProposalState> = new Set([
  "rejected",
  "withdrawn",
  "closed",
  "blocked",
]);
const BLOCKED_NOTE = "The pull request under it will not land.";
const BLOCKED_REFUSAL =
  "The pull request under it will not land. Reject this one, or propose it again on the folder's base branch.";

const refuse = (reason: string, message: string) => new HttpError("conflict", message, { reason });
const table = (ctx: Pick<MockContext, "db">) => ctx.db.table<ProposalRow>(PROPOSALS);

/**
 * The text's version, as the engine's (a hash of title, body and draft; FNV-1a here, the browser
 * has no sync sha256). Only equality matters: an approval names the version its card showed.
 */
export function mockTextVersion(p: Pick<ProposalDto, "title" | "body" | "draft">): string {
  let h = 0x811c9dc5;
  for (const ch of JSON.stringify([p.title, p.body, p.draft])) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** The row is still what the owner's card showed. */
const sameAsSeen = (row: ProposalRow, seen: { tipSha?: string; textVersion?: string }) =>
  row.tipSha === seen.tipSha && row.textVersion === seen.textVersion;

/** Live ones bottom-up (each right after the one it sits on), then the last ten that ended. */
function ordered(rows: readonly ProposalRow[]): ProposalRow[] {
  const live = rows.filter(isLive).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const ids = new Set(live.map((p) => p.id));
  const out: ProposalRow[] = [];
  const add = (p: ProposalRow) => {
    out.push(p);
    for (const up of live.filter((u) => u.parentId === p.id)) add(up);
  };
  for (const p of live.filter((r) => !r.parentId || !ids.has(r.parentId))) add(p);
  const ended = rows
    .filter((p) => !isLive(p))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 10);
  return [...out, ...ended];
}

/** The chat a proposal shows on: the lead's chat for a child's, else the chat itself. */
function leadOf(thread: ThreadRow): string {
  return thread.origin === "child" && thread.parentThreadId ? thread.parentThreadId : thread.id;
}

/** A chat's title as the list shows it: the default chat carries its agent's name. */
function titleOf(ctx: MockContext, thread: ThreadRow | undefined): string {
  if (!thread) return "a chat";
  if (thread.isDefault === false) return thread.title ?? "New chat";
  const agent = thread.agentId ? ctx.db.table<AgentRow>(T.agents).get(thread.agentId) : undefined;
  return agent?.name ?? "Chat";
}

const one = (ctx: MockContext, id: string) =>
  getInSpace<ProposalRow>(ctx, PROPOSALS, id, "Pull request proposal");

function move(ctx: MockContext, row: ProposalRow, patch: Partial<ProposalRow>): ProposalRow {
  const next = { ...row, ...patch };
  return (
    table(ctx).update(row.id, {
      ...patch,
      textVersion: mockTextVersion(next),
      updatedAt: ctx.now(),
    }) ?? row
  );
}

/** Proposals that sit on `row` and have not gone out become `blocked`, and the ones on those. */
function blockUppers(ctx: MockContext, row: ProposalRow): void {
  for (const up of table(ctx).where(
    (u) => u.parentId === row.id && ["proposed", "approved", "failed"].includes(u.state),
  )) {
    const now = move(ctx, up, { state: "blocked", note: BLOCKED_NOTE });
    blockUppers(ctx, now);
  }
}

/** Out it goes: `publishing` now, `open` a moment later; approved ones on top follow it. */
function publish(ctx: MockContext, row: ProposalRow): ProposalRow {
  const going = move(ctx, row, { state: "publishing", error: null });
  ctx.later(PUBLISH_MS, () => {
    const now = table(ctx).get(row.id);
    if (!now || now.state !== "publishing") return;
    const numbers = table(ctx)
      .where((p) => p.spaceId === now.spaceId && p.prNumber !== null)
      .map((p) => p.prNumber ?? 0);
    const n = Math.max(42, ...numbers) + 1;
    const opened = move(ctx, now, {
      state: "open",
      unpushed: false,
      remoteBranch: now.remoteBranch ?? now.branch.replace(/^agent\//, "polvo/"),
      prNumber: now.prNumber ?? n,
      prUrl: now.prUrl ?? `https://github.com/example/book/pull/${n}`,
    });
    for (const up of table(ctx).where((u) => u.parentId === opened.id && u.state === "approved"))
      publish(ctx, up);
  });
  return going;
}

/**
 * The parent is open with all its commits sent (or already merged): a stacked proposal may go out.
 * One whose new commits wait for the owner holds what sits on it (the engine's `parentReady`).
 */
function parentReady(ctx: MockContext, row: ProposalRow): boolean {
  if (!row.parentId) return true;
  const parent = table(ctx).get(row.parentId);
  return (parent?.state === "open" && !parent.unpushed) || parent?.state === "merged";
}

/** The owner's approve (or retry): the engine's `approveLocked`. */
function approve(
  ctx: MockContext,
  row: ProposalRow,
  o: { note?: string; retry?: boolean },
): ProposalDecisionResult {
  const result = (p: ProposalRow, outcome: ProposalOutcome) => ({ proposal: strip(p), outcome });
  if (o.retry && row.state !== "failed")
    throw refuse("not_open", "Only a failed pull request can be retried.");
  if (row.state === "open") {
    if (!row.unpushed) throw refuse("not_open", "Its pull request has nothing new to send.");
    return result(publish(ctx, row), "publishing");
  }
  if (row.state === "approved" || row.state === "publishing")
    return result(
      row,
      row.state === "publishing" || parentReady(ctx, row) ? "publishing" : "waiting_parent",
    );
  if (row.state === "blocked") throw refuse("blocked", BLOCKED_REFUSAL);
  if (row.state !== "proposed" && row.state !== "failed")
    throw refuse("not_open", "This pull request proposal is not waiting for a decision.");
  const parent = row.parentId ? table(ctx).get(row.parentId) : undefined;
  if (row.baseKind === "stack" && (!parent || WONT_LAND.has(parent.state))) {
    move(ctx, row, { state: "blocked", note: BLOCKED_NOTE });
    throw refuse("blocked", BLOCKED_REFUSAL);
  }
  const approved = move(ctx, row, {
    state: "approved",
    note: o.note ?? null,
    error: null,
    decidedAt: ctx.now(),
  });
  if (!parentReady(ctx, approved)) return result(approved, "waiting_parent");
  return result(publish(ctx, approved), "publishing");
}

/** What an entry offers and says, by the proposal's state. Null: not in the queue. */
function entryShape(
  p: ProposalRow,
  head: string,
  leadTitle: string,
): (Pick<QueueEntryDto, "actions" | "asks" | "problem"> & { waiting: boolean }) | null {
  const into = `${head} and opens a pull request into ${p.baseBranch}`;
  switch (p.state) {
    case "proposed":
      return {
        actions: ["approve", "reject", "open"],
        asks:
          p.baseKind === "stack"
            ? `Approve pushes ${into} once the pull request under it is open.`
            : `Approve pushes ${into}.`,
        problem: null,
        waiting: true,
      };
    case "failed":
      return {
        actions: ["retry", "reject", "open"],
        asks: "The push or the pull request failed. Retry tries again with the same commit.",
        problem: p.error ?? "The push failed.",
        waiting: true,
      };
    case "blocked":
      return {
        actions: ["reject", "open"],
        asks: `The pull request under it will not land. Reject it, or propose it again on the folder's base branch from ${leadTitle}.`,
        problem: "The pull request under it will not land.",
        waiting: true,
      };
    case "open":
      return p.unpushed
        ? {
            actions: ["approve", "open"],
            asks: `Approve pushes the new commits to its open pull request (${head}).`,
            problem: null,
            waiting: true,
          }
        : null;
    case "approved":
      return {
        actions: [],
        asks: "Approved: it goes out once the pull request under it is open.",
        problem: null,
        waiting: false,
      };
    case "publishing":
      return { actions: [], asks: "Approved: it is being pushed.", problem: null, waiting: false };
    default:
      return null;
  }
}

/** The space's proposals that wait on the owner, as the queue lists them (the engine's `proposalEntry`). */
export function proposalEntries(ctx: MockContext): QueueEntryDto[] {
  const threads = ctx.db.table<ThreadRow>(T.threads);
  return ordered(inSpace<ProposalRow>(ctx, PROPOSALS)).flatMap((p): QueueEntryDto[] => {
    const head = p.remoteBranch ?? p.branch;
    const leadTitle = titleOf(ctx, threads.get(p.leadThreadId));
    const shape = entryShape(p, head, leadTitle);
    if (!shape) return [];
    const { actions, asks, problem, waiting } = shape;
    const reasons = p.reasons.map((r) => proposalReasonWords(r, p)).join("; ");
    const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
    return [
      {
        id: `proposal:${p.id}`,
        kind: "proposal",
        sourceId: p.id,
        title: `Pull request: ${p.title}`,
        from: {
          kind: p.childId ? "child" : "chat",
          threadId: p.source.threadId,
          agentId: p.source.agentId,
          label: p.source.title,
        },
        asks,
        details: [
          { label: "Branch", value: `${head} → ${p.baseBranch}` },
          { label: "Changes", value: `${plural(p.files, "file")}, ${plural(p.lines, "line")}` },
          ...(reasons ? [{ label: "Warnings", value: reasons }] : []),
          { label: "Commit", value: p.tipSha.slice(0, 12) },
          ...(p.workspaceName ? [{ label: "Folder", value: p.workspaceName }] : []),
          {
            label: "Proposed by",
            value:
              p.textBy === "agent"
                ? `Written by ${p.source.agentName ?? "an agent"}. Unverified.`
                : p.proposedBy === "agent"
                  ? `${p.source.agentName ?? "An agent"}, with text by the owner`
                  : "The owner",
          },
          ...(p.prUrl ? [{ label: "Pull request", value: p.prUrl }] : []),
          ...(p.note ? [{ label: "Note", value: p.note }] : []),
        ],
        actions,
        link: `/chat/${p.leadThreadId}`,
        blocking: false,
        problem,
        since: p.createdAt,
        expiresAt: null,
        state: waiting ? "waiting" : "in_progress",
      },
    ];
  });
}

/** Children without a live proposal: one that has one waits on it. */
export function withoutProposed(ctx: MockContext, children: readonly ChildRow[]): ChildRow[] {
  const proposed = new Set(
    inSpace<ProposalRow>(ctx, PROPOSALS)
      .filter(isLive)
      .map((p) => p.source.threadId),
  );
  return children.filter((c) => !proposed.has(c.threadId));
}

type Place = Pick<ProposalRow, "parentId" | "baseKind" | "baseBranch">;
const FOLDER: Place = { parentId: null, baseKind: "folder", baseBranch: "main" };
const sha = (ctx: MockContext) => ctx.uuid().replace(/-/g, "").padEnd(40, "0").slice(0, 40);

/** Where it goes: an open one keeps its base; a stacked child's sits on its lead's live one. */
function placeOf(
  ctx: MockContext,
  o: {
    live: ProposalRow | undefined;
    child: ChildRow | undefined;
    lead: string;
    workspaceId: string;
    stack: "auto" | "none";
  },
): Place {
  if (o.live?.state === "open") return o.live;
  if (o.child?.kind !== "stacked" || o.stack === "none") return FOLDER;
  const lower = table(ctx).find(
    (p) => p.source.threadId === o.lead && p.workspaceId === o.workspaceId && isLive(p),
  );
  if (!lower) return FOLDER;
  return {
    parentId: lower.id,
    baseKind: "stack",
    baseBranch: lower.remoteBranch ?? lower.branch.replace(/^agent\//, "polvo/"),
  };
}

/** A new proposal of `thread`, as the owner's button makes it (the mock writes no writeup). */
function newRow(
  ctx: MockContext,
  o: { thread: ThreadRow; child: ChildRow | undefined; lead: string; workspaceId: string },
): ProposalRow {
  const title = titleOf(ctx, o.thread);
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 30);
  const agent = o.thread.agentId
    ? ctx.db.table<AgentRow>(T.agents).get(o.thread.agentId)
    : undefined;
  const folder = ctx.db.table<WorkspaceRow>(T.workspaces).get(o.workspaceId);
  const now = ctx.now();
  return {
    id: ctx.uuid(),
    spaceId: ctx.space(),
    leadThreadId: o.lead,
    source: {
      threadId: o.thread.id,
      title,
      agentId: o.thread.agentId,
      agentName: agent?.name ?? null,
    },
    childId: o.child?.id ?? null,
    ...FOLDER,
    workspaceId: o.workspaceId,
    workspaceName: o.child?.workspaceName ?? folder?.name ?? null,
    branch: `agent/${slug}`,
    remoteBranch: null,
    tipSha: sha(ctx),
    baseSha: sha(ctx),
    title,
    body: `The changes of ${title}.`,
    textVersion: "",
    files: Math.max(1, o.child?.files ?? 0),
    lines: o.child ? o.child.additions + o.child.deletions : 10,
    reasons: [],
    draft: false,
    state: "proposed",
    proposedBy: "owner",
    textBy: "agent",
    unpushed: false,
    remoteAhead: false,
    prUrl: null,
    prNumber: null,
    error: null,
    note: null,
    createdAt: now,
    updatedAt: now,
    decidedAt: null,
  };
}

/** The child behind the chat and the folder it proposes from; a merged child cannot propose. */
function sourceOf(
  ctx: MockContext,
  thread: ThreadRow,
  given: string | undefined,
): { child: ChildRow | undefined; workspaceId: string } {
  const child = ctx.db.table<ChildRow>(ORCH.children).find((c) => c.threadId === thread.id);
  if (child?.closed && child.state === "merged")
    throw refuse(
      "merged_into_lead",
      "This chat's work was merged into its lead's chat. It goes out with that chat's pull request.",
    );
  const session = thread.currentSessionId
    ? ctx.db.table<SessionRow>(T.sessions).get(thread.currentSessionId)
    : undefined;
  const workspaceId = given ?? child?.workspaceId ?? session?.workspaceId ?? null;
  if (!workspaceId) throw refuse("no_remote", "This chat has no folder with a remote to push to.");
  return { child, workspaceId };
}

/** The owner's "Open a pull request" (`POST /threads/:id/proposals`), or an update of the live one. */
function propose(ctx: MockContext): ProposalRow {
  const thread = getInSpace<ThreadRow>(ctx, T.threads, ctx.params.id ?? "", "Thread");
  const input = parse(proposalCreateInput, ctx.body ?? {});
  const { child, workspaceId } = sourceOf(ctx, thread, input.workspaceId);
  const lead = leadOf(thread);
  const live = table(ctx).find(
    (p) => p.source.threadId === thread.id && p.workspaceId === workspaceId && isLive(p),
  );
  if (live?.state === "publishing")
    throw refuse("busy", "That pull request is being published. Try again in a moment.");
  const place = placeOf(ctx, { live, child, lead, workspaceId, stack: input.stack ?? "auto" });
  const text: Partial<ProposalRow> = {
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.body !== undefined ? { body: input.body } : {}),
    ...(input.draft !== undefined ? { draft: input.draft } : {}),
  };
  if (live) {
    // An open one's new commits wait for the owner's approval; anything else is proposed again.
    const state: Partial<ProposalRow> =
      live.state === "open" ? { unpushed: true } : { state: "proposed" };
    return move(ctx, live, { ...place, ...text, ...state, error: null, note: null });
  }
  if (
    table(ctx).where((p) => p.leadThreadId === lead && isLive(p)).length >= PROPOSAL_LIVE_PER_LEAD
  )
    throw refuse(
      "limit",
      `This chat has ${PROPOSAL_LIVE_PER_LEAD} live pull request proposals, the most allowed. Withdraw one first.`,
    );
  const row = { ...newRow(ctx, { thread, child, lead, workspaceId }), ...place, ...text };
  return table(ctx).insert({ ...row, textVersion: mockTextVersion(row) });
}

/** Bottom of `top`'s stack first, up to `top`. */
function chainTo(ctx: MockContext, top: ProposalRow): ProposalRow[] {
  const chain: ProposalRow[] = [];
  for (
    let p: ProposalRow | undefined = top;
    p;
    p = p.parentId ? table(ctx).get(p.parentId) : undefined
  ) {
    if (chain.includes(p)) break;
    chain.unshift(p);
  }
  return chain.filter(isLive);
}

/**
 * A made-up diff with the proposal's numbers: one file per changed file (up to six), its lines
 * split between them. The demo has no repository to read.
 */
function diffOf(p: ProposalRow): ProposalDiff {
  const n = Math.max(1, Math.min(p.files, 6));
  const slug = p.branch.replace(/^agent\//, "");
  const files = Array.from({ length: n }, (_, i) => {
    const path = `${slug}/part-${i + 1}.md`;
    const added = Math.max(1, Math.round(p.lines / n / 2));
    const removed = Math.max(0, Math.round(p.lines / n) - added);
    const lines = [
      `diff --git a/${path} b/${path}`,
      `--- a/${path}`,
      `+++ b/${path}`,
      `@@ -1,${removed + 1} +1,${added + 1} @@`,
      ` # Part ${i + 1}`,
      ...Array.from({ length: removed }, (_, k) => `-An older line ${k + 1}.`),
      ...Array.from({ length: added }, (_, k) => `+A new line ${k + 1}.`),
    ];
    return {
      path,
      status: "modified" as const,
      additions: added,
      deletions: removed,
      hidden: false,
      patch: `${lines.join("\n")}\n`,
    };
  });
  return {
    proposalId: p.id,
    branch: p.remoteBranch ?? p.branch,
    base: p.baseBranch,
    baseSha: p.baseSha,
    tipSha: p.tipSha,
    files,
    additions: files.reduce((s, f) => s + f.additions, 0),
    deletions: files.reduce((s, f) => s + f.deletions, 0),
    truncated: false,
  };
}

export const routes = [
  route("GET", "/threads/:id/proposals", (ctx) => {
    const thread = getInSpace<ThreadRow>(ctx, T.threads, ctx.params.id ?? "", "Thread");
    const lead = leadOf(thread);
    return {
      items: ordered(
        inSpace<ProposalRow>(ctx, PROPOSALS).filter((p) => p.leadThreadId === lead),
      ).map(strip),
    };
  }),

  route("POST", "/threads/:id/proposals", (ctx) => strip(propose(ctx)), 201),

  route("GET", "/proposals", (ctx) => ({
    items: ordered(inSpace<ProposalRow>(ctx, PROPOSALS).filter(isLive)).map(strip),
  })),

  route("GET", "/proposals/:id", (ctx) => strip(one(ctx, ctx.params.id ?? ""))),

  route("GET", "/proposals/:id/diff", (ctx) => diffOf(one(ctx, ctx.params.id ?? ""))),

  route("PATCH", "/proposals/:id", (ctx) => {
    const v = parse(proposalPatchInput, ctx.body);
    const row = one(ctx, ctx.params.id ?? "");
    if (!isLive(row) || row.state === "publishing")
      throw refuse("not_proposed", "That pull request proposal can no longer be changed.");
    const patch = {
      ...(v.title !== undefined ? { title: v.title } : {}),
      ...(v.body !== undefined ? { body: v.body } : {}),
      ...(v.draft !== undefined ? { draft: v.draft } : {}),
      // The owner's edit: the text is theirs once both parts are (as the engine).
      ...(v.title !== undefined || v.body !== undefined
        ? {
            textBy:
              (v.title !== undefined || row.textBy === "owner") &&
              (v.body !== undefined || row.textBy === "owner" || row.body === "")
                ? ("owner" as const)
                : ("agent" as const),
          }
        : {}),
    };
    // What the owner approved changed: it waits for a new approval (an open one, as new commits).
    const state: Partial<ProposalRow> =
      row.state === "open"
        ? { unpushed: true }
        : row.state === "approved"
          ? { state: "proposed" }
          : {};
    return strip(move(ctx, row, { ...patch, ...state }));
  }),

  route("POST", "/proposals/:id/decision", (ctx): ProposalDecisionResult => {
    const v = parse(proposalDecisionInput, ctx.body);
    const row = one(ctx, ctx.params.id ?? "");
    // An approval holds for what the card showed: another commit or text is `changed`.
    if (v.decision !== "reject" && !sameAsSeen(row, v))
      return { proposal: strip(row), outcome: "changed" };
    if (v.decision !== "reject")
      return approve(ctx, row, {
        ...(v.note ? { note: v.note } : {}),
        retry: v.decision === "retry",
      });
    if (!["proposed", "approved", "failed", "blocked"].includes(row.state))
      throw refuse("not_open", "This pull request proposal is not waiting for a decision.");
    const rejected = move(ctx, row, {
      state: "rejected",
      note: v.note ?? null,
      decidedAt: ctx.now(),
    });
    blockUppers(ctx, rejected);
    return { proposal: strip(rejected), outcome: "rejected" };
  }),

  route("POST", "/proposals/:id/approve-stack", (ctx) => {
    const v = parse(proposalStackInput, ctx.body);
    const seen = new Map(v.items.map((i) => [i.id, i]));
    const top = one(ctx, ctx.params.id ?? "");
    const items: ProposalDecisionResult[] = [];
    for (const p of chainTo(ctx, top)) {
      const row = table(ctx).get(p.id);
      if (!row) continue;
      const waits =
        row.state === "proposed" ||
        row.state === "failed" ||
        (row.state === "open" && row.unpushed);
      if (!waits) continue;
      const shown = seen.get(row.id);
      if (!shown || !sameAsSeen(row, shown)) {
        items.push({ proposal: strip(row), outcome: "changed" });
        break;
      }
      const r = approve(ctx, row, {});
      items.push(r);
      if (r.outcome === "changed") break;
    }
    return { items };
  }),

  // "Sync with GitHub": what landed on the branch on GitHub comes in. The mock's chat has no
  // commits of its own past the last push: a fast-forward, nothing left to send.
  route("POST", "/proposals/:id/sync", (ctx) => {
    const row = one(ctx, ctx.params.id ?? "");
    if (row.state !== "open") throw refuse("not_proposed", "Only an open pull request can be synced with GitHub.");
    return strip(move(ctx, row, { remoteAhead: false, note: null }));
  }),

  route("POST", "/proposals/:id/withdraw", (ctx) => {
    const row = one(ctx, ctx.params.id ?? "");
    if (!["proposed", "failed", "blocked"].includes(row.state))
      throw refuse("not_proposed", "Someone else decided this proposal first.");
    const gone = move(ctx, row, { state: "withdrawn" });
    blockUppers(ctx, gone);
    return strip(gone);
  }),
];
