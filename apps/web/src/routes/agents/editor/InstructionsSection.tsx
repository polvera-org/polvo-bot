import { MagicWandIcon } from "@phosphor-icons/react/dist/csr/MagicWand";
import { PencilLineIcon } from "@phosphor-icons/react/dist/csr/PencilLine";
import { Button, Icon, Input, SuggestionChip, useToast } from "@polvo/ui";
import { useRef, useState, type Ref } from "react";

import { draftAgentInstructions, reviseAgentInstructions } from "../../../api";
import { MarkdownEditor, type MarkdownEditorHandle } from "../../../components/MarkdownEditor";
import { Section } from "../../../components/Section";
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
import { PromptHistory } from "./PromptHistory";
import { seedOf, starterInstructions, type EditorForm } from "./form";
import { ensureTraits, traitLines } from "./traits";

type Kind = "draft" | "revise";

/** What the writing help is doing. The owner's own text is never touched until they accept. */
type Proposal =
  | { status: "loading"; kind: Kind }
  | { status: "ready"; kind: Kind; text: string; summary: string; editing: boolean }
  | { status: "unavailable"; kind: Kind }
  | { status: "failed"; kind: Kind };

const REVISE_IDEAS = ["Shorter", "Add a rule about tone", "Add an example"];

/**
 * Instructions: a comfortable place to write, with two kinds of help. "Write it for me" drafts
 * from the name, the job and the style; "Change it" revises what is there on a short request.
 * Either way the answer arrives as a proposal beside the owner's text, which they accept, edit
 * or turn down.
 */
