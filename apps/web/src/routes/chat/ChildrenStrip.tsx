import { GitMergeIcon } from "@phosphor-icons/react/dist/csr/GitMerge";
import { StopIcon } from "@phosphor-icons/react/dist/csr/Stop";
import {
  AgentAvatar,
  Button,
  ConfirmDialog,
  Icon,
  StatusPill,
  useToast,
  type AgentAvatarState,
} from "@polvo/ui";
import { useState } from "react";
import { Link, useNavigate } from "react-router";

import {
  useMergeChild,
  useStopChild,
  type Child,
  type ChildMergeResult,
} from "../../api";
import { useAgentLook } from "../../lib/agents";
import { safeHref } from "../../lib/links";
import {
  childNext,
  childStatus,
  diffWords,
  filesWords,
  mergeOutcomeWords,
  needsYou,
  refusalWords,
} from "../../lib/children";
import { formatCost } from "./run";

import "./children.css";

/** The face by state; "needs you" only for a real decision (`needsYou`, #499). */
const FACE: Partial<Record<Child["state"], AgentAvatarState>> = {
  running: "working",
  conflicts: "failed",
  failed: "failed",
  reported: "done",
  done: "done",
};

const BUSY = new Set<Child["state"]>(["queued", "running", "waiting"]);

/**
 * Where a child's next step is: in the review queue when it has an open item, in its own chat
 * when it waits for an approval there (design 13.2), on GitHub when it has a pull request.
 */
function ChildLinks({ child }: { child: Child }) {
  const waiting = child.state === "in_review";
  return (
    <>
      {waiting && child.reviewItemId ? (
        <Link className="child-row__link" to="/review">
          Open the review
        </Link>
      ) : null}
      {waiting && !child.reviewItemId ? (
        <Link className="child-row__link" to={`/chat/${child.threadId}`}>
          Approve in its chat
        </Link>
      ) : null}
      {safeHref(child.prUrl) ? (
        <a className="child-row__link" href={safeHref(child.prUrl)} target="_blank" rel="noreferrer">
          Pull request
        </a>
      ) : null}
    </>
  );
}

/** What closing a child does, for its dialog. */
function closeWords(child: Child, report: boolean): string {
  if (report || child.kind === "scratch")
    return "Its chat is archived and its copy removed. You can still read its report.";
  const kept = `Nothing is merged: its work stays on ${child.branch ?? "its branch"}.`;
  // Closing a row with a pull request out leaves the pull request alone (#499).
  const pr = child.prUrl ? " Its pull request stays as it is on GitHub." : "";
  return `Its chat is archived and its copy removed. ${kept}${pr}`;
}

/**
 * `onConfirmChange`: the Close confirmation opened or closed. It is portaled outside the desktop
 * Helpers popover: its clicks must not close the popover and take the confirmation with it (#62).
 */
type RowProps = { child: Child; onConfirmChange?: (open: boolean) => void };

function checksWords(checks: Child["checks"]): string {
  if (checks === "passed") return "Checks passed";
  return checks === "failed" ? "Checks failed" : "No checks yet";
}

