import { AgentAvatar, Banner, Button, Sheet, Textarea, TypingDots } from "@polvo/ui";
import { Wand2 } from "lucide-react";
import { useRef, useState } from "react";

import { ApiError, draftSkill } from "../../../api";
import { hasChanges, lineDiff } from "./diff";
import { outlineFrom, type WizardAnswers } from "./form";

export interface Proposed {
  name: string;
  description: string;
  body: string;
}

type Proposal =
  | { status: "loading" }
  | { status: "ready"; draft: Proposed; summary: string; editing: boolean }
  | { status: "unavailable" }
  | { status: "failed" };

/**
 * "Help me write it": four plain questions in a sheet, then a drafted skill as a proposal beside
 * the owner's text. Offered, never forced. Closing at any step keeps the answers. Mine is never
 * replaced until the owner says "use this".
 */
export function Helper({
  answers,
  onAnswers,
  current,
  onUse,
}: {
  answers: WizardAnswers;
  onAnswers: (a: WizardAnswers) => void;
  /** The owner's text now, to compare a proposal against. */
  current: string;
  onUse: (draft: Proposed) => void;
}) {
  const [open, setOpen] = useState(false);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const ticket = useRef(0);
  const set = (k: keyof WizardAnswers) => (v: string) => onAnswers({ ...answers, [k]: v });

  const run = async () => {
    const mine = ++ticket.current;
    setOpen(false);
    setProposal({ status: "loading" });
    try {
      const r = await draftSkill(answers);
      if (mine !== ticket.current) return;
      setProposal({
        status: "ready",
        draft: { name: r.name, description: r.description, body: r.body },
        summary: r.summary,
        editing: false,
      });
    } catch (err) {
      if (mine !== ticket.current) return;
      const off = err instanceof ApiError && (err.code === "not_configured" || err.status === 503);
      setProposal({ status: off ? "unavailable" : "failed" });
    }
  };

  const stop = () => {
    ticket.current++;
    setProposal(null);
  };

  const useOutline = () =>
    setProposal({
      status: "ready",
      draft: outlineFrom(answers),
      summary: "A plain outline with your answers in it. Nothing was written by a model.",
      editing: false,
    });

  const replacing = current.trim() !== "";

  return (
    <>
      <Button
        size="sm"
        leadingIcon={<Wand2 />}
        disabled={proposal?.status === "loading"}
        onClick={() => setOpen(true)}
      >
        Help me write it
      </Button>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Help me write it"
        description="Answer what you can. Only the first one is needed, and you can close this any time."
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Not now
            </Button>
            <Button variant="primary" disabled={!answers.purpose.trim()} onClick={() => void run()}>
              Write a first version
            </Button>
          </>
        }
      >
        <div className="skill-editor__questions">
          <Textarea
            label="What should the agent be able to do?"
            autosize
            rows={2}
            value={answers.purpose}
            placeholder="Turn rough notes into a tidy product listing"
            onChange={(e) => set("purpose")(e.target.value)}
          />
          <Textarea
            label="What does a good result look like? (optional)"
            autosize
            rows={2}
            value={answers.goodResult}
            placeholder="A title under 60 characters and three short bullets"
            onChange={(e) => set("goodResult")(e.target.value)}
          />
          <Textarea
            label="Any rules, or things to avoid? (optional)"
            autosize
            rows={2}
            value={answers.rules}
            placeholder="Never invent a measurement. No hype words"
            onChange={(e) => set("rules")(e.target.value)}
          />
          <Textarea
            label="An example, if you have one (optional)"
            autosize
            rows={3}
            value={answers.example}
            placeholder="Paste a result you were happy with"
            onChange={(e) => set("example")(e.target.value)}
          />
        </div>
      </Sheet>

      {proposal?.status === "loading" ? (
        <div className="skill-editor__proposal" role="status">
          <AgentAvatar seed="skill-helper" size="sm" state="working" />
          <span>Writing a first version</span>
          <TypingDots />
          <Button variant="ghost" size="sm" onClick={stop}>
            Stop
          </Button>
        </div>
      ) : null}

      {proposal?.status === "unavailable" ? (
        <Banner
          tone="info"
          title="Writing help isn't switched on here"
          action={
            <Button size="sm" onClick={useOutline}>
              Use an outline
            </Button>
          }
          onDismiss={() => setProposal(null)}
        >
          It needs a key that has not been added yet. Write it yourself, or start from a plain
          outline with your answers in it.
        </Banner>
      ) : null}

      {proposal?.status === "failed" ? (
        <Banner
          tone="warning"
          title="The writing help didn't answer"
          action={
            <Button size="sm" onClick={() => void run()}>
              Try again
            </Button>
          }
          onDismiss={() => setProposal(null)}
        >
          Nothing was changed. Your text is as you left it.
        </Banner>
      ) : null}

      {proposal?.status === "ready" ? (
        <ProposalCard
          proposal={proposal}
          current={current}
          replacing={replacing}
          onEdit={(editing) => setProposal({ ...proposal, editing })}
          onText={(body) => setProposal({ ...proposal, draft: { ...proposal.draft, body } })}
          onUse={() => {
            onUse(proposal.draft);
            setProposal(null);
          }}
          onReject={() => setProposal(null)}
        />
      ) : null}
    </>
  );
}

function ProposalCard({
  proposal,
  current,
  replacing,
  onEdit,
  onText,
  onUse,
  onReject,
}: {
  proposal: Extract<Proposal, { status: "ready" }>;
  current: string;
  replacing: boolean;
  onEdit: (editing: boolean) => void;
  onText: (t: string) => void;
  onUse: () => void;
  onReject: () => void;
}) {
  const lines = replacing ? lineDiff(current, proposal.draft.body) : [];
  const showDiff = replacing && !proposal.editing && hasChanges(lines);
  return (
    <div
      className="skill-editor__proposal skill-editor__proposal--ready"
      role="group"
      aria-label="Suggestion"
    >
      <p className="skill-editor__proposal-title">A first version</p>
      <p className="skill-editor__muted">
        {proposal.summary} Yours stays as it is until you use this.
      </p>
      {proposal.editing ? (
        <Textarea
          aria-label="Edit the suggestion"
          autosize
          rows={10}
          value={proposal.draft.body}
          onChange={(e) => onText(e.target.value)}
        />
      ) : showDiff ? (
        <div className="skill-editor__diff" aria-label="Your text with the suggested changes">
          {lines.map((l, i) => (
            <p key={i} className={`skill-editor__diff-line skill-editor__diff-line--${l.kind}`}>
              {l.kind !== "same" ? (
                <span className="skill-editor__sr">
                  {l.kind === "added" ? "Added: " : "Removed: "}
                </span>
              ) : null}
              {l.text || " "}
            </p>
          ))}
        </div>
      ) : (
        <div className="skill-editor__draft">{proposal.draft.body}</div>
      )}
      <div className="skill-editor__helpers">
        <Button size="sm" variant="primary" onClick={onUse}>
          {replacing ? "Use this instead" : "Use this"}
        </Button>
        <Button size="sm" onClick={() => onEdit(!proposal.editing)}>
          {proposal.editing ? "Done editing" : "Edit it first"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onReject}>
          Not this
        </Button>
      </div>
    </div>
  );
}
