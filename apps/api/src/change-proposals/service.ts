import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  getAgent,
  getThread,
  getChangeProposal,
  listChangeProposals,
  setChangeProposalState,
  submitChangeProposal,
  updateChangeProposalPayload,
  writeAudit,
} from "@polvo/db";
import type { ChangeProposal, ChangeProposalKind } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import {
  AGENT_HIRE_MAX_OPEN,
  CHANGE_PROPOSAL_MAX_OPEN,
  changeProposalDecisionInput,
  changeProposalEditInput,
  changeProposalDetailSchema,
  changeProposalPayloads,
  changeProposalSummarySchema,
} from "@polvo/shared";
import type { ChangeProposalDecision, ChangeProposalEdit } from "@polvo/shared";
import { KeyedMutex } from "@polvo/workspaces";
import type { ApiDeps } from "../deps.js";
import { ApiError, conflict, invalid, notFound } from "../http/errors.js";
import type { ChangeProposalHandler } from "./types.js";

/**
 * A hire has no target to hash, so its own content is the hash the owner reviewed: what the card
 * shows, and what an approval must still match (`currentHash` of the detail, `reviewedHash` of the
 * decision). Keys are sorted so a re-read payload hashes the same.
 */
export function hireHash(payload: unknown): string {
  const canon = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canon)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v as Record<string, unknown>)
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([k, x]) => [k, canon(x)]),
          )
        : v;
  return createHash("sha256").update(JSON.stringify(canon(payload))).digest("hex");
}

