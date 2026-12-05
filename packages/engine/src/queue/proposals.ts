// The queue's `proposal` entries (pr-proposals design 2.4, 2.9): pull request proposals that wait
// on the owner (`proposed`, `failed`, `blocked`, `open` with commits not pushed yet), and approved
// ones on their way out (in progress). Each links to the lead chat, where the stack shows. Decided
// at `POST /api/proposals/:id/decision`.
import type { SpaceRef } from "@polvo/kernel";
import { getAgent, getChildByThread, getThread } from "@polvo/db";

import type { EngineApprovals } from "../approvals/index.js";
import { REASON_WORDS } from "../orchestration/limits.js";
import type { MergeReason } from "../orchestration/limits.js";
import { chatTitle } from "../orchestration/service.js";
import { DIVERGED_NOTE } from "../proposals/service.js";
import type { ProposalView, Proposals } from "../proposals/service.js";
import type { QueueAction, QueueEntry, QueueFromKind, QueueSource } from "./types.js";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function proposalEntry(
  p: ProposalView,
  o: { fromKind: QueueFromKind; leadTitle: string },
): QueueEntry | null {
  const head = p.remoteBranch ?? p.branch;
  const stacked = p.baseKind === "stack";
  let actions: QueueAction[];
  let asks: string;
  let waiting = true;
  let problem: string | null = null;
  switch (p.state) {
    case "proposed":
      actions = ["approve", "reject", "open"];
      asks = stacked
        ? `Approve pushes ${head} and opens a pull request into ${p.baseBranch} once the pull request under it is open.`
        : `Approve pushes ${head} and opens a pull request into ${p.baseBranch}.`;
      break;
    case "failed":
      actions = ["retry", "reject", "open"];
      // Refused as not a fast-forward (#224): Retry goes to a fresh branch, never the same push.
      asks =
        p.note === DIVERGED_NOTE
          ? `GitHub refused the push: the branch there has commits this one does not. Retry sends the same commit to a new branch, ${head}, and opens the pull request from there. Or reject it.`
          : "The push or the pull request failed. Retry tries again with the same commit.";
      problem = p.error ?? "The push failed.";
      break;
    case "blocked":
      actions = ["reject", "open"];
      asks = `The pull request under it will not land. Reject it, or propose it again on the folder's base branch from ${o.leadTitle}.`;
      problem = "The pull request under it will not land.";
      break;
    case "open":
      if (!p.unpushed) return null;
      actions = ["approve", "open"];
      asks = `Approve pushes the new commits to its open pull request (${head}).`;
      break;
    case "approved":
      actions = [];
      waiting = false;
      asks = `Approved: it goes out once the pull request under it is open.`;
      break;
    case "publishing":
      actions = [];
      waiting = false;
      asks = "Approved: it is being pushed.";
      break;
    default:
      return null;
  }
  const reasons = p.reasons.map((r) => REASON_WORDS[r as MergeReason] ?? r).join("; ");
  return {
    id: `proposal:${p.id}`,
    kind: "proposal",
    sourceId: p.id,
    title: `Pull request: ${p.title}`,
    from: {
      kind: o.fromKind,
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
  };
}

/**
 * Live proposals as queue entries. `approvals`: a proposal whose approval card (the owner's "Open
 * a pull request" in its chat) is pending is left out, so the card is the one entry for it.
 */
export function proposalSource(
  proposals: Pick<Proposals, "list">,
  approvals?: Pick<EngineApprovals, "list">,
): QueueSource {
  return {
    name: "proposals",
    async entries(space: SpaceRef) {
      const rows = await proposals.list(space);
      if (rows.length === 0) return [];
      const carded = new Set<string>();
      if (approvals)
        for (const a of await approvals.list(space, { status: "pending" })) {
          const id = (a.binding as { proposalId?: unknown } | null)?.proposalId;
          if (a.origin.kind === "session_action" && typeof id === "string") carded.add(id);
        }
      const leads = new Map<string, string>();
      const out: QueueEntry[] = [];
      for (const p of rows) {
        if (carded.has(p.id)) continue;
        if (!leads.has(p.leadThreadId)) {
          const thread = await getThread(space, p.leadThreadId);
          const agent = thread?.agentId ? await getAgent(space, thread.agentId) : null;
          leads.set(p.leadThreadId, thread ? chatTitle(thread, agent?.name ?? "") : "");
        }
        const fromKind: QueueFromKind =
          p.childId || (await getChildByThread(space, p.source.threadId)) ? "child" : "chat";
        const e = proposalEntry(p, { fromKind, leadTitle: leads.get(p.leadThreadId) ?? "" });
        if (e) out.push(e);
      }
      return out;
    },
  };
}
