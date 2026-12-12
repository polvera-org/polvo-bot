import { GitMergeIcon } from "@phosphor-icons/react/dist/csr/GitMerge";
import { GITHUB_ANSWER_NOTE_MAX, type ApprovalStatus } from "@polvo/shared";
import {
  Button,
  ConfirmDialog,
  Dialog,
  Icon,
  SegmentedControl,
  Textarea,
  useToast,
} from "@polvo/ui";
import { useState, type ReactNode } from "react";

import {
  ApiError,
  approvalAnsweredOf,
  errorMessage,
  useDecideApproval,
  useDecideProposal,
  useDecideReview,
  useInvalidateSpace,
  useMergeChild,
  useProposal,
  useStopChild,
  type ChildMergeResult,
  type QueueEntry,
} from "../../api";
import {
  retryGithubAnswerPost,
  useAnswerGithubQuestion,
  useDismissGithubRun,
  useReviewGithubPullAgain,
} from "../../api/github";
import { UNKNOWN_AGENT, useAgentLook } from "../../lib/agents";
import { mergeOutcomeWords, proposalOutcomeWords, refusalWords } from "../../lib/children";
import { ProposalCard } from "../chat/ProposalStack";

/*
 * The buttons of a queue entry. The queue only reads: each decision goes to the route of the
 * entry's kind, with its `sourceId` (`packages/shared/src/review.ts`), through the same hooks the
 * chats use.
 */

/** The entry's buttons, wired to the route of its kind. */
export function Actions({ entry, onDecided }: { entry: QueueEntry; onDecided?: () => void }) {
  if (entry.actions.length === 0) return null;
  switch (entry.kind) {
    case "approval":
      return <ApprovalActions entry={entry} onDecided={onDecided} />;
    case "merge":
    case "pr_tick":
      return <ReviewActions entry={entry} onDecided={onDecided} />;
    case "ready_child":
    case "child_pr":
      return <ChildActions entry={entry} onDecided={onDecided} />;
    case "change":
    case "proposal":
      // Its card brings its own buttons: `ChangeProposalEntry`, `ProposalEntry`.
      return null;
    case "github":
      // A question is answered here; anything else that waits can be dismissed, and a stopped
      // loop run again. Merging is done on GitHub: Polvo never merges.
      if (entry.actions.includes("answer"))
        return <GithubAnswer entry={entry} onDecided={onDecided} />;
      return <GithubActions entry={entry} onDecided={onDecided} />;
  }
}

/**
 * A pull request proposal: the same card as in its lead's chat, with the same buttons
 * (`POST /api/proposals/:id/decision`, edit, propose on the base). `fallback` (the entry's facts)
 * shows until the proposal is read.
 */
export function ProposalEntry({
  entry,
  onDecided,
  fallback,
}: {
  entry: QueueEntry;
  onDecided?: () => void;
  fallback: ReactNode;
}) {
  const read = useProposal(entry.sourceId);
  const proposal = read.data;
  const lower = useProposal(proposal?.parentId ?? null).data;
  if (!proposal)
    return (
      <>
        {fallback}
        {/* The card could not be read: the entry still has its way out (#224). */}
        {read.isError && entry.actions.includes("reject") ? (
          <RejectUnread entry={entry} onDecided={onDecided} />
        ) : null}
      </>
    );
  return <ProposalCard proposal={proposal} lower={lower ?? null} inQueue onDecided={onDecided} />;
}

/** Reject, for a proposal whose card could not be read (`POST /api/proposals/:id/decision`). */
function RejectUnread({ entry, onDecided }: { entry: QueueEntry; onDecided?: () => void }) {
  const decide = useDecideProposal();
  const invalidate = useInvalidateSpace();
  const { toast } = useToast();
  return (
    <div className="review-item__actions">
      <Button
        variant="danger"
        loading={decide.isPending}
        onClick={() =>
          decide.mutate(
            { id: entry.sourceId, decision: "reject" },
            {
              onSuccess: (res) => {
                toast(proposalOutcomeWords(res.outcome));
                onDecided?.();
              },
              onError: (err) =>
                toast({
                  title: errorMessage(err, "Couldn't reject it. Try again."),
                  variant: "danger",
                }),
              onSettled: () => invalidate("review"),
            },
          )
        }
      >
        Reject
      </Button>
    </div>
  );
}

