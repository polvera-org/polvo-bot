// A pull request proposal as the wire carries it (pr-proposals design 2.7). The engine's view
// already names the source chat, its agent and the folder, and says whether an open pull request
// has commits not pushed yet; this turns its dates into ISO strings. Title, body and error were
// made inert and redacted before they were stored.
import type { ProposalView } from "@polvo/engine";
import type { ProposalDto } from "@polvo/shared";

import { iso, isoOrNull } from "./map.js";

export function proposalDto(v: ProposalView): ProposalDto {
  return {
    id: v.id,
    leadThreadId: v.leadThreadId,
    source: {
      threadId: v.source.threadId,
      title: v.source.title,
      agentId: v.source.agentId,
      agentName: v.source.agentName,
    },
    childId: v.childId,
    parentId: v.parentId,
    workspaceId: v.workspaceId,
    workspaceName: v.workspaceName,
    branch: v.branch,
    remoteBranch: v.remoteBranch,
    baseKind: v.baseKind,
    baseBranch: v.baseBranch,
    tipSha: v.tipSha,
    baseSha: v.baseSha,
    title: v.title,
    body: v.body,
    textVersion: v.textVersion,
    files: v.files,
    lines: v.lines,
    reasons: v.reasons as ProposalDto["reasons"],
    draft: v.draft,
    state: v.state,
    proposedBy: v.proposedBy,
    textBy: v.textBy,
    unpushed: v.unpushed,
    remoteAhead: v.remoteAhead,
    prUrl: v.prUrl,
    prNumber: v.prNumber,
    error: v.error,
    note: v.note,
    createdAt: iso(v.createdAt),
    updatedAt: iso(v.updatedAt),
    decidedAt: isoOrNull(v.decidedAt),
  };
}
