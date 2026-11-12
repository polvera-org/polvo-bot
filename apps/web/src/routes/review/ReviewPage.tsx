import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUpRight";
import { GitBranchIcon } from "@phosphor-icons/react/dist/csr/GitBranch";
import { ListChecksIcon } from "@phosphor-icons/react/dist/csr/ListChecks";
import {
  AgentAvatar,
  Button,
  Dialog,
  Icon,
  StatusPill,
  Textarea,
  useToast,
} from "@polvo/ui";
import { useState } from "react";
import { Link } from "react-router";

import {
  ApiError,
  useChildren,
  useDecideReview,
  useReview,
  useSpaceSettings,
  type ReviewItem,
} from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { useAgentLook } from "../../lib/agents";
import {
  diffWords,
  filesWords,
  mergeOutcomeWords,
  reasonWords,
  refusalWords,
  type Limits,
} from "../../lib/children";
import { relativeDay } from "../../lib/dates";
import { safeHref } from "../../lib/links";

import "./review.css";

/**
 * Route `/review`: what waits for the owner's decision. A child's merge that is past a limit or
 * touches a sensitive path (approve, reject, send back with a note), and an independent child's
 * pull request to tick off when it is merged on GitHub. Oldest first.
 */
export function ReviewPage() {
  const review = useReview();
  const settings = useSpaceSettings().data;
  const limits: Limits = {
    mergeMaxLines: settings?.mergeMaxLines ?? 1000,
    mergeMaxFiles: settings?.mergeMaxFiles ?? 25,
  };
  return (
    <PageScaffold
      title="Review"
      description="Work your agents finished that needs your decision before it lands. Nothing here merges until you say so."
    >
      <QueryView
        query={review}
        label="the review queue"
        isEmpty={(d) => d.items.length === 0}
        empty={{
          icon: <Icon icon={ListChecksIcon} size={40} />,
          title: "Nothing to review",
          description:
            "When a lead's child changes more than the limits allow, or touches a sensitive file, it waits here for you.",
        }}
      >
        {(d) => (
          <ol className="review-list" aria-label="Waiting for your decision">
            {d.items.map((item) => (
              <ReviewEntry key={item.id} item={item} limits={limits} />
            ))}
          </ol>
        )}
      </QueryView>
    </PageScaffold>
  );
}

/** One item, printed on the page: what it is, why it is here, how big, and the decision. */
function ReviewEntry({ item, limits }: { item: ReviewItem; limits: Limits }) {
  const look = useAgentLook();
  const agent = look(item.child.agentId);
  // The child's +/- lines come from the lead's children (the item carries the total only).
  const child = useChildren(item.lead.threadId).data?.find((c) => c.id === item.child.id);
  const decide = useDecideReview();
  const { toast } = useToast();
  const [sending, setSending] = useState(false);
  const pr = item.kind === "pull_request";
  const approved = item.state === "approved";

  const run = (decision: "approve" | "reject" | "done", done: string) =>
    decide.mutate(
      { id: item.id, decision },
      {
        // An approve says what the merge did (it can wait for the lead's turn, or meet conflicts).
        onSuccess: (res) =>
          toast(
            res.outcome && res.outcome !== "merged"
              ? mergeOutcomeWords(res.outcome)
              : { title: done, variant: "success" },
          ),
        onError: (err) =>
          toast({
            title: refusalWords(err, "Couldn't do that. Try again.", item.child.title),
            variant: "danger",
          }),
      },
    );

  return (
    <li className="review-item" data-testid="review-item" aria-labelledby={`review-${item.id}`}>
      <div className="review-item__head">
        <AgentAvatar seed={agent.seed} size={40} />
        <div className="review-item__what">
          <p className="review-item__kind polvo-label">
            {pr ? "Pull request" : `Merge into ${item.lead.title}`} · {relativeDay(item.createdAt)}
          </p>
          <h2 className="review-item__title" id={`review-${item.id}`}>
            {item.child.title}
          </h2>
          <p className="review-item__by">
            {item.child.agentName}, for {item.lead.agentName}
            {item.workspaceName ? ` · in ${item.workspaceName}` : ""}
          </p>
        </div>
        {approved ? (
          <StatusPill tone="done">Approved, merging</StatusPill>
        ) : (
          <StatusPill tone="needs">Needs you</StatusPill>
        )}
      </div>

      <ul className="review-item__why" aria-label="Why it is here">
        {item.reasons.map((r) => (
          <li key={r}>{reasonWords(r, item, limits)}</li>
        ))}
      </ul>

      <p className="review-item__size" data-testid="review-size">
        <span>{filesWords(item.files)}</span>
        <span>{item.lines.toLocaleString("en-US")} lines</span>
        {child ? <span className="review-item__diff">{diffWords(child.additions, child.deletions)}</span> : null}
        {item.child.branch ? (
          <span className="review-item__branch">
            <Icon icon={GitBranchIcon} size={14} /> {item.child.branch}
          </span>
        ) : null}
      </p>

      <p className="review-item__links">
        <Link className="review-link" to={`/chat/${item.child.threadId}`}>
          Open {item.child.agentName}'s chat <Icon icon={ArrowUpRightIcon} size={14} />
        </Link>
        <Link className="review-link" to={`/chat/${item.lead.threadId}`}>
          Open the lead's chat <Icon icon={ArrowUpRightIcon} size={14} />
        </Link>
        {safeHref(item.prUrl) ? (
          <a className="review-link" href={safeHref(item.prUrl)} target="_blank" rel="noreferrer">
            Open the pull request <Icon icon={ArrowSquareOutIcon} size={14} />
          </a>
        ) : null}
      </p>

      {approved ? null : (
        <div className="review-item__actions">
          {pr ? (
            <Button
              variant="primary"
              loading={decide.isPending}
              onClick={() => run("done", "Marked as done.")}
            >
              Done
            </Button>
          ) : (
            <>
              <Button
                variant="primary"
                loading={decide.isPending && decide.variables?.decision === "approve"}
                disabled={decide.isPending}
                onClick={() => run("approve", `Merged into ${item.lead.title}.`)}
              >
                Approve and merge
              </Button>
              <Button variant="secondary" disabled={decide.isPending} onClick={() => setSending(true)}>
                Send back…
              </Button>
              <Button
                variant="danger"
                loading={decide.isPending && decide.variables?.decision === "reject"}
                disabled={decide.isPending}
                onClick={() => run("reject", "Rejected. The branch is kept.")}
              >
                Reject
              </Button>
            </>
          )}
        </div>
      )}

      <SendBack
        open={sending}
        item={item}
        busy={decide.isPending}
        onClose={() => setSending(false)}
        onSend={(note) =>
          decide.mutate(
            { id: item.id, decision: "send_back", note },
            {
              onSuccess: () => {
                setSending(false);
                toast({ title: `Sent back to ${item.child.agentName}.`, variant: "success" });
              },
              onError: (err) =>
                toast({ title: sendBackRefusal(err, item.child.title), variant: "danger" }),
            },
          )
        }
      />
    </li>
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
  item,
  busy,
  onClose,
  onSend,
}: {
  open: boolean;
  item: ReviewItem;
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
      title={`Send "${item.child.title}" back?`}
      description={`${item.child.agentName} gets your note as a message and works on it again. ${item.lead.agentName} is told.`}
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
