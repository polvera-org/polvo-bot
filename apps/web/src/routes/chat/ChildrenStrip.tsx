import { CaretUpIcon } from "@phosphor-icons/react/dist/csr/CaretUp";
import { GitMergeIcon } from "@phosphor-icons/react/dist/csr/GitMerge";
import { StopIcon } from "@phosphor-icons/react/dist/csr/Stop";
import { TreeStructureIcon } from "@phosphor-icons/react/dist/csr/TreeStructure";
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
  isLiveProposal,
  useChildren,
  useMergeChild,
  useStopChild,
  useThreadProposals,
  type Child,
  type ChildMergeResult,
  type Proposal,
} from "../../api";
import { useAgentLook } from "../../lib/agents";
import { safeHref } from "../../lib/links";
import {
  childNext,
  childStatus,
  childrenGroups,
  childrenLabel,
  childrenSummary,
  type ChildGroup,
  diffWords,
  filesWords,
  mergeOutcomeWords,
  needsYou,
  openChildren,
  proposalStatus,
  refusalWords,
  showsBranchFacts,
} from "../../lib/children";
import { formatCost } from "./run";

import "./children.css";

export { childrenSummary };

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

function ChildRow({ child, proposal }: { child: Child; proposal: Proposal | null }) {
  const look = useAgentLook()(child.agentId);
  const navigate = useNavigate();
  const stop = useStopChild();
  const merge = useMergeChild();
  const { toast } = useToast();
  const [closing, setClosing] = useState(false);
  const next = childNext(child, proposal);
  const proposed = proposal ? proposalStatus(proposal) : null;
  // A finished child that changed nothing is done, whatever its row says (it may have reported
  // before the server read it that way).
  const status =
    next.report && child.state === "reported"
      ? { label: "Done", tone: "done" as const }
      : childStatus(child.state, { queueAhead: child.queueAhead, reviewItemId: child.reviewItemId });
  // Its state only mirrors its pull request (in review, open): the proposal's pill says it once.
  const mirrored = proposed !== null && (child.state === "in_review" || child.state === "pr_open");
  const face = needsYou(child, proposal) ? "needs-you" : (FACE[child.state] ?? "idle");
  // Behind and checks are about a branch still going somewhere: not after its pull request ended.
  const branchFacts = showsBranchFacts(proposal);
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
  const send = (fallback: string) =>
    merge.mutate(child.id, { onSuccess: merged, onError: (err) => fail(err, fallback) });
  const close = () =>
    stop.mutate(
      { id: child.id, discard: true },
      {
        onSuccess: () => {
          setClosing(false);
          toast({ title: `Closed ${child.title}.`, variant: "info" });
        },
        onError: (err) => {
          setClosing(false);
          fail(err, "Couldn't close it. Try again.");
        },
      },
    );

  return (
    <li
      className="child-row"
      data-testid="child-row"
      data-state={child.state}
      aria-label={`${child.title}, ${look.name}, ${mirrored && proposed ? `pull request: ${proposed.label}` : status.label}`}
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
          {branchFacts && child.behind > 0 ? (
            <span className="child-row__fact--warn">{child.behind} behind</span>
          ) : null}
          {child.kind === "scratch" || next.report || !branchFacts ? null : (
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
        {mirrored ? null : <StatusPill tone={status.tone}>{status.label}</StatusPill>}
        {proposed ? (
          <StatusPill tone={proposed.tone} data-testid="child-proposal">
            Pull request: {proposed.label}
          </StatusPill>
        ) : null}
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
            <Button size="sm" variant="secondary" onClick={() => setClosing(true)}>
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
        onClose={() => setClosing(false)}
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

/** Faces shown per count before "+N". A phone's CSS shows two and no +N (the number counts). */
const FACES = 3;
const FACE_BOX = { width: "var(--children-strip-face)", height: "var(--children-strip-face)" };

/** One count of the summary: its agents' faces, overlapping, then "2 working" ("2" on a phone). */
function GroupFaces({ group }: { group: ChildGroup }) {
  const lookOf = useAgentLook();
  const shown = group.agents.slice(0, FACES);
  const more = group.agents.length - shown.length;
  return (
    <span className="children-strip__group">
      <span
        className="children-strip__faces"
        data-testid="children-strip-faces"
        title={group.agents.map((a) => a.name).join(", ")}
        aria-hidden
      >
        {shown.map((a) => (
          <AgentAvatar
            key={a.id}
            seed={lookOf(a.id).seed}
            size={20}
            className="children-strip__face"
            // Its size inline is 20px; the strip's CSS makes it smaller on a phone.
            style={FACE_BOX}
          />
        ))}
        {more > 0 ? (
          <span className="children-strip__more" data-testid="children-strip-more">
            +{more}
          </span>
        ) : null}
      </span>
      <span className="children-strip__count" data-testid="children-strip-count">
        <span className="children-strip__number">{group.count}</span>{" "}
        <span className="children-strip__label">{group.words}</span>
      </span>
    </span>
  );
}

/**
 * Above the message box of a lead's chat: its children (the web calls them helpers). Closed, one
 * line says how they are doing; open, a row per child with what it changed, what happens next and
 * the owner's actions. Closed children are left out; nothing when none is open.
 */
export function ChildrenStrip({ threadId }: { threadId: string }) {
  const children = useChildren(threadId);
  // Closed children are left out: only closed ones, and there is no strip.
  const list = openChildren(children.data ?? []);
  const proposals = useThreadProposals(threadId, list.length > 0);
  // Each child's live pull request proposal on this chat, if it has one; else its last one.
  const proposalOf = (c: Child): Proposal | null => {
    const mine = (proposals.data ?? []).filter(
      (p) => p.childId === c.id || p.source.threadId === c.threadId,
    );
    return mine.find(isLiveProposal) ?? mine[0] ?? null;
  };
  // The strip goes with the last open child, and whether it was expanded goes with it: the next
  // helper brings it back as one line.
  if (list.length === 0) return null;
  return <StripBody threadId={threadId} list={list} proposalOf={proposalOf} />;
}

/** The strip itself, mounted only while a child is open, so it always comes back collapsed. */
function StripBody({
  threadId,
  list,
  proposalOf,
}: {
  threadId: string;
  list: Child[];
  proposalOf: (c: Child) => Proposal | null;
}) {
  const [open, setOpen] = useState(false);
  const id = `children-${threadId}`;
  return (
    <section className="children-strip" aria-label="Helpers of this chat" data-testid="children-strip">
      <Button
        variant="ghost"
        className="children-strip__summary"
        leadingIcon={<Icon icon={TreeStructureIcon} size={18} />}
        aria-label={childrenLabel(list, proposalOf)}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="children-strip__words">
          {childrenGroups(list, proposalOf).map((g) => (
            <GroupFaces key={g.words} group={g} />
          ))}
        </span>
        <Icon icon={CaretUpIcon} size={16} className="children-strip__caret" />
      </Button>
      {open ? (
        <ul className="children-strip__rows polvo-scroll" id={id} role="list">
          {list.map((c) => (
            <ChildRow key={c.id} child={c} proposal={proposalOf(c)} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