/** Allow / Not now, as the approval card in a chat (`POST /api/approvals/:id/decision`). */
function ApprovalActions({ entry, onDecided }: { entry: QueueEntry; onDecided?: () => void }) {
  const decide = useDecideApproval();
  const invalidate = useInvalidateSpace();
  const { toast } = useToast();
  const answered = (status: ApprovalStatus) => {
    // Too late is not a decision: nothing is counted, and the queue read again drops the entry.
    if (status === "expired") {
      toast({ title: "Too late: nobody answered in time, so it was not done.", variant: "info" });
      return;
    }
    if (status === "approved") toast({ title: "Allowed.", variant: "success" });
    else if (status === "denied") toast({ title: "Not done.", variant: "info" });
    onDecided?.();
  };
  const answer = (decision: "approve" | "deny") =>
    decide.mutate(
      { id: entry.sourceId, decision },
      {
        onSuccess: (res) => answered(res.status),
        onError: (err) => {
          const already = approvalAnsweredOf(err);
          if (already) {
            toast({ title: "This was already answered.", variant: "info" });
            return;
          }
          toast({
            title: errorMessage(err, "Couldn't send your answer. Try again."),
            variant: "danger",
          });
        },
        // The queue reads approvals too: read it again whatever the answer was.
        onSettled: () => invalidate("review"),
      },
    );
  return (
    <div className="review-item__actions">
      {entry.actions.includes("approve") ? (
        <Button
          variant="primary"
          loading={decide.isPending && decide.variables?.decision === "approve"}
          disabled={decide.isPending}
          onClick={() => answer("approve")}
        >
          Allow
        </Button>
      ) : null}
      {entry.actions.includes("deny") ? (
        <Button
          variant="secondary"
          loading={decide.isPending && decide.variables?.decision === "deny"}
          disabled={decide.isPending}
          onClick={() => answer("deny")}
        >
          Not now
        </Button>
      ) : null}
    </div>
  );
}

/**
 * A review item: approve, send back with a note, or reject a child's merge; tick off a pull
 * request with done (`POST /api/review/:id/decision`).
 */
function ReviewActions({ entry, onDecided }: { entry: QueueEntry; onDecided?: () => void }) {
  const decide = useDecideReview();
  const { toast } = useToast();
  const look = useAgentLook();
  const [sending, setSending] = useState(false);
  const helper = entry.from.label;
  const name = look(entry.from.agentId).name;
  const agentName = name === UNKNOWN_AGENT.name ? "The helper" : name;

  const run = (decision: "approve" | "reject" | "done", done: string) =>
    decide.mutate(
      { id: entry.sourceId, decision },
      {
        // An approve says what the merge did (it can wait for the lead's turn, or meet conflicts).
        onSuccess: (res) => {
          toast(
            res.outcome && res.outcome !== "merged"
              ? mergeOutcomeWords(res.outcome)
              : { title: done, variant: "success" },
          );
          onDecided?.();
        },
        onError: (err) =>
          toast({
            title: refusalWords(err, "Couldn't do that. Try again.", helper),
            variant: "danger",
          }),
      },
    );

  const has = (a: QueueEntry["actions"][number]) => entry.actions.includes(a);
  return (
    <>
      <div className="review-item__actions">
        {has("done") ? (
          <Button
            variant="primary"
            loading={decide.isPending}
            onClick={() => run("done", "Marked as done.")}
          >
            Done
          </Button>
        ) : null}
        {has("approve") ? (
          <Button
            variant="primary"
            loading={decide.isPending && decide.variables?.decision === "approve"}
            disabled={decide.isPending}
            onClick={() => run("approve", "Approved and merged.")}
          >
            Approve and merge
          </Button>
        ) : null}
        {has("send_back") ? (
          <Button variant="secondary" disabled={decide.isPending} onClick={() => setSending(true)}>
            Send back…
          </Button>
        ) : null}
        {has("reject") ? (
          <Button
            variant="danger"
            loading={decide.isPending && decide.variables?.decision === "reject"}
            disabled={decide.isPending}
            onClick={() => run("reject", "Rejected. The branch is kept.")}
          >
            Reject
          </Button>
        ) : null}
      </div>

      <SendBack
        open={sending}
        helper={helper}
        agentName={agentName}
        busy={decide.isPending}
        onClose={() => setSending(false)}
        onSend={(note) =>
          decide.mutate(
            { id: entry.sourceId, decision: "send_back", note },
            {
              onSuccess: () => {
                setSending(false);
                toast({
                  title: name === UNKNOWN_AGENT.name ? "Sent back." : `Sent back to ${name}.`,
                  variant: "success",
                });
                onDecided?.();
              },
              onError: (err) => toast({ title: sendBackRefusal(err, helper), variant: "danger" }),
            },
          )
        }
      />
    </>
  );
}

