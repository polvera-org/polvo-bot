import { useMemo } from "react";
import { Link } from "react-router";
import { Banner } from "@polvo/ui";
import type { ChangeProposalDetail } from "@polvo/shared";

import { trimmedDiff, type DiffLine } from "../../lib/diff";
import { ProposalTextDiff } from "./ProposalTextDiff";

type Proposal = Extract<ChangeProposalDetail, { kind: "agent_prompt" }>;

const wholly = (text: string, kind: DiffLine["kind"]): DiffLine[] =>
  text.split("\n").map((line) => ({ kind, text: line }));

/** A prompt as the server saved it (`{ instructions }`, JSON on the wire), or null. */
export function readPrompt(raw: unknown): string | null {
  const text = (raw as { instructions?: unknown } | null)?.instructions;
  return typeof text === "string" ? text : null;
}

/**
 * What an agent's prompt proposal does: the lines that go and the lines that come, folded around
 * the changes (or both versions formatted), under the agent's name (a link while the agent
 * exists). The old text is what is saved now while the proposal is open, else what it was when
 * the proposal was made (so a deleted agent's card still reads).
 */
export function PromptProposalDiff({ proposal }: { proposal: Proposal }) {
  const saved = readPrompt(
    proposal.state === "open" && proposal.current !== null ? proposal.current : proposal.beforeSnapshot,
  );
  const after = proposal.payload.instructions;
  const view = useMemo(() => (saved === null ? null : trimmedDiff(saved, after)), [saved, after]);
  const lines = useMemo(() => view?.lines ?? wholly(after, "added"), [view, after]);
  const name = proposal.agentName ?? "A deleted agent";
  return (
    <div className="review-prompt">
      <p className="review-prompt__head">
        <span className="review-prompt__action">System prompt</span>
        {proposal.targetId !== null && !proposal.targetMissing ? (
          <Link className="review-link" to={`/agents/${proposal.targetId}`}>{name}</Link>
        ) : (
          <strong>{name}</strong>
        )}
      </p>
      {view?.tooLarge && (
        <Banner tone="info">
          Too large to compare line by line: the old text is shown as removed and the new text as added.
        </Banner>
      )}
      {view && saved === after && <Banner tone="info">The prompt is the same as the saved one.</Banner>}
      {view === null && (
        <Banner tone="warning">The saved prompt can't be shown, so this is only the new text.</Banner>
      )}
      <ProposalTextDiff lines={lines} label="System prompt" before={saved} after={after} />
    </div>
  );
}
