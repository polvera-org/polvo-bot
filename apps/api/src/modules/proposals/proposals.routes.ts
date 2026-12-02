// Pull request proposals over HTTP (pr-proposals design 2.7): the stack a chat shows, the space's
// live ones, and the owner's "Open a pull request", edit, decision, "Approve stack", withdraw and sync.
// Reading is open to a member of the space, like the review queue; every change is the owner's
// (`requireSpaceOwner`, as `modules/review/review.routes.ts`): a harness cannot reach the API, so no agent
// approves a proposal, its own or another's. Refusals are `EngineError`s with `detail.reason` from
// `PROPOSAL_REFUSALS`; the error handler answers them as the review and children routes do
// (`409 { error: { code: "conflict", message, details: { reason } } }`), so the web shows the sentence.
import { OrchestrationService } from "@polvo/engine";
import type { ProposalActor, Proposals } from "@polvo/engine";
import {
  proposalCreateInput,
  proposalDecisionInput,
  proposalDecisionResult,
  proposalDiffSchema,
  proposalListSchema,
  proposalPatchInput,
  proposalSchema,
  proposalStackInput,
  proposalStackResult,
} from "@polvo/shared";
import type { FastifyRequest } from "fastify";
import type { DiffFile } from "@polvo/shared";
import { z } from "zod";

import type { RouteContext, ZApp } from "../../app.js";
import { proposalDto } from "../../dto/proposal.js";
import { requireSpaceOwner, spaceOf, userOf } from "../../http/context.js";
import { ApiError, notFound } from "../../http/errors.js";

const idParam = z.object({ id: z.uuid() });
const STATUS: Record<string, DiffFile["status"]> = {
  A: "added",
  M: "modified",
  D: "deleted",
  T: "modified",
};