/**
 * A lead's child that waits without an item: merge it (a stacked one into its lead's chat, an
 * independent one asks for its pull request) or close it (`POST /api/children/:id/merge|stop`),
 * as the row in the lead's chat.
 */
function ChildActions({ entry, onDecided }: { entry: QueueEntry; onDecided?: () => void }) {
  const merge = useMergeChild();
  const stop = useStopChild();
  const { toast } = useToast();
  const [closing, setClosing] = useState(false);
  const helper = entry.from.label;
  const branch = entry.details.find((d) => d.label === "Branch")?.value;
  const pr = entry.kind === "child_pr";
  const fail = (err: unknown, fallback: string) =>
    toast({ title: refusalWords(err, fallback, helper), variant: "danger" });
  const merged = (res: ChildMergeResult) => {
    // Over a limit after all: it is an item in this queue now, on this page.
    toast(
      res.outcome === "merged"
        ? { title: `Merged ${helper}.`, variant: "success" }
        : mergeOutcomeWords(res.outcome),
    );
    onDecided?.();
  };
  const close = () =>
    stop.mutate(
      { id: entry.sourceId, discard: true },
      {
        onSuccess: () => {
          setClosing(false);
          toast({ title: `Closed ${helper}.`, variant: "info" });
          onDecided?.();
        },
        onError: (err) => {
          setClosing(false);
          fail(err, "Couldn't close it. Try again.");
        },
      },
    );

  return (
    <div className="review-item__actions">
      {entry.actions.includes("merge") ? (
        <Button
          variant="primary"
          leadingIcon={pr ? undefined : <Icon icon={GitMergeIcon} size={14} />}
          loading={merge.isPending}
          disabled={stop.isPending}
          onClick={() =>
            merge.mutate(entry.sourceId, {
              onSuccess: merged,
              onError: (err) => fail(err, "Couldn't merge it. Try again."),
            })
          }
        >
          {pr ? "Ask for its pull request" : "Merge"}
        </Button>
      ) : null}
      {entry.actions.includes("close") ? (
        <Button variant="secondary" disabled={merge.isPending} onClick={() => setClosing(true)}>
          Close
        </Button>
      ) : null}

      <ConfirmDialog
        open={closing}
        onClose={() => setClosing(false)}
        onConfirm={close}
        loading={stop.isPending}
        title={`Close ${helper}?`}
        description={`Its chat is archived and its copy removed. Nothing is merged: its work stays on ${branch ?? "its branch"}.`}
        confirmLabel="Close it"
        tone="danger"
      />
    </div>
  );
}

/** A refused send back: the server's 400 is about the note, everything else as any refusal. */
function sendBackRefusal(err: unknown, title: string): string {
  if (err instanceof ApiError && err.code === "validation_error")
    return "Write what should change. The child reads your note.";
  return refusalWords(err, "Couldn't send it back. Try again.", title);
}

/** Send back needs a note: it goes to the child as a message and starts its next run. */
function SendBack({
  open,
  helper,
  agentName,
  busy,
  onClose,
  onSend,
}: {
  open: boolean;
  helper: string;
  agentName: string;
  busy: boolean;
  onClose: () => void;
  onSend: (note: string) => void;
}) {
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const empty = note.trim() === "";
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Send "${helper}" back?`}
      description={`${agentName} gets your note as a message and works on it again. The lead is told.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => {
              setTried(true);
              if (!empty) onSend(note.trim());
            }}
          >
            Send back
          </Button>
        </>
      }
    >
      <Textarea
        label="What should change?"
        autosize
        rows={3}
        value={note}
        error={tried && empty ? "Write what should change. The child reads it." : undefined}
        onChange={(e) => setNote(e.target.value)}
      />
    </Dialog>
  );
}

/**
 * A bot's question on a pull request, answered here (github-loop design §5): pick an option (the
 * one polvo would pick comes chosen), add a note if you like, send. The answer is kept at once;
 * polvo then says it in the thread on GitHub and resolves it. When that post fails, the answer
 * stays and the toast offers to try again.
 */
