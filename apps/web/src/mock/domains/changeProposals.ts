import {
  changeProposalDecisionInput,
  changeProposalEditInput,
  changeProposalListQuery,
  changeProposalSummarySchema,
  type ChangeProposalDetail,
  type QueueEntryDto,
} from "@polvo/shared";
import { HttpError, parse, route, type MockContext } from "../http";
import { hireHash } from "../hireHash";
import { strip, T, type AgentRow, type Scoped } from "../types";
import { OWNER } from "../fixtures";
import { getInSpace, inSpace } from "./util";

export const CHANGE_PROPOSALS = "change_proposals";
type Row = Scoped<ChangeProposalDetail>;
const rows = (ctx: MockContext) => inSpace<Row>(ctx, CHANGE_PROPOSALS);
const one = (ctx: MockContext) =>
  getInSpace<Row>(ctx, CHANGE_PROPOSALS, ctx.params.id ?? "", "Proposal");

/** Mirror the approval questions from the server's proposal handlers. */
function asksOf(r: Row): string {
  if (r.kind === "agent_prompt")
    return `Approving replaces the system prompt of ${r.agentName ?? "this agent"}: it works from the new text from its next run. The old one stays in its history.`;
  if (r.kind === "skill") {
    const n = r.usedBy?.length ?? 0;
    if (r.targetId === null)
      return r.payload.attachToSelf === false
        ? "Approving adds this skill (no agent has it yet)."
        : "Approving adds this skill and gives it to the agent that proposed it.";
    return n
      ? `Approving changes this skill for ${n} ${n === 1 ? "agent" : "agents"}: each uses the new text from its next run.`
      : "Approving changes this skill (no agent uses it yet).";
  }
  if (r.kind === "agent_hire")
    return `Approving adds ${r.payload.name} to your team.`;
  if (r.kind !== "automation") return "Apply this change?";
  const was = (r.current as { enabled?: boolean } | null)?.enabled;
  const on = r.payload.enabled;
  const says = !on
    ? was === undefined
      ? "Approving saves this automation (switched off)."
      : was
        ? "Approving saves this change and switches the automation off."
        : "Approving saves this change (the automation stays switched off)."
    : was
      ? "Approving saves this change (the automation stays on)."
      : "Approving saves this automation and switches it on.";
  const scheduled = on && r.payload.graph.nodes.some((n) => n.type === "core.schedule");
  return scheduled ? `${says} Runs on a schedule as you, with your computer access.` : says;
}

export function changeEntries(ctx: MockContext): QueueEntryDto[] {
  return rows(ctx)
    .filter((r) => r.state === "open")
    .map((r) => ({
      id: `change:${r.id}`,
      sourceId: r.id,
      kind: "change",
      title: r.title,
      asks: asksOf(r),
      from: {
        kind: "chat",
        label: "Proposed change",
        threadId: r.sourceThreadId,
        agentId: r.proposerAgentId,
      },
      details: [{ label: "Reason", value: r.reason }],
      actions: ["approve", "send_back", "reject", "open"],
      blocking: false,
      state: "waiting",
      problem: null,
      since: r.createdAt,
      expiresAt: null,
      link: r.sourceThreadId ? "/chat/" + r.sourceThreadId : "/review",
    }));
}
export const routes = [
  route("GET", "/change-proposals", (ctx) => {
    const q = parse(changeProposalListQuery, Object.fromEntries(ctx.query.entries()));
    return rows(ctx)
      .filter((r) => !q.state || r.state === q.state)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, q.limit)
      .map((r) => changeProposalSummarySchema.parse(r));
  }),
  route("GET", "/change-proposals/:id", (ctx) => strip(one(ctx))),
  route("PATCH", "/change-proposals/:id", (ctx) => {
    const row = one(ctx);
    const edit = parse(changeProposalEditInput, ctx.body);
    if (row.kind !== "agent_hire")
      throw new HttpError("conflict", "Only a hire proposal can be edited.", { reason: "not_editable" });
    if (row.state !== "open")
      throw new HttpError("conflict", "This proposal is closed.", { reason: "not_open" });
    const payload = { ...row.payload, ...edit };
    ctx.db.table<Row>(CHANGE_PROPOSALS).update(row.id, {
      payload,
      baseHash: hireHash(payload),
      currentHash: hireHash(payload),
      updatedAt: new Date(ctx.now()).toISOString(),
    } as Partial<Row>);
    return strip(one(ctx));
  }),
  route("POST", "/change-proposals/:id/decision", (ctx) => {
    const row = one(ctx);
    const input = parse(changeProposalDecisionInput, ctx.body);
    if (row.state !== "open")
      throw new HttpError("conflict", "This proposal is closed.", { reason: "not_open" });
    if (row.kind === "agent_hire" && input.decision === "approve") {
      if (!input.reviewedHash)
        throw new HttpError("validation_error", "Approving a hire needs the hash of the draft you read.", {
          reason: "review_hash_required",
        });
      if (input.reviewedHash !== hireHash(row.payload))
        throw new HttpError("conflict", "The draft changed since you looked at it.", {
          reason: "stale",
          proposal: strip(row),
        });
      const h = row.payload;
      const now = ctx.now();
      const agent = ctx.db.table<AgentRow>(T.agents).insert({
        id: ctx.uuid(),
        spaceId: ctx.space(),
        name: h.name,
        slug: h.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
        job: h.job,
        instructions: h.instructions,
        harness: h.harness,
        model: h.model,
        skills: h.skills,
        perRunLimitUsd: h.perRunLimitUsd,
        weeklyLimitUsd: h.weeklyLimitUsd,
        avatarSeed: h.name,
        defaultWorkspaceId: null,
        allowedTools: [],
        directChat: true,
        traits: [],
        credentialIds: [],
        canLead: false,
        canReadDiagnostics: false,
        autonomy: false,
        characterStyle: null,
        characterLook: null,
        voiceId: null,
        isBundled: false,
        bundledVersion: null,
        createdByKind: "user",
        createdById: OWNER.id,
        createdAt: now,
        updatedAt: now,
      } as AgentRow);
      ctx.db.table<Row>(CHANGE_PROPOSALS).update(row.id, {
        state: "approved",
        targetId: agent.id,
        agentName: agent.name,
        decidedAt: new Date(now).toISOString(),
      } as Partial<Row>);
      return { proposal: strip(one(ctx)) };
    }
    if (input.decision === "approve" && row.redacted)
      throw new HttpError("conflict", "Some text of this proposal is hidden.", { reason: "redacted" });
    if (input.decision === "approve" && row.targetMissing)
      throw new HttpError("conflict", "The target was deleted.", { reason: "target_missing" });
    if (input.decision === "approve" && (input.force ? input.reviewedHash !== row.currentHash : row.drifted))
      throw new HttpError("conflict", "The target changed.", { reason: "target_changed", proposal: strip(row) });
    ctx.db
      .table<Row>(CHANGE_PROPOSALS)
      .update(row.id, {
        state:
          input.decision === "approve"
            ? "approved"
            : input.decision === "reject"
              ? "rejected"
              : "changes_requested",
        decisionNote: input.note ?? null,
        decidedAt: new Date(ctx.now()).toISOString(),
      });
    return { proposal: strip(one(ctx)) };
  }),
];
