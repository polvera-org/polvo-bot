import { PROPOSAL_BODY_MAX, PROPOSAL_TITLE_MAX } from "@polvo/shared";
import { Button, Dialog, Input, Switch, Textarea, useToast } from "@polvo/ui";
import { useState } from "react";

import { errorMessage, useDecideProposal, useUpdateProposal, type Proposal } from "../../api";
import { proposalOutcomeWords } from "../../lib/children";

/*
 * The two dialogs of a pull request proposal's card (`ProposalStack.tsx`): edit what goes out,
 * and reject it with an optional note.
 */

/** Title, description and draft, before it goes out (`PATCH /api/proposals/:id`). */
export function EditProposal({
  open,
  proposal: p,
  onClose,
}: {
  open: boolean;
  proposal: Proposal;
  onClose: () => void;
}) {
  // Mounted only while open, so it starts from what is on the card each time.
  return open ? <EditForm proposal={p} onClose={onClose} /> : null;
}

function EditForm({ proposal: p, onClose }: { proposal: Proposal; onClose: () => void }) {
  const update = useUpdateProposal();
  const { toast } = useToast();
  const [title, setTitle] = useState(p.title);
  const [body, setBody] = useState(p.body);
  const [draft, setDraft] = useState(p.draft);
  const [tried, setTried] = useState(false);
  const titleError = !title.trim()
    ? "Write a title."
    : /[\r\n]/.test(title)
      ? "The title is one line."
      : title.trim().length > PROPOSAL_TITLE_MAX
        ? `At most ${PROPOSAL_TITLE_MAX} characters.`
        : undefined;
  const bodyError =
    body.length > PROPOSAL_BODY_MAX
      ? `At most ${PROPOSAL_BODY_MAX.toLocaleString("en-US")} characters.`
      : undefined;
  const save = () => {
    setTried(true);
    if (titleError || bodyError) return;
    const patch = {
      ...(title.trim() !== p.title ? { title: title.trim() } : {}),
      ...(body !== p.body ? { body } : {}),
      ...(draft !== p.draft ? { draft } : {}),
    };
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    update.mutate(
      { id: p.id, ...patch },
      {
        onSuccess: () => {
          onClose();
          toast({ title: "Saved. It still waits for your OK.", variant: "success" });
        },
        onError: (err) =>
          toast({ title: errorMessage(err, "Couldn't save it. Try again."), variant: "danger" }),
      },
    );
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Edit the pull request"
      description="This is what goes out to GitHub when you approve it."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={update.isPending} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className="proposal-edit">
        <Input
          label="Title"
          value={title}
          maxLength={PROPOSAL_TITLE_MAX}
          error={tried ? titleError : undefined}
          onChange={(e) => setTitle(e.target.value)}
        />
        <Textarea
          label="Description"
          autosize
          rows={6}
          value={body}
          error={tried ? bodyError : undefined}
          onChange={(e) => setBody(e.target.value)}
        />
        <Switch
          label="Draft"
          description="Opens it as a draft pull request: nobody is asked to review it yet."
          checked={draft}
          onCheckedChange={setDraft}
        />
      </div>
    </Dialog>
  );
}

/** Reject, with an optional note for whoever proposed it. Nothing is pushed. */
export function RejectProposal({
  open,
  proposal: p,
  onClose,
  onRejected,
}: {
  open: boolean;
  proposal: Proposal;
  onClose: () => void;
  onRejected?: () => void;
}) {
  const decide = useDecideProposal();
  const { toast } = useToast();
  const [note, setNote] = useState("");
  const reject = () =>
    decide.mutate(
      { id: p.id, decision: "reject", ...(note.trim() ? { note: note.trim() } : {}) },
      {
        onSuccess: (res) => {
          onClose();
          setNote("");
          toast(proposalOutcomeWords(res.outcome));
          onRejected?.();
        },
        onError: (err) =>
          toast({ title: errorMessage(err, "Couldn't reject it. Try again."), variant: "danger" }),
      },
    );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Reject ${p.title}?`}
      description="Nothing is pushed. Its branch stays as it is. Any pull request proposed on top of it is blocked."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={decide.isPending} onClick={reject}>
            Reject
          </Button>
        </>
      }
    >
      <Textarea
        label="Note (optional)"
        hint="Why, in a sentence. It is kept with the proposal."
        autosize
        rows={2}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
    </Dialog>
  );
}