export function InstructionsSection({
  form,
  error,
  onChange,
  onPending,
  onBusy,
  textRef,
  slug,
  agentId,
  savedInstructions,
}: {
  form: EditorForm;
  /** The saved agent: its prompt history is offered. Absent for a new agent. */
  agentId?: string | undefined;
  /** The saved agent's prompt, as the server has it (the form may hold unsaved text). */
  savedInstructions?: string | undefined;
  /** The saved agent's slug: what an empty seed field draws. */
  slug?: string | undefined;
  error?: string | undefined;
  onChange: (instructions: string) => void;
  /** Typed text not yet in `onChange` (long instructions only): see `MarkdownEditor`. */
  onPending: (pending: boolean) => void;
  /** Tells the hero the helper is working, so the octopus looks busy. */
  onBusy: (busy: boolean) => void;
  textRef?: Ref<MarkdownEditorHandle>;
}) {
  const { toast } = useToast();
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [asking, setAsking] = useState(false);
  const [request, setRequest] = useState("");
  const ticket = useRef(0);

  const name = form.name.trim();
  const job = form.job.trim();
  const hasText = form.instructions.trim() !== "";
  const canDraft = name !== "" && job !== "";

  const run = async (kind: Kind, ask?: string) => {
    const mine = ++ticket.current;
    setProposal({ status: "loading", kind });
    onBusy(true);
    try {
      const res =
        kind === "draft"
          ? await draftAgentInstructions({ name, job, traitLines: traitLines(form.traits) })
          : await reviseAgentInstructions({
              name,
              job,
              instructions: form.instructions,
              request: ask ?? "",
            });
      if (mine !== ticket.current) return;
      resetOffExplained();
      setProposal({
        status: "ready",
        kind,
        text: res.instructions,
        summary: res.summary,
        editing: false,
      });
      if (kind === "revise") {
        setAsking(false);
        setRequest("");
      }
    } catch (err) {
      if (mine !== ticket.current) return;
      if (!helpIsOff(err)) setProposal({ status: "failed", kind });
      // Explained once already: skip the explanation and go straight to the hand-made start.
      else if (kind === "draft" && offWasExplained()) startOutline(OFF_OUTLINE_NOTE);
      else {
        markOffExplained();
        setProposal({ status: "unavailable", kind });
      }
    } finally {
      if (mine === ticket.current) onBusy(false);
    }
  };

  const stop = () => {
    ticket.current++;
    onBusy(false);
    setProposal(null);
  };

  const accept = (text: string) => {
    const before = form.instructions;
    onChange(ensureTraits(text, form.traits));
    setProposal(null);
    toast({
      title: "Instructions updated",
      variant: "success",
      action: { label: "Undo", onClick: () => onChange(before) },
    });
  };

  const startOutline = (
    summary = "A plain outline filled in with your name, job and style. Nothing was written by a model.",
  ) =>
    setProposal({
      status: "ready",
      kind: "draft",
      text: starterInstructions(name, job, form.traits),
      summary,
      editing: false,
    });

  const submitRevise = () => {
    if (request.trim()) void run("revise", request.trim());
  };

  return (
    <Section
      id="agent-instructions"
      title="What it should know"
      description="How it should work, in your words or plain rules. It reads this at the start of every conversation."
    >
      <MarkdownEditor
        ref={textRef}
        label="Instructions"
        value={form.instructions}
        error={error}
        placeholder={
          canDraft
            ? "Write it yourself, or let polvo write a first version."
            : "Fill in the name and the job above, then polvo can write this for you."
        }
        hint={
          !hasText && canDraft
            ? "Leave it empty and polvo writes it from the job when you create the agent."
            : undefined
        }
        onChange={onChange}
        onPending={onPending}
      />

      <div className="agent-editor__helpers">
        <Button
          size="sm"
          leadingIcon={<Icon icon={MagicWandIcon} />}
          disabled={!canDraft || proposal?.status === "loading"}
          onClick={() => void run("draft")}
        >
          Write it for me
        </Button>
        <Button
          size="sm"
          leadingIcon={<Icon icon={PencilLineIcon} />}
          disabled={!hasText || proposal?.status === "loading"}
          aria-expanded={asking}
          onClick={() => setAsking((a) => !a)}
        >
          Change it
        </Button>
        {agentId && savedInstructions !== undefined ? (
          <PromptHistory agentId={agentId} saved={savedInstructions} onRestored={onChange} />
        ) : null}
        {!canDraft ? (
          <span className="agent-editor__muted">Needs a name and a job first.</span>
        ) : null}
      </div>

      {asking ? (
        <div className="agent-editor__ask">
          <Input
            label="What should change?"
            value={request}
            placeholder="Shorter, or: add a rule about tone"
            onChange={(e) => setRequest(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitRevise();
              }
            }}
          />
          <div className="agent-editor__chips">
            {REVISE_IDEAS.map((idea) => (
              <SuggestionChip key={idea} onClick={() => setRequest(idea)}>
                {idea}
              </SuggestionChip>
            ))}
          </div>
          <Button
            size="sm"
            variant="primary"
            disabled={!request.trim() || proposal?.status === "loading"}
            onClick={submitRevise}
          >
            Suggest a change
          </Button>
        </div>
      ) : null}

      {proposal?.status === "loading" ? (
        <SuggestionWorking
          seed={seedOf(form, slug)}
          label={proposal.kind === "draft" ? "Writing a first version" : "Working on your change"}
          onStop={stop}
        />
      ) : null}

      {proposal?.status === "unavailable" ? (
        <WritingHelpOff
          onOutline={proposal.kind === "draft" ? () => startOutline() : undefined}
          outlineHint="built from your name and job"
          onDismiss={() => setProposal(null)}
        />
      ) : null}

      {proposal?.status === "failed" ? (
        <WritingHelpFailed
          onRetry={() =>
            void run(proposal.kind, proposal.kind === "revise" ? request.trim() : undefined)
          }
          onDismiss={() => setProposal(null)}
        />
      ) : null}

      {proposal?.status === "ready" ? (
        <SuggestionCard
          summary={proposal.summary}
          current={form.instructions}
          text={proposal.text}
          // What "Use this" will put in: the suggestion, with the chosen style lines present.
          result={ensureTraits(proposal.text, form.traits)}
          editing={proposal.editing}
          onEdit={(editing) => setProposal({ ...proposal, editing })}
          onText={(text) => setProposal({ ...proposal, text })}
          onUse={() => accept(proposal.text)}
          onReject={() => setProposal(null)}
        />
      ) : null}
    </Section>
  );
}
