import { MagicWandIcon } from "@phosphor-icons/react/dist/csr/MagicWand";
import { Button, Icon, Sheet, Textarea } from "@polvo/ui";
import { useRef, useState } from "react";

import { draftSkill } from "../../../api";
import {
  helpIsOff,
  markOffExplained,
  OFF_OUTLINE_NOTE,
  offWasExplained,
  resetOffExplained,
  SuggestionCard,
  SuggestionWorking,
  WritingHelpFailed,
  WritingHelpOff,
} from "../../../components/WritingHelp";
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

  const startOutline = (
    summary = "A plain outline with your answers in it. Nothing was written by a model.",
  ) => setProposal({ status: "ready", draft: outlineFrom(answers), summary, editing: false });

  const run = async () => {
    const mine = ++ticket.current;
    setOpen(false);
    setProposal({ status: "loading" });
    try {
      const r = await draftSkill(answers);
      if (mine !== ticket.current) return;
      resetOffExplained();
      setProposal({
        status: "ready",
        draft: { name: r.name, description: r.description, body: r.body },
        summary: r.summary,
        editing: false,
      });
    } catch (err) {
      if (mine !== ticket.current) return;
      if (!helpIsOff(err)) setProposal({ status: "failed" });
      // Explained once already: skip the explanation and go straight to the hand-made start.
      else if (offWasExplained()) startOutline(OFF_OUTLINE_NOTE);
      else {
        markOffExplained();
        setProposal({ status: "unavailable" });
      }
    }
  };

  const stop = () => {
    ticket.current++;
    setProposal(null);
  };

  return (
    <>
      <Button
        size="sm"
        leadingIcon={<Icon icon={MagicWandIcon} />}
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
        <SuggestionWorking seed="skill-helper" label="Writing a first version" onStop={stop} />
      ) : null}

      {proposal?.status === "unavailable" ? (
        <WritingHelpOff
          onOutline={() => startOutline()}
          outlineHint="with your answers in it"
          onDismiss={() => setProposal(null)}
        />
      ) : null}

      {proposal?.status === "failed" ? (
        <WritingHelpFailed onRetry={() => void run()} onDismiss={() => setProposal(null)} />
      ) : null}

      {proposal?.status === "ready" ? (
        <SuggestionCard
          title="A first version"
          summary={proposal.summary}
          current={current}
          text={proposal.draft.body}
          editing={proposal.editing}
          rows={10}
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