function GithubAnswer({ entry, onDecided }: { entry: QueueEntry; onDecided?: () => void }) {
  const q = entry.question;
  const options = q?.options ?? [];
  const [choice, setChoice] = useState(q?.recommended ?? options[0] ?? "");
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const answer = useAnswerGithubQuestion();
  const { toast } = useToast();
  const id = entry.sourceId;
  const empty = !choice && note.trim() === "";

  const notPosted = (message: string | null) =>
    toast({
      id: `github-answer:${id}`,
      title: "Saved. Not posted on GitHub yet.",
      description: message ?? undefined,
      variant: "warning",
      duration: 0,
      action: { label: "Try again", onClick: retry },
    });
  function retry() {
    retryGithubAnswerPost(id).then(
      (res) =>
        res.posted
          ? toast({ id: `github-answer:${id}`, title: "Posted on GitHub.", variant: "success" })
          : notPosted(res.message),
      (err: unknown) => notPosted(errorMessage(err, "GitHub did not take it. Try again later.")),
    );
  }

  const send = () => {
    setTried(true);
    if (empty) return;
    answer.mutate(
      {
        id,
        body: { ...(choice ? { choice } : {}), ...(note.trim() ? { note: note.trim() } : {}) },
      },
      {
        onSuccess: (res) => {
          if (res.posted)
            toast({ title: "Answered. The fix starts from your answer.", variant: "success" });
          else notPosted(res.message);
          onDecided?.();
        },
        onError: (err) => {
          if (err instanceof ApiError && err.status === 409)
            toast({ title: errorMessage(err, "This was already answered."), variant: "info" });
          else
            toast({
              title: errorMessage(err, "Couldn't send your answer. Try again."),
              variant: "danger",
            });
        },
      },
    );
  };

  return (
    <div className="review-answer">
      {options.length > 0 ? (
        <SegmentedControl
          aria-label="Your answer"
          className="review-answer__options"
          options={options.map((o) => ({
            value: o,
            label: o === q?.recommended ? `${o} (recommended)` : o,
          }))}
          value={choice}
          onValueChange={setChoice}
        />
      ) : null}
      <Textarea
        label={options.length > 0 ? "Note (optional)" : "Your answer"}
        autosize
        rows={2}
        maxLength={GITHUB_ANSWER_NOTE_MAX}
        value={note}
        error={tried && empty ? "Write your answer." : undefined}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="review-item__actions">
        <Button variant="primary" loading={answer.isPending} onClick={send}>
          Send answer
        </Button>
      </div>
    </div>
  );
}

/**
 * A GitHub entry that waits on the owner, besides a question. "Try again" (`retry`) runs the
 * automation again on the pull request's current commit, once the owner changed what stopped it. It
 * is not a decision about a change, so it is not counted in the rhythm and plays no sound: the queue
 * is read again, and the entry moves to "Under way" once its run started. A run refused again, or
 * one that failed to start, says why and the entry stays. "Dismiss" takes the entry off the queue
 * until a new run on the pull request: a decision, so one by one moves on.
 */
function GithubActions({ entry, onDecided }: { entry: QueueEntry; onDecided?: () => void }) {
  const again = useReviewGithubPullAgain();
  const dismiss = useDismissGithubRun();
  const { toast } = useToast();
  const refused = (title: string) => toast({ title, variant: "danger" });
  const pull = entry.actions.includes("retry") ? entry.retry : undefined;
  const dismissable = entry.actions.includes("dismiss");
  if (!pull && !dismissable) return null;
  const busy = again.isPending || dismiss.isPending;
  return (
    <div className="review-item__actions">
      {pull ? (
        <Button
          variant="primary"
          loading={again.isPending}
          disabled={busy}
          onClick={() =>
            again.mutate(pull, {
              onSuccess: (runs) => {
                const stopped = runs.find((r) => r.state === "skipped" || r.state === "failed");
                if (stopped) refused(stopped.message ?? "Polvo did not run it again. The run says why.");
                else toast({ title: "Trying again.", variant: "success" });
              },
              onError: (err) => refused(errorMessage(err, "Couldn't start it again. Try again.")),
            })
          }
        >
          Try again
        </Button>
      ) : null}
      {dismissable ? (
        <Button
          variant="secondary"
          loading={dismiss.isPending}
          disabled={busy}
          onClick={() =>
            dismiss.mutate(entry.sourceId, {
              onSuccess: () => {
                toast({ title: "Dismissed.", variant: "info" });
                onDecided?.();
              },
              onError: (err) =>
                toast({ title: errorMessage(err, "Couldn't dismiss it. Try again."), variant: "danger" }),
            })
          }
        >
          Dismiss
        </Button>
      ) : null}
    </div>
  );
}
