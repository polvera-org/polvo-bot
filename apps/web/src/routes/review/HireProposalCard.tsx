import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Banner, Button, Dialog, Input, Textarea, useToast } from "@polvo/ui";
import type { ChangeProposalDecision, ChangeProposalDetail } from "@polvo/shared";
import {
  useDecideChangeProposal,
  useEditChangeProposal,
  useSkills,
  type QueueEntry,
  type ReviewDecisionAction,
} from "../../api";
import type { DecisionText } from "./history";
import { refusalReason, refusalWords } from "../../lib/children";

type Hire = Extract<ChangeProposalDetail, { kind: "agent_hire" }>;

const DONE: Record<ChangeProposalDecision["decision"], string> = {
  approve: "Approved. The agent is on your team.",
  request_changes: "Sent back. The lead gets your note.",
  reject: "Rejected. No agent was added.",
};

const usd = (n: number | null) => (n === null ? "None" : `$${n.toFixed(2)}`);

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="review-hire__fact">
      <dt className="polvo-label">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * An agent the lead proposes to hire (`agent_hire`): who proposes and the gap, then the draft the
 * owner reads, edits (name, description, system prompt) or sends back, and approves. Approval
 * names the draft it saw (`reviewedHash`), so a draft that moved meanwhile is refused and read again.
 */
export function HireProposalCard({
  proposal: p,
  entry,
  onDecided,
}: {
  proposal: Hire;
  entry: QueueEntry;
  onDecided?: (action: ReviewDecisionAction, text?: DecisionText) => void;
}) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const skills = useSkills().data ?? [];
  const decide = useDecideChangeProposal();
  const edit = useEditChangeProposal();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ name: "", job: "", instructions: "" });
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");

  const h = p.payload;
  const pending = decide.isPending || edit.isPending;
  const dirty =
    editing &&
    (draft.name !== h.name || draft.job !== h.job || draft.instructions !== h.instructions);
  const valid = draft.name.trim() !== "" && draft.job.trim() !== "" && draft.instructions.trim() !== "";
  const busy = (d: ChangeProposalDecision["decision"]) =>
    decide.isPending && decide.variables?.decision === d;

  const startEdit = () => {
    setDraft({ name: h.name, job: h.job, instructions: h.instructions });
    setEditing(true);
  };
  const save = () =>
    edit.mutate(
      {
        id: p.id,
        ...(draft.name !== h.name && { name: draft.name.trim() }),
        ...(draft.job !== h.job && { job: draft.job.trim() }),
        ...(draft.instructions !== h.instructions && { instructions: draft.instructions.trim() }),
      },
      {
        onSuccess: () => {
          setEditing(false);
          toast({ title: "Saved. Read it once more, then approve.", variant: "success" });
        },
        onError: (err) =>
          toast({
            title: refusalWords(err, "Couldn't save your edit. Try again.", entry.title),
            variant: "danger",
          }),
      },
    );
  const send = (body: ChangeProposalDecision) =>
    decide.mutate(
      { id: p.id, ...body },
      {
        onSuccess: ({ proposal }) => {
          setAsking(false);
          setNote("");
          const id = proposal.targetId;
          toast({
            title: DONE[body.decision],
            variant: "success",
            ...(body.decision === "approve" && id
              ? { action: { label: `Open ${h.name}`, onClick: () => navigate(`/agents/${id}`) } }
              : {}),
          });
          onDecided?.(body.decision, body.note ? { note: body.note } : undefined);
        },
        onError: (err) => {
          if (refusalReason(err) === "stale") {
            setEditing(false);
            toast({
              title: "The draft changed while you were reading it. It is shown again: read it before you approve.",
              variant: "warning",
            });
            return;
          }
          toast({
            title: refusalWords(err, "Couldn't send your decision. Try again.", entry.title),
            variant: "danger",
          });
        },
      },
    );

  const skillName = (id: string) => skills.find((s) => s.id === id)?.name ?? "A skill that is gone";
  const open = p.state === "open";

  return (
    <div className="review-hire">
      <div className="review-hire__gap">
        <p className="polvo-label">The gap</p>
        <p>{h.gap}</p>
      </div>

      {editing ? (
        <div className="review-hire__form">
          <Input
            label="Name"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
          <Input
            label="Description"
            value={draft.job}
            onChange={(e) => setDraft({ ...draft, job: e.target.value })}
          />
          <Textarea
            label="System prompt"
            autosize
            rows={6}
            value={draft.instructions}
            onChange={(e) => setDraft({ ...draft, instructions: e.target.value })}
          />
          <div className="review-item__actions">
            <Button
              variant="primary"
              loading={edit.isPending}
              disabled={!dirty || !valid || pending}
              onClick={save}
            >
              Save
            </Button>
            <Button variant="ghost" disabled={pending} onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          <dl className="review-hire__draft">
            <Fact label="Name">{h.name}</Fact>
            <Fact label="Description">{h.job}</Fact>
            <Fact label="System prompt">
              <span className="review-hire__prompt">{h.instructions}</span>
            </Fact>
            <Fact label="Harness and model">
              {h.harness === null && h.model === null
                ? "Chosen by the router"
                : [h.harness ?? "Router's pick", h.model ?? "default model"].join(" · ")}
            </Fact>
            <Fact label="Skills">
              {h.skills.length ? h.skills.map(skillName).join(", ") : "None"}
            </Fact>
            <Fact label="Limits">
              <span className="polvo-num">
                {usd(h.perRunLimitUsd)} per run · {usd(h.weeklyLimitUsd)} a week
              </span>
            </Fact>
          </dl>
        </>
      )}

      <p className="review-hire__grants">
        It starts with autonomy off, can't lead, and has no credentials or folders. You add those
        yourself.
      </p>

      {p.redacted && (
        <Banner tone="warning">Some text is hidden; this proposal can't be approved.</Banner>
      )}

      {open ? (
        <div className="review-item__actions">
          <Button
            variant="primary"
            loading={busy("approve")}
            disabled={pending || dirty || p.redacted}
            onClick={() => send({ decision: "approve", reviewedHash: p.currentHash })}
          >
            Approve
          </Button>
          <Button variant="secondary" disabled={pending || editing} onClick={startEdit}>
            Edit
          </Button>
          <Button variant="secondary" disabled={pending} onClick={() => setAsking(true)}>
            Send back…
          </Button>
          <Button
            variant="danger"
            loading={busy("reject")}
            disabled={pending}
            onClick={() => send({ decision: "reject" })}
          >
            Reject
          </Button>
        </div>
      ) : (
        p.state === "approved" &&
        p.targetId && (
          <Link className="review-link" to={`/agents/${p.targetId}`}>
            Open {p.agentName ?? h.name}
          </Link>
        )
      )}

      <Dialog
        open={asking}
        onClose={() => setAsking(false)}
        title="Send back"
        footer={
          <>
            <Button variant="ghost" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={busy("request_changes")}
              disabled={!note.trim()}
              onClick={() => send({ decision: "request_changes", note: note.trim() })}
            >
              Send note
            </Button>
          </>
        }
      >
        <Textarea
          label="What should the lead change?"
          autosize
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Dialog>
    </div>
  );
}
