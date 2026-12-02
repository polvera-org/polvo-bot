// The `proposals` extension (pr-proposals design 2.3, 2.6): the one place a pull request
// proposals service is made. It is built from the engine's public parts and the session actions'
// functions (`engine.internals`), and gives the core what it needs through the extension point:
// the agent's tools and guide, and `pullRequests` for the owner's "Open a pull request" card.
// `createOrchestration` calls it and registers the extension, with the lead chats' lock shared.
import type { Engine } from "../compose/index.js";
import { isEngineError } from "../core/errors.js";
import type { EngineExtension, PullRequestProposals } from "../extension/index.js";
import { refuseOnMergedChild } from "../orchestration/refusals.js";
import type { PrBinding } from "../sessions/index.js";
import { createProposals } from "./service.js";
import type { Proposals } from "./service.js";
import { proposalTools, proposalsGuideFor } from "./tools.js";
import type { ProposalToolsOptions } from "./tools.js";

export interface ProposalExtension {
  proposals: Proposals;
  extension: EngineExtension;
  /** Removes the denied-card listener. */
  dispose(): void;
}

export function createProposalExtension(
  engine: Engine,
  o: ProposalToolsOptions = {},
): ProposalExtension {
  const { deps, actions } = engine.internals;
  // Proposals read and commit the chat's copy with the session actions.
  const proposals = createProposals({
    workspaces: deps.workspaces,
    credentials: deps.credentials,
    audit: engine.audit,
    redactor: deps.redactor,
    events: deps.events,
    log: deps.log.child({ area: "proposals" }),
    session: {
      load: actions.load,
      commitRef: actions.commitRef,
      writeupOf: actions.writeupOf,
      checksOf: actions.checksOf,
      remoteNameFor: actions.remoteNameFor,
      rangeDiff: actions.rangeDiff,
      tellPublished: actions.tellPublished,
    },
  });

  // The owner denied the card of a proposal: the proposal is rejected. Expired or cancelled cards
  // leave it proposed, on the lead chat, for a later decision.
  const denied = engine.approvals.onResolved((space, approval) => {
    const b = approval.binding as PrBinding | null;
    if (approval.status !== "denied" || approval.origin.kind !== "session_action" || !b?.proposalId)
      return;
    return proposals
      .decide(space, b.proposalId, {
        decision: "reject",
        by: { userId: approval.decidedBy ?? "" },
      })
      .then(
        () => undefined,
        (err: unknown) => {
          if (!isEngineError(err, "not_open"))
            deps.log.warn({ err }, "a denied proposal card was not applied");
        },
      );
  });

  const pullRequests = {
    refuse: refuseOnMergedChild,
    propose: (space, input) => proposals.propose(space, input),
    approveFromCard: (space, proposalId, seen) =>
      proposals.approveFromCard(space, proposalId, seen),
  } satisfies PullRequestProposals;

  return {
    proposals,
    extension: {
      name: "proposals",
      hostTools: proposalTools(engine, { ...o, proposals }),
      guide: proposalsGuideFor,
      pullRequests,
    },
    dispose: () => void denied.dispose(),
  };
}