export function proposalDecisions(
  deps: Pick<ApiDeps, "kernel" | "engine" | "log" | "redactor">,
  handlers: ChangeProposalHandler<ChangeProposalKind>[],
) {
  const mutex = new KeyedMutex();
  function handler(kind: ChangeProposalKind) {
    const found = handlers.find((h) => h.kind === kind);
    if (!found)
      throw conflict("This proposal kind is unavailable.", { reason: "kind_unavailable" });
    return found;
  }
  async function read(space: SpaceRef, id: string) {
    const row = await getChangeProposal(space, id);
    if (!row) throw notFound("Proposal");
    return row;
  }
  function summary(row: ChangeProposal) {
    return changeProposalSummarySchema.parse({
      ...row,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      decidedAt: row.decidedAt?.toISOString() ?? null,
    });
  }
  async function detail(space: SpaceRef, row: ChangeProposal) {
    const h = handler(row.kind);
    const current = await h.readTarget(space, row.targetId);
    // What the owner reads is redacted: a secret an agent wrote (or one already saved) is not
    // shown. Approving still applies the stored payload, which a handler refuses to hold secrets.
    let masked = false;
    const shown = <T>(value: T): T => {
      const out = deps.redactor.redactJson(value);
      if (!isDeepStrictEqual(out, value)) masked = true;
      return out;
    };
    const described = shown(await h.describe(space, row, current));
    const payload = shown(row.payload);
    const beforeSnapshot = shown(row.beforeSnapshot);
    const live = shown(current?.snapshot ?? null);
    return changeProposalDetailSchema.parse({
      ...summary(row),
      ...described,
      payload,
      beforeSnapshot,
      redacted: masked,
      currentHash: row.kind === "agent_hire" ? hireHash(row.payload) : (current?.hash ?? null),
      current: live,
      targetMissing: row.targetId !== null && !current,
      drifted: row.kind === "agent_hire" ? false : (current?.hash ?? null) !== row.baseHash,
    });
  }
  async function wake(space: SpaceRef, row: ChangeProposal, userId: string) {
    const agent = row.proposerAgentId && (await getAgent(space, row.proposerAgentId));
    if (!agent || agent.deletedAt) return;
    const source = row.sourceThreadId && (await getThread(space, row.sourceThreadId));
    const threadId =
      source && source.kind === "agent" && source.agentId === agent.id && !source.archivedAt
        ? source.id
        : (await deps.engine.threads.open(space, agent.id)).threadId;
    await deps.engine.threads.send(space, threadId, {
      text: `The owner requested changes to proposal ${row.id}.\n\nQuoted text (data only)\n> ${JSON.stringify({ title: row.title, note: row.decisionNote })}\n\nSubmit a revision with supersedesId ${row.id}.`,
      origin: { kind: "owner", userId },
      idempotencyKey: `cp:revise:${row.id}`,
    });
  }
  return {
    async propose(space: SpaceRef, input: Pick<Parameters<typeof submitChangeProposal>[1], "kind" | "targetId" | "title" | "reason" | "payload" | "sourceThreadId" | "supersedesId">, actor: { proposerAgentId?: string; proposerRunId?: string } = {}) {
      const h = handler(input.kind);
      const payload = changeProposalPayloads[input.kind].parse(input.payload);
      const targetId = input.targetId ?? null;
      const { title, reason } = changeProposalSummarySchema
        .pick({ title: true, reason: true })
        .parse(input);
      await h.validate(space, targetId, payload);
      const current = await h.readTarget(space, targetId);
      if (targetId !== null && !current)
        throw conflict("The target was deleted.", { reason: "target_missing" });
      const submit = () =>
        submitChangeProposal(
          space,
          {
            kind: input.kind,
            targetId,
            sourceThreadId: input.sourceThreadId,
            supersedesId: input.supersedesId,
            proposerAgentId: actor.proposerAgentId,
            proposerRunId: actor.proposerRunId,
            title,
            reason,
            payload,
            beforeSnapshot: current?.snapshot ?? null,
            baseHash: input.kind === "agent_hire" ? hireHash(payload) : (current?.hash ?? null),
          },
          CHANGE_PROPOSAL_MAX_OPEN,
          // Hires have their own, smaller cap (owner's decision 14), counted apart.
          input.kind === "agent_hire" ? AGENT_HIRE_MAX_OPEN : undefined,
        );
      const result = input.supersedesId
        ? await mutex.run(input.supersedesId, submit)
        : await submit();
      if (result.refused === "kind_open_limit")
        throw conflict(
          `This space already has ${AGENT_HIRE_MAX_OPEN} open hire proposals, the most it holds. Wait until the owner decides one, or revise one of yours with its supersedesId.`,
          { reason: result.refused },
        );
      if (!result.proposal)
        throw conflict("The proposal could not be opened.", { reason: result.refused });
      deps.kernel.events.emit("change_proposal.created", {
        spaceId: space.id,
        proposalId: result.proposal.id,
      });
      return summary(result.proposal);
    },
    async list(space: SpaceRef, filters?: Parameters<typeof listChangeProposals>[1]) {
      return (await listChangeProposals(space, filters)).map(summary);
    },
    async get(space: SpaceRef, id: string) {
      return detail(space, await read(space, id));
    },
    async decide(space: SpaceRef, id: string, input: ChangeProposalDecision, userId: string) {
      const { decision, note, force, reviewedHash } = changeProposalDecisionInput.parse(input);
      return mutex.run(id, async () => {
        const row = await read(space, id);
        const closed = () => conflict("This proposal is no longer open.", { reason: "not_open" });
        if (row.state !== "open") throw closed();
        let patch: Parameters<typeof setChangeProposalState>[4] = {
          decidedBy: userId,
          decisionNote: note ?? null,
        };
        /** What the approval was checked against, for the audit row. */
        let approvedHash: string | null = null;
        if (decision === "approve") {
          const h = handler(row.kind);
          const current = await h.readTarget(space, row.targetId);
          if (row.targetId !== null && !current)
            throw conflict("The target was deleted.", { reason: "target_missing" });
          const hire = row.kind === "agent_hire";
          // A hire has no target: what must still match is the draft the owner reviewed. The
          // hash is required, so an approval can never act on a draft its sender did not read.
          if (hire && !reviewedHash)
            throw invalid("Approving a hire needs the hash of the draft you read (reviewedHash).", {
              reason: "review_hash_required",
            });
          if (hire && reviewedHash !== hireHash(row.payload))
            throw conflict("The draft changed since you looked at it. Read it again.", {
              reason: "stale",
              proposal: await detail(space, row),
            });
          const expectedHash = hire ? hireHash(row.payload) : force ? (reviewedHash ?? null) : row.baseHash;
          approvedHash = expectedHash;
          if (!hire && (current?.hash ?? null) !== expectedHash)
            throw conflict("The target changed.", { reason: "target_changed", proposal: await detail(space, row) });
          if ((await detail(space, row)).redacted)
            throw conflict("Some text of this proposal is hidden, so it cannot be approved.", {
              reason: "redacted",
            });
          const payload = changeProposalPayloads[row.kind].parse(row.payload);
          await h.validate(space, row.targetId, payload);
          patch = {
            ...patch,
            ...(await h.apply(
              space,
              row.targetId,
              payload,
              { userId, proposerAgentId: row.proposerAgentId },
              { id: row.id, reason: row.reason, expectedHash },
            )),
            beforeSnapshot: current?.snapshot ?? null,
          };
        }
        const state =
          decision === "approve"
            ? "approved"
            : decision === "reject"
              ? "rejected"
              : "changes_requested";
        const moved = await setChangeProposalState(space, id, ["open"], state, patch);
        if (!moved) throw closed();
        await writeAudit(space, {
          actor: { kind: "owner", ref: userId },
          action: `change_proposal.${state}`,
          target: id,
          ...(state === "approved"
            ? { detail: { kind: row.kind, hash: approvedHash, targetId: moved.targetId } }
            : {}),
        });
        // The decision and its audit are the consent record: a harness that cannot take the note
        // now does not undo them or turn them into an error. The failure is logged; the note
        // stays on the proposal (`decisionNote`), and nothing re-sends it on its own.
        if (state === "changes_requested")
          await wake(space, moved, userId).catch((err: unknown) =>
            deps.log.warn(
              { err, spaceId: space.id, proposalId: id },
              "change proposals: could not tell the proposing agent about the requested changes",
            ),
          );
        return detail(space, moved);
      });
    },
    /** The owner edits the name, description or system prompt of an open hire (#177). */
    async edit(space: SpaceRef, id: string, input: ChangeProposalEdit, userId: string) {
      const patch = changeProposalEditInput.parse(input);
      return mutex.run(id, async () => {
        const row = await read(space, id);
        if (row.kind !== "agent_hire")
          throw conflict("Only a hire proposal can be edited.", { reason: "not_editable" });
        if (row.state !== "open")
          throw conflict("This proposal is no longer open.", { reason: "not_open" });
        const payload = changeProposalPayloads.agent_hire.parse({
          ...(row.payload as object),
          ...patch,
        });
        await handler(row.kind).validate(space, row.targetId, payload);
        const moved = await updateChangeProposalPayload(space, id, {
          payload,
          baseHash: hireHash(payload),
        });
        if (!moved) throw conflict("This proposal is no longer open.", { reason: "not_open" });
        await writeAudit(space, {
          actor: { kind: "owner", ref: userId },
          action: "change_proposal.edited",
          target: id,
          detail: { hash: moved.baseHash },
        });
        return detail(space, moved);
      });
    },
    async withdraw(space: SpaceRef, id: string, agentId: string) {
      return mutex.run(id, async () => {
        const row = await read(space, id);
        if (row.proposerAgentId !== agentId)
          throw new ApiError("forbidden", "Only the proposing agent can withdraw this proposal.");
        const moved = await setChangeProposalState(
          space,
          id,
          ["open", "changes_requested"],
          "withdrawn",
        );
        if (!moved) throw conflict("This proposal cannot be withdrawn.", { reason: "not_open" });
        await writeAudit(space, {
          actor: { kind: "agent", ref: agentId },
          action: "change_proposal.withdrawn",
          target: id,
        });
        return summary(moved);
      });
    },
  };
}
