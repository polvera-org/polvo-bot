import { useState, type ReactNode } from "react";
import { Banner, Button, Dialog, Textarea } from "@polvo/ui";
import type { ChangeProposalDecision, ChangeProposalDetail } from "@polvo/shared";
import { useChangeProposal, useDecideChangeProposal, type QueueEntry } from "../../api";

function ChangeBody({ proposal }: { proposal: ChangeProposalDetail }) {
  switch (proposal.kind) {
    case "skill":
    case "agent_prompt":
    case "automation":
      return (
        <ul>
          {proposal.summaryLines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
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
        onClick={() => decide({ decision: "approve", force: p.drifted })}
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
