import { useState, type ReactNode } from "react";
import { Banner, Button, Dialog, Textarea } from "@polvo/ui";
import type { ChangeProposalDecision, ChangeProposalDetail } from "@polvo/shared";
import { useChangeProposal, useDecideChangeProposal, type QueueEntry } from "../../api";

import { diffHunks } from "../../lib/diff";

function ChangeBody({ proposal }: { proposal: ChangeProposalDetail }) {
  const payload = JSON.stringify(proposal.payload, null, 2);
  const prompt = proposal.kind === "agent_prompt" && typeof proposal.current === "string";
  const before = prompt && typeof proposal.current === "string" ? proposal.current : JSON.stringify(proposal.current, null, 2);
  const after = prompt && proposal.kind === "agent_prompt" ? proposal.payload.instructions : payload;
  const hunks = proposal.current === null ? [] : diffHunks(before, after);
  switch (proposal.kind) {
    case "skill":
    case "agent_prompt":
    case "automation":
      return (
        <>
        <ul>
          {proposal.summaryLines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
        <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{hunks.length
          ? hunks.map(hunk => hunk.map(line => ({ same: "  ", added: "+ ", removed: "- " })[line.kind] + line.text).join("\n")).join("\n…\n")
          : payload}</pre>
        </>
      );
  }
}

export function ChangeProposalEntry({
  entry,
  onDecided,
  fallback,
}: {
  entry: QueueEntry;
  onDecided?: () => void;
  fallback: ReactNode;
}) {
  const query = useChangeProposal(entry.sourceId);
  const mutation = useDecideChangeProposal();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const p = query.data;
  if (!p) return <>{fallback}</>;
  const decide = (body: ChangeProposalDecision) =>
    mutation.mutate(
      { id: p.id, ...body },
      {
        onSuccess: () => {
          setAsking(false);
          onDecided?.();
        },
      },
    );
  return (
    <>
      <p>{p.reason}</p>
      <ChangeBody proposal={p} />
      {p.targetMissing ? (
        <Banner tone="warning">The target was deleted.</Banner>
      ) : (
        p.drifted && (
          <Banner tone="warning">The target changed since this proposal was opened.</Banner>
        )
      )}
      {mutation.error && <Banner tone="danger">{mutation.error.message}</Banner>}
      <Button
        disabled={mutation.isPending || p.targetMissing}
        onClick={() => decide({ decision: "approve", ...(p.drifted && { force: true, reviewedHash: p.currentHash }) })}
      >
        {p.drifted ? "Apply anyway" : "Approve"}
      </Button>
      <Button disabled={mutation.isPending} onClick={() => setAsking(true)}>
        Request changes…
      </Button>
      <Button disabled={mutation.isPending} onClick={() => decide({ decision: "reject" })}>
        Reject
      </Button>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Request changes"
        footer={
          <Button
            loading={mutation.isPending}
            disabled={!note.trim()}
            onClick={() => decide({ decision: "request_changes", note })}
          >
            Send note
          </Button>
        }
      >
        <Textarea
          label="What should change?"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Dialog>
    </>
  );
}