function ChildRow({ child, onConfirmChange }: RowProps) {
  const look = useAgentLook()(child.agentId);
  const navigate = useNavigate();
  const stop = useStopChild();
  const merge = useMergeChild();
  const { toast } = useToast();
  const [closing, setClosing] = useState(false);
  const next = childNext(child);
  // A finished child that changed nothing is done, whatever its row says (it may have reported
  // before the server read it that way).
  const status =
    next.report && child.state === "reported"
      ? { label: "Done", tone: "done" as const }
      : childStatus(child.state, { queueAhead: child.queueAhead, reviewItemId: child.reviewItemId });
  const face = needsYou(child) ? "needs-you" : (FACE[child.state] ?? "idle");
  const checks = checksWords(child.checks);
  const fail = (err: unknown, fallback: string) =>
    toast({ title: refusalWords(err, fallback, child.title), variant: "danger" });
  const merged = (res: ChildMergeResult) => {
    const words = mergeOutcomeWords(res.outcome);
    // Over a limit: an item is open now. Say so and take the owner there (design 13.2).
    toast(
      res.outcome === "in_review"
        ? { ...words, action: { label: "Open the review", onClick: () => void navigate("/review") } }
        : words,
    );
  };
  const send = (fallback: string) =>
    merge.mutate(child.id, { onSuccess: merged, onError: (err) => fail(err, fallback) });
  const confirm = (open: boolean) => {
    setClosing(open);
    onConfirmChange?.(open);
  };
  // Not `mutate`'s own callbacks: the refreshed list drops this row before they run, and React
  // Query skips them once it is gone, leaving the Helpers popover held open with no toast.
  const close = () =>
    stop.mutateAsync({ id: child.id, discard: true }).then(
      () => {
        confirm(false);
        toast({ title: `Closed ${child.title}.`, variant: "info" });
      },
      (err: unknown) => {
        confirm(false);
        fail(err, "Couldn't close it. Try again.");
      },
    );

  return (
    <li
      className="child-row"
      data-testid="child-row"
      data-state={child.state}
      aria-label={`${child.title}, ${look.name}, ${status.label}`}
    >
      <AgentAvatar seed={look.seed} size={32} state={face} />
      <div className="child-row__main">
        <span className="child-row__title">
          <span className="child-row__name">{child.title}</span>
          <span className="child-row__agent">{look.name}</span>
        </span>
        <p className="child-row__facts">
          {child.branch ? <span>{child.branch}</span> : null}
          {child.files > 0 ? (
            <span>
              {filesWords(child.files)} · {diffWords(child.additions, child.deletions)}
            </span>
          ) : null}
          {child.behind > 0 ? (
            <span className="child-row__fact--warn">{child.behind} behind</span>
          ) : null}
          {child.kind === "scratch" || next.report ? null : (
            <span className={child.checks === "failed" ? "child-row__fact--warn" : undefined}>
              {checks}
              {child.checksStale ? " (older commit)" : ""}
            </span>
          )}
          {child.costMicrousd > 0 ? <span>{formatCost(child.costMicrousd)}</span> : null}
        </p>
        {next.words ? (
          <p className="child-row__next" data-testid="child-next">
            {next.words}
            {next.report ? (
              <>
                {" · "}
                <Link className="child-row__link" to={`/chat/${child.threadId}`}>
                  read its report
                </Link>
              </>
            ) : null}
          </p>
        ) : null}
      </div>
      <span />
      <div className="child-row__status">
        <StatusPill tone={status.tone}>{status.label}</StatusPill>
        <ChildLinks child={child} />
        <div className="child-row__actions">
          <Button size="sm" variant="ghost" onClick={() => void navigate(`/chat/${child.threadId}`)}>
            Open
          </Button>
          {BUSY.has(child.state) ? (
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<Icon icon={StopIcon} size={14} weight="fill" />}
              loading={stop.isPending}
              onClick={() =>
                stop.mutate(
                  { id: child.id },
                  {
                    onSuccess: () => toast({ title: `Stopped ${child.title}.`, variant: "info" }),
                    onError: (err) => fail(err, "Couldn't stop it. Try again."),
                  },
                )
              }
            >
              Stop
            </Button>
          ) : null}
          {next.close ? (
            <Button size="sm" variant="secondary" onClick={() => confirm(true)}>
              Close
            </Button>
          ) : null}
          {next.merge ? (
            <Button
              size="sm"
              variant="primary"
              leadingIcon={<Icon icon={GitMergeIcon} size={14} />}
              loading={merge.isPending}
              onClick={() => send("Couldn't merge it. Try again.")}
            >
              Merge
            </Button>
          ) : null}
        </div>
      </div>
      <ConfirmDialog
        open={closing}
        onClose={() => confirm(false)}
        onConfirm={close}
        loading={stop.isPending}
        title={`Close ${child.title}?`}
        description={closeWords(child, next.report)}
        confirmLabel="Close it"
        tone="danger"
      />
    </li>
  );
}

/** The current helper rows and every action the standalone strip had, now inside its panel. */
export function ChildrenList({
  list,
  onConfirmChange,
}: {
  list: Child[];
  onConfirmChange?: (open: boolean) => void;
}) {
  return (
    <ul className="helpers-list polvo-scroll" role="list">
      {list.map((c) => (
        <ChildRow key={c.id} child={c} onConfirmChange={onConfirmChange} />
      ))}
    </ul>
  );
}
