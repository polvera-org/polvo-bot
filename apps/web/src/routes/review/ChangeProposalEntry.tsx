import { useState, type ReactNode } from "react";
import { Banner, Button, Dialog, Textarea, useToast } from "@polvo/ui";
import type { ChangeProposalDecision, ChangeProposalDetail } from "@polvo/shared";
import { useChangeProposal, useDecideChangeProposal, type QueueEntry } from "../../api";
import { refusalWords } from "../../lib/children";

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

const DONE: Record<ChangeProposalDecision["decision"], string> = {
  approve: "Approved. The change is applied.",
  request_changes: "Changes requested. The agent gets your note.",
  reject: "Rejected. Nothing changed.",
};

/**
 * A change an agent proposed (`GET /api/change-proposals/:id`): approve it, request changes with
 * a note, or reject it (`POST /api/change-proposals/:id/decision`). `fallback` (the entry's facts)
 * shows until the proposal is read.
 */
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
  const { toast } = useToast();
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const p = query.data;
  if (!p) return <>{fallback}</>;
  const busy = (decision: ChangeProposalDecision["decision"]) =>
    mutation.isPending && mutation.variables?.decision === decision;
  const decide = (body: ChangeProposalDecision) =>
    mutation.mutate(
      { id: p.id, ...body },
      {
        onSuccess: () => {
          setAsking(false);
          if (body.decision === "request_changes") setNote("");
          toast({ title: DONE[body.decision], variant: "success" });
          onDecided?.();
        },
        onError: (err) =>
          toast({
            title: refusalWords(err, "Couldn't send your decision. Try again.", entry.title),
            variant: "danger",
          }),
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
      <div className="review-item__actions">
        <Button
          variant="primary"
          loading={busy("approve")}
          disabled={mutation.isPending || p.targetMissing}
          onClick={() => decide({ decision: "approve", force: p.drifted })}
        >
          {p.drifted ? "Apply anyway" : "Approve"}
        </Button>
        <Button variant="secondary" disabled={mutation.isPending} onClick={() => setAsking(true)}>
          Request changes…
        </Button>
        <Button
          variant="danger"
          loading={busy("reject")}
          disabled={mutation.isPending}
          onClick={() => decide({ decision: "reject" })}
        >
          Reject
        </Button>
      </div>
      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Request changes"
        footer={
          <>
            <Button variant="ghost" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={busy("request_changes")}
              disabled={!note.trim()}
              onClick={() => decide({ decision: "request_changes", note: note.trim() })}
            >
              Send note
            </Button>
          </>
        }
      >
        <Textarea
          label="What should change?"
          autosize
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Dialog>
    </>
  );
}
