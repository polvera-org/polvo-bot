import { useState, type ReactNode } from "react";
import { Banner, Button, Dialog, Textarea, useToast } from "@polvo/ui";
import type { ChangeProposalDecision, ChangeProposalDetail } from "@polvo/shared";
import { useChangeProposal, useDecideChangeProposal, type QueueEntry } from "../../api";
import { refusalWords } from "../../lib/children";

import { LineDiff } from "../../components/WritingHelp";
import { canDiff, diffHunks } from "../../lib/diff";
import { AutomationProposalDiff } from "./AutomationProposalDiff";
import { SkillProposalDiff } from "./SkillProposalDiff";

function SummaryLines({ lines }: { lines: string[] }) {
  return (
    <ul>
      {lines.map((line, i) => (
        <li key={i}>{line}</li>
      ))}
    </ul>
  );
}

/**
 * What the proposal would change. The React Compiler memoises it on the proposal, so typing a note
 * does not rerun the diff; a diff too large for `lineDiff` falls back to the plain payload.
 */
function ChangeBody({ proposal }: { proposal: ChangeProposalDetail }) {
  if (proposal.kind === "automation")
    return (
      <>
        <SummaryLines lines={proposal.summaryLines} />
        <AutomationProposalDiff proposal={proposal} />
      </>
    );
  if (proposal.kind === "skill")
    return (
      <>
        <SummaryLines lines={proposal.summaryLines} />
        <SkillProposalDiff proposal={proposal} />
      </>
    );
  const payload = JSON.stringify(proposal.payload, null, 2);
  let hunks: ReturnType<typeof diffHunks> = [];
  if (proposal.current !== null) {
    const current = proposal.current;
    const prompt = proposal.kind === "agent_prompt" && typeof current === "string";
    const before = prompt ? current : JSON.stringify(current, null, 2);
    const after = prompt && proposal.kind === "agent_prompt" ? proposal.payload.instructions : payload;
    if (canDiff(before, after)) hunks = diffHunks(before, after);
  }
  return (
    <>
      <SummaryLines lines={proposal.summaryLines} />
      <div className="review-change-diff">
        {hunks.length ? (
          hunks.map((hunk, i) => <LineDiff key={i} lines={hunk} label="Proposed change" />)
        ) : (
          <LineDiff
            lines={[{ kind: proposal.current === null ? "added" : "same", text: payload }]}
            label="Proposed change"
          />
        )}
      </div>
    </>
  );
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
      {p.redacted && (
        <Banner tone="warning">Some text is hidden; this proposal can't be approved.</Banner>
      )}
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
          disabled={mutation.isPending || p.targetMissing || p.redacted}
          onClick={() =>
            decide({
              decision: "approve",
              ...(p.drifted && { force: true, reviewedHash: p.currentHash }),
            })
          }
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
