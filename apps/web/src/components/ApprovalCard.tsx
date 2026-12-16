import type { ApprovalDetail, ApprovalDto, ApprovalStatus } from "@polvo/shared";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import { Button, Icon, useToast } from "@polvo/ui";
import { useState } from "react";

import { approvalAnsweredOf, errorMessage, useDecideApproval } from "../api";
import { formatDate } from "../lib/dates";
import { ChatCard, Facts } from "./ChatCard";

const APPROVAL_OUTCOME: Record<
  Exclude<ApprovalStatus, "pending">,
  { title: string; note: string }
> = {
  approved: { title: "You said yes", note: "Done as asked." },
  denied: { title: "You said no", note: "It was not done. Ask again when you want it." },
  expired: {
    title: "Nobody answered in time",
    note: "It was not done. Ask again if you still want it.",
  },
  cancelled: { title: "Stopped before you answered", note: "It was not done." },
};

/** What an approval card shows: from the thread, a run's stream or `GET /api/approvals/:id`. */
export interface ApprovalView {
  id: string;
  /** What it is about, when the source says (the stream does not). */
  kind?: ApprovalDto["kind"] | undefined;
  action: string;
  summary: string;
  details: readonly ApprovalDetail[];
  expiresAt: string;
  status: ApprovalStatus;
}

type Answer = "approve" | "deny" | "always";

/**
 * Allow, Not now and Always allow for one approval, with the failures every answer can meet:
 * someone (or the clock) was faster. Then the card shows the answer that was stored, not an error.
 */
export function useAnswerApproval(id: string, onAnswered?: (decision: "approve" | "deny") => void) {
  const decide = useDecideApproval();
  const { toast } = useToast();
  const [stored, setStored] = useState<ApprovalStatus | null>(null);
  const [asked, setAsked] = useState<Answer | null>(null);
  const answer = (choice: Answer) => {
    setAsked(choice);
    const decision = choice === "deny" ? "deny" : "approve";
    decide.mutate(
      { id, decision, ...(choice === "always" ? { remember: { scope: "agent" as const } } : {}) },
      {
        onSuccess: (res) => {
          setStored(res.status);
          if (res.status === "expired")
            toast({
              title: "Too late: nobody answered in time, so it was not done.",
              variant: "info",
            });
          else onAnswered?.(decision);
        },
        onError: (err) => {
          const already = approvalAnsweredOf(err);
          if (already) {
            setStored(already);
            toast({ title: "This was already answered.", variant: "info" });
            return;
          }
          toast({
            title: errorMessage(err, "Couldn't send your answer. Try again."),
            variant: "danger",
          });
        },
      },
    );
  };
  return { answer, pending: decide.isPending ? (asked ?? undefined) : undefined, stored };
}

/** "14:05" in the owner's own clock. */
const clock = (iso: string) => formatDate(iso, { hour: "2-digit", minute: "2-digit" });

/**
 * An agent wants to do something that needs your OK. Says exactly what will happen; Allow does
 * precisely that. Once answered (by you, by the clock, or by stopping the run) it stays as a
 * printed record of what was decided. Used by the chat and by the call screen; no character on it.
 */
export function ApprovalCard({
  approval,
  agentName,
  kind,
  readOnly = false,
  fit = false,
  factsId,
}: {
  approval: ApprovalView;
  /** The agent that asks, for "Always allow"'s explanation. */
  agentName: string;
  /**
   * What it is about, when the approval itself does not say. "Always allow" is offered for a tool
   * only, never a publish or a pull request.
   */
  kind?: ApprovalDto["kind"] | undefined;
  /** It cannot be answered from here (handed-off work in the chat). */
  readOnly?: boolean;
  /**
   * It fits the height it is given (the call screen): while it waits, its details scroll inside
   * it and its title and buttons stay in view.
   */
  fit?: boolean;
  /** The id of the facts list, for a control that opens and closes it. */
  factsId?: string;
}) {
  const { answer, pending, stored } = useAnswerApproval(approval.id);
  const about = approval.kind ?? kind;
  // The stream says how it ended; until it does, what the server answered us is the truth.
  const status = approval.status !== "pending" ? approval.status : (stored ?? "pending");
  if (status !== "pending") {
    const words = APPROVAL_OUTCOME[status];
    return (
      // Answered: it leaves its box and stays as a printed record of what was decided.
      <ChatCard
        testId="approval-card"
        icon={<Icon icon={status === "approved" ? CheckIcon : XIcon} size={16} />}
        title={words.title}
      >
        <p className="chat-card__literal">{approval.summary}</p>
        <p className="chat-card__note">{words.note}</p>
      </ChatCard>
    );
  }
  return (
    // The consent surface: an ink edge, the exact words, ink for Allow. No character here.
    <ChatCard
      testId="approval-card"
      consent
      scrollBody={fit}
      tone="needs"
      pill="Needs your OK"
      icon={<Icon icon={HandPalmIcon} size={14} />}
      title={approval.action}
      actions={
        readOnly ? null : (
          <>
            <Button
              variant="primary"
              loading={pending === "approve"}
              disabled={pending !== undefined}
              onClick={() => answer("approve")}
            >
              Allow
            </Button>
            <Button
              loading={pending === "deny"}
              disabled={pending !== undefined}
              onClick={() => answer("deny")}
            >
              Not now
            </Button>
            {about === "tool" ? (
              <Button
                variant="ghost"
                loading={pending === "always"}
                disabled={pending !== undefined}
                title={`Allow it, and let ${agentName} do this again without asking`}
                onClick={() => answer("always")}
              >
                Always allow
              </Button>
            ) : null}
          </>
        )
      }
    >
      {/* The safety gate: what the agent asks to do, exactly as written. Markdown could hide or
          restyle part of it (a link's address, text that looks like a heading or a note). */}
      <p className="chat-card__literal">{approval.summary}</p>
      <Facts details={approval.details} id={factsId} />
      <p className="chat-card__note">
        {readOnly
          ? "Answer this in the chat with the agent you asked."
          : `Waits for you until ${clock(approval.expiresAt)}. After that the answer is no.`}
      </p>
    </ChatCard>
  );
}