export function proposalRoutes(app: ZApp, ctx: RouteContext): void {
  // Proposals come with orchestration (`orchestration.proposals`), always registered in production.
  const proposals = (): Proposals => {
    const o = ctx.deps.kernel.services.maybe(OrchestrationService);
    if (!o)
      throw new ApiError(
        "service_unavailable",
        "Pull request proposals are not available on this server.",
      );
    return o.proposals;
  };
  const owner = (req: FastifyRequest): ProposalActor => ({ kind: "owner", userId: userOf(req).id });

  // The stack a chat shows: its lead's proposals when it is a child, else its own. Live ones
  // bottom-up (each after the one it sits on, `parentId`), then the last ten that ended.
  app.get(
    "/api/threads/:id/proposals",
    { schema: { params: idParam, response: { 200: proposalListSchema } } },
    async (req) => {
      const views = await proposals().forThread(spaceOf(req), req.params.id);
      return { items: views.map(proposalDto) };
    },
  );

  // The owner's "Open a pull request": proposes the chat's branch, or updates its live proposal.
  app.post(
    "/api/threads/:id/proposals",
    {
      schema: { params: idParam, body: proposalCreateInput, response: { 201: proposalSchema } },
    },
    async (req, reply) => {
      await requireSpaceOwner(req, "Only the space's owner can propose a pull request.");
      const b = req.body;
      const view = await proposals().propose(spaceOf(req), {
        sourceThreadId: req.params.id,
        ...(b.workspaceId ? { workspaceId: b.workspaceId } : {}),
        ...(b.title !== undefined ? { title: b.title } : {}),
        ...(b.body !== undefined ? { body: b.body } : {}),
        ...(b.draft !== undefined ? { draft: b.draft } : {}),
        stackOn: b.stack,
        by: owner(req),
      });
      return reply.code(201).send(proposalDto(view));
    },
  );

  // Every live proposal of the space, each stack bottom-up.
  app.get("/api/proposals", { schema: { response: { 200: proposalListSchema } } }, async (req) => {
    const views = await proposals().list(spaceOf(req));
    return { items: views.map(proposalDto) };
  });

  app.get(
    "/api/proposals/:id",
    { schema: { params: idParam, response: { 200: proposalSchema } } },
    async (req) => {
      const view = await proposals().get(spaceOf(req), req.params.id);
      if (!view) throw notFound("That pull request proposal");
      return proposalDto(view);
    },
  );

  // "View changes" (design 2.7, 5): what the owner approves, as pinned (`baseSha..tipSha`), with
  // the chat's diff shapes. A member may read it, like the proposal; patches are redacted and capped.
  app.get(
    "/api/proposals/:id/diff",
    { schema: { params: idParam, response: { 200: proposalDiffSchema } } },
    async (req) => {
      const r = await proposals().diff(spaceOf(req), req.params.id);
      if (!r) throw notFound("That pull request proposal");
      const { proposal: p, diff: d } = r;
      const patches = new Map(d.patches.map((x) => [x.path, x.patch]));
      return {
        proposalId: p.id,
        branch: p.remoteBranch ?? p.branch,
        base: p.baseBranch,
        baseSha: p.baseSha,
        tipSha: p.tipSha,
        files: d.stat.files.map((f) => ({
          path: f.path,
          status: STATUS[f.status] ?? "modified",
          additions: f.ins,
          deletions: f.del,
          hidden: f.hidden,
          patch: f.hidden ? "" : (patches.get(f.path) ?? ""),
        })),
        additions: d.stat.ins,
        deletions: d.stat.del,
        truncated: d.truncated,
      };
    },
  );

  // Title, body and draft before it goes out; `refresh` re-pins the branch's tip. A moved tip
  // needs a fresh approval; on an open pull request the change waits for the owner's approval.
  app.patch(
    "/api/proposals/:id",
    { schema: { params: idParam, body: proposalPatchInput, response: { 200: proposalSchema } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can edit a pull request proposal.");
      const b = req.body;
      const view = await proposals().update(spaceOf(req), req.params.id, {
        ...(b.title !== undefined ? { title: b.title } : {}),
        ...(b.body !== undefined ? { body: b.body } : {}),
        ...(b.draft !== undefined ? { draft: b.draft } : {}),
        ...(b.refresh ? { refresh: true as const } : {}),
        by: owner(req),
      });
      return proposalDto(view);
    },
  );

  app.post(
    "/api/proposals/:id/decision",
    {
      schema: {
        params: idParam,
        body: proposalDecisionInput,
        response: { 200: proposalDecisionResult },
      },
    },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can decide a pull request proposal.");
      const b = req.body;
      // An approval holds for what the owner's card showed: another commit or text is `changed`.
      const r = await proposals().decide(spaceOf(req), req.params.id, {
        decision: b.decision,
        ...(b.note ? { note: b.note } : {}),
        ...(b.tipSha && b.textVersion
          ? { seen: { tipSha: b.tipSha, textVersion: b.textVersion } }
          : {}),
        by: { userId: userOf(req).id },
      });
      return { proposal: proposalDto(r.proposal), outcome: r.outcome };
    },
  );

  // "Approve stack" (design 2.4): an approval for each proposal from the bottom of the stack up
  // to this one, each for the commit and text its card showed (`items`). Stops at the first that
  // moved, changed or was not shown (`changed`).
  app.post(
    "/api/proposals/:id/approve-stack",
    {
      schema: { params: idParam, body: proposalStackInput, response: { 200: proposalStackResult } },
    },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can approve a stack.");
      const seen = new Map(
        req.body.items.map((i) => [i.id, { tipSha: i.tipSha, textVersion: i.textVersion }]),
      );
      const results = await proposals().approveStack(spaceOf(req), req.params.id, {
        seen,
        by: { userId: userOf(req).id },
      });
      return {
        items: results.map((r) => ({ proposal: proposalDto(r.proposal), outcome: r.outcome })),
      };
    },
  );

  // "Sync with GitHub": commits that landed on an open pull request's branch on GitHub (a fix
  // merged into it) come into the chat's branch, so its next update is not a refused push.
  app.post(
    "/api/proposals/:id/sync",
    { schema: { params: idParam, response: { 200: proposalSchema } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can sync a pull request with GitHub.");
      const view = await proposals().syncRemote(spaceOf(req), req.params.id, { by: { userId: userOf(req).id } });
      return proposalDto(view);
    },
  );

  // Taken back before it went out. Proposals stacked on it become `blocked`.
  app.post(
    "/api/proposals/:id/withdraw",
    { schema: { params: idParam, response: { 200: proposalSchema } } },
    async (req) => {
      await requireSpaceOwner(req, "Only the space's owner can withdraw a pull request proposal.");
      const view = await proposals().withdraw(spaceOf(req), req.params.id, { by: owner(req) });
      return proposalDto(view);
    },
  );
}
