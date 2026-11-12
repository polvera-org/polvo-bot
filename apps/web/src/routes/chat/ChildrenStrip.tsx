import { CaretUpIcon } from "@phosphor-icons/react/dist/csr/CaretUp";
import { GitMergeIcon } from "@phosphor-icons/react/dist/csr/GitMerge";
import { StopIcon } from "@phosphor-icons/react/dist/csr/Stop";
import { TreeStructureIcon } from "@phosphor-icons/react/dist/csr/TreeStructure";
import { AgentAvatar, Button, Icon, StatusPill, useToast, type AgentAvatarState } from "@polvo/ui";
import { useState } from "react";
import { Link, useNavigate } from "react-router";

import {
  useChildren,
  useMergeChild,
  useStopChild,
  type Child,
  type ChildMergeResult,
} from "../../api";
import { useAgentLook } from "../../lib/agents";
import { safeHref } from "../../lib/links";
import {
  childStatus,
  diffWords,
  filesWords,
  mergeOutcomeWords,
  refusalWords,
} from "../../lib/children";
import { formatCost } from "./run";

import "./children.css";

type Bucket = "working" | "queued" | "you" | "merge" | "conflicts" | "pr" | "done";

const BUCKET_WORDS: Record<Bucket, string> = {
  working: "working",
  queued: "queued",
  you: "waiting on you",
  merge: "ready to merge",
  conflicts: "with conflicts",
  pr: "with a pull request open",
  done: "done",
};

function bucketOf(c: Child): Bucket {
  if (c.closed) return "done";
  switch (c.state) {
    case "running":
      return "working";
    case "queued":
      return "queued";
    case "waiting":
    case "in_review":
      return "you";
    case "reported":
      return "merge";
    case "conflicts":
      return "conflicts";
    case "pr_open":
      return "pr";
    case "merged":
    case "rejected":
    case "stopped":
    case "failed":
    case "done":
      return "done";
  }
}

/** "6 children: 1 working, 1 queued, 2 waiting on you, 1 done". */
export function childrenSummary(children: readonly Child[]): string {
  const counts = new Map<Bucket, number>();
  for (const c of children) counts.set(bucketOf(c), (counts.get(bucketOf(c)) ?? 0) + 1);
  const parts = (Object.keys(BUCKET_WORDS) as Bucket[])
    .filter((b) => counts.has(b))
    .map((b) => `${counts.get(b)} ${BUCKET_WORDS[b]}`);
  const n = children.length;
  return `${n} ${n === 1 ? "child" : "children"}: ${parts.join(", ")}`;
}

const FACE: Partial<Record<Child["state"], AgentAvatarState>> = {
  running: "working",
  waiting: "needs-you",
  in_review: "needs-you",
  conflicts: "failed",
  failed: "failed",
  reported: "done",
  done: "done",
};

const BUSY = new Set<Child["state"]>(["queued", "running", "waiting"]);

/** A child can be merged by the owner once it reported (or was stopped), unless git says no. */
const canMerge = (c: Child) =>
  !c.closed && (c.state === "reported" || c.state === "stopped") && c.kind === "stacked";

/**
 * Where a child's next step is: in the review queue when it has an open item, in its own chat
 * when it waits for an approval there (design 13.2), on GitHub when it has a pull request.
 */
function ChildLinks({ child }: { child: Child }) {
  const waiting = !child.closed && child.state === "in_review";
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

function ChildRow({ child }: { child: Child }) {
  const look = useAgentLook()(child.agentId);
  const navigate = useNavigate();
  const stop = useStopChild();
  const merge = useMergeChild();
  const { toast } = useToast();
  const status = childStatus(child.state, {
    queueAhead: child.queueAhead,
    reviewItemId: child.reviewItemId,
  });
  const checks =
    child.checks === "passed"
      ? "Checks passed"
      : child.checks === "failed"
        ? "Checks failed"
        : "No checks yet";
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

  return (
    <li
      className={`child-row${child.closed ? " child-row--closed" : ""}`}
      data-testid="child-row"
      data-state={child.state}
      aria-label={`${child.title}, ${look.name}, ${status.label}`}
    >
      <AgentAvatar seed={look.seed} size={32} state={child.closed ? "idle" : (FACE[child.state] ?? "idle")} />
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
          {child.kind === "scratch" ? null : (
            <span className={child.checks === "failed" ? "child-row__fact--warn" : undefined}>
              {checks}
              {child.checksStale ? " (older commit)" : ""}
            </span>
          )}
          {child.costMicrousd > 0 ? <span>{formatCost(child.costMicrousd)}</span> : null}
        </p>
      </div>
      <span />
      <div className="child-row__status">
        <StatusPill tone={status.tone}>{status.label}</StatusPill>
        <ChildLinks child={child} />
        <div className="child-row__actions">
          <Button size="sm" variant="ghost" onClick={() => void navigate(`/chat/${child.threadId}`)}>
            Open
          </Button>
          {child.closed ? null : (
            <>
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
              {canMerge(child) ? (
                <Button
                  size="sm"
                  variant="primary"
                  leadingIcon={<Icon icon={GitMergeIcon} size={14} />}
                  loading={merge.isPending}
                  onClick={() =>
                    merge.mutate(child.id, {
                      onSuccess: merged,
                      onError: (err) => fail(err, "Couldn't merge it. Try again."),
                    })
                  }
                >
                  Merge
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * Above the message box of a lead's chat: its children. Closed, one line says how they are
 * doing; open, a row per child with what it changed and the owner's actions. Nothing when the
 * chat has no children.
 */
export function ChildrenStrip({ threadId }: { threadId: string }) {
  const children = useChildren(threadId);
  const [open, setOpen] = useState(false);
  const list = children.data ?? [];
  if (list.length === 0) return null;
  const id = `children-${threadId}`;
  return (
    <section className="children-strip" aria-label="Children of this chat" data-testid="children-strip">
      <Button
        variant="ghost"
        className="children-strip__summary"
        leadingIcon={<Icon icon={TreeStructureIcon} size={18} />}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="children-strip__words">{childrenSummary(list)}</span>
        <Icon icon={CaretUpIcon} size={16} className="children-strip__caret" />
      </Button>
      {open ? (
        <ul className="children-strip__rows polvo-scroll" id={id} role="list">
          {list.map((c) => (
            <ChildRow key={c.id} child={c} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
