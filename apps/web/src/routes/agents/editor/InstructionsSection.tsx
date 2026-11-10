import {
  AgentAvatar,
  Banner,
  Button,
  Input,
  SuggestionChip,
  Textarea,
  TypingDots,
  useToast,
} from "@polvo/ui";
import { PenLine, Wand2 } from "lucide-react";
import { useRef, useState, type Ref } from "react";

import { ApiError, draftAgentInstructions, reviseAgentInstructions } from "../../../api";
import { hasChanges, lineDiff } from "./diff";
import { seedOf, starterInstructions, type EditorForm } from "./form";
import { Section } from "./Section";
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
  onBusy,
  textRef,
}: {
  form: EditorForm;
  error?: string | undefined;
  onChange: (instructions: string) => void;
  /** Tells the hero the helper is working, so the octopus looks busy. */
  onBusy: (busy: boolean) => void;
  textRef?: Ref<HTMLTextAreaElement>;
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
      const off = err instanceof ApiError && (err.code === "not_configured" || err.status === 503);
      setProposal({ status: off ? "unavailable" : "failed", kind });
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

  const useOutline = () =>
    setProposal({
      status: "ready",
      kind: "draft",
      text: starterInstructions(name, job, form.traits),
      summary:
        "A plain outline filled in with your name, job and style. Nothing was written by a model.",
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
      <Textarea
        ref={textRef}
        label="Instructions"
        autosize
        rows={8}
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
        onChange={(e) => onChange(e.target.value)}
      />

      <div className="agent-editor__helpers">
        <Button
          size="sm"
          leadingIcon={<Wand2 />}
          disabled={!canDraft || proposal?.status === "loading"}
          onClick={() => void run("draft")}
        >
          Write it for me
        </Button>
        <Button
          size="sm"
          leadingIcon={<PenLine />}
          disabled={!hasText || proposal?.status === "loading"}
          aria-expanded={asking}
          onClick={() => setAsking((a) => !a)}
        >
          Change it
        </Button>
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
        <div className="agent-editor__proposal" role="status">
          <AgentAvatar seed={seedOf(form)} size="sm" state="working" />
          <span>
            {proposal.kind === "draft" ? "Writing a first version" : "Working on your change"}
          </span>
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
            proposal.kind === "draft" ? (
              <Button size="sm" onClick={useOutline}>
                Use an outline
              </Button>
            ) : undefined
          }
          onDismiss={() => setProposal(null)}
        >
          It needs a key that has not been added yet. Write the instructions yourself above
          {proposal.kind === "draft"
            ? ", or start from a plain outline built from your name and job"
            : ""}
          .
        </Banner>
      ) : null}

      {proposal?.status === "failed" ? (
        <Banner
          tone="warning"
          title="The writing help didn't answer"
          action={
            <Button
              size="sm"
              onClick={() =>
                void run(proposal.kind, proposal.kind === "revise" ? request.trim() : undefined)
              }
            >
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
          current={form.instructions}
          traits={form.traits}
          onEdit={(editing) => setProposal({ ...proposal, editing })}
          onText={(text) => setProposal({ ...proposal, text })}
          onAccept={() => accept(proposal.text)}
          onReject={() => setProposal(null)}
        />
      ) : null}
    </Section>
  );
}

function ProposalCard({
  proposal,
  current,
  traits,
  onEdit,
  onText,
  onAccept,
  onReject,
}: {
  proposal: Extract<Proposal, { status: "ready" }>;
  current: string;
  traits: string[];
  onEdit: (editing: boolean) => void;
  onText: (text: string) => void;
  onAccept: () => void;
  onReject: () => void;
}) {
  const replacing = current.trim() !== "";
  // What "Use this" will put in: the suggestion, with the chosen style lines present.
  const result = ensureTraits(proposal.text, traits);
  const lines = replacing ? lineDiff(current, result) : [];
  const showDiff = replacing && !proposal.editing && hasChanges(lines);
  return (
    <div
      className="agent-editor__proposal agent-editor__proposal--ready"
      role="group"
      aria-label="Suggestion"
    >
      <p className="agent-editor__proposal-title">A suggestion</p>
      <p className="agent-editor__muted">
        {proposal.summary} Yours stays as it is until you use this.
      </p>
      {proposal.editing ? (
        <Textarea
          aria-label="Edit the suggestion"
          autosize
          rows={8}
          value={proposal.text}
          onChange={(e) => onText(e.target.value)}
        />
      ) : showDiff ? (
        <div className="agent-editor__diff" aria-label="Your text with the suggested changes">
          {lines.map((l, i) => (
            <p key={i} className={`agent-editor__diff-line agent-editor__diff-line--${l.kind}`}>
              {l.kind !== "same" ? (
                <span className="agent-editor__sr">
                  {l.kind === "added" ? "Added: " : "Removed: "}
                </span>
              ) : null}
              {l.text || " "}
            </p>
          ))}
        </div>
      ) : (
        <div className="agent-editor__draft">{result}</div>
      )}
      <div className="agent-editor__helpers">
        <Button size="sm" variant="primary" onClick={onAccept}>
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
