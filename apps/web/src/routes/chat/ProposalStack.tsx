import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { ArrowsClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowsClockwise";
import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUpRight";
import { CaretUpIcon } from "@phosphor-icons/react/dist/csr/CaretUp";
import { GitDiffIcon } from "@phosphor-icons/react/dist/csr/GitDiff";
import { GitPullRequestIcon } from "@phosphor-icons/react/dist/csr/GitPullRequest";
import { StackIcon } from "@phosphor-icons/react/dist/csr/Stack";
import { Button, ConfirmDialog, Icon, ScrollArea, StatusPill, useToast } from "@polvo/ui";
import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";

import {
  errorMessage,
  isLiveProposal,
  seenOf,
  useApproveProposalStack,
  useDecideProposal,
  useProposeFromThread,
  useSyncProposal,
  useThreadProposals,
  type Proposal,
  type ProposalStackResult,
} from "../../api";
import {
  filesWords,
  proposalOutcomeWords,
  proposalReasonWords,
  proposalStatus,
  proposalsSummary,
  proposalWaits,
} from "../../lib/children";
import { safeHref } from "../../lib/links";
import { EditProposal, RejectProposal } from "./ProposalDialogs";
import { ProposalChangesSheet } from "./sheets";

import "./proposals.css";

/*
 * Pull request proposals (pr-proposals design 2.8): what a chat's agents (or the owner) asked to
 * send out as pull requests, and the owner's say on each. Nothing leaves the machine until the
 * owner approves. The card shows exactly what goes out: the branch and where it goes, the title
 * and the description as they will be sent, the numbers, the warnings. An agent wrote that text,
 * so it is printed as plain text, never as links or markdown.
 */

/** A pull request's address, only when it is a plain `https:` link. */
const httpsHref = (url: string | null) => {
  const href = safeHref(url);
  return href && /^https:\/\//i.test(href) ? href : undefined;
};

/** Where it goes out from: its `polvo/*` branch once it has one, else the chat's own. */
const headOf = (p: Proposal) => p.remoteBranch ?? p.branch;

/** Approve can send it now: proposed, or open with new commits. (A failed one is retried.) */
const approvable = (p: Proposal) => p.state === "proposed" || (p.state === "open" && p.unpushed);

/** Bottom of the stack first, up to `top`, within `list`. */
function chainTo(list: readonly Proposal[], top: Proposal): Proposal[] {
  const byId = new Map(list.map((p) => [p.id, p]));
  const chain: Proposal[] = [];
  const seen = new Set<string>();
  for (let p: Proposal | undefined = top; p && !seen.has(p.id); p = byId.get(p.parentId ?? "")) {
    seen.add(p.id);
    chain.unshift(p);
  }
  return chain;
}

/** How far up a stack each one sits: 0 at the bottom. */
function levelsOf(list: readonly Proposal[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of list) out.set(p.id, chainTo(list, p).length - 1);
  return out;
}

/**
 * The stacks with two or more to send: "Approve stack" sends them bottom-up, up to the top
 * one (`POST /api/proposals/:top/approve-stack`). What it would send is listed before it does.
 */
export function stacksToApprove(live: readonly Proposal[]): { top: Proposal; goes: Proposal[] }[] {
  const below = new Set(live.map((p) => p.parentId).filter(Boolean));
  return live
    .filter((p) => !below.has(p.id))
    .map((top) => ({
      top,
      goes: chainTo(live, top).filter((p) => approvable(p) || p.state === "failed"),
    }))
    .filter((s) => s.goes.length >= 2);
}

/** What a stack approval did, in one toast. */
function stackOutcome(res: ProposalStackResult): {
  title: string;
  variant: "success" | "info" | "warning";
} {
  const moved = res.items.find((r) => r.outcome === "changed");
  if (moved)
    return {
      title: `${moved.proposal.title} changed since you looked, so it and the ones above it did not go out. Look at it again. The ones under it are approved.`,
      variant: "warning",
    };
  const n = res.items.length;
  return { title: `Approved ${n}. They go out bottom first.`, variant: "success" };
}

/**
 * Above the message box of a lead's chat, and of a chat that proposed its own work: its pull
 * request proposals. Closed, one line says how they stand; open, the stack bottom first, then the
 * ones that ended. Nothing when the chat has none.
 */
export function ProposalStack({ threadId }: { threadId: string }) {
  const proposals = useThreadProposals(threadId);
  const [params] = useSearchParams();
  // The child's chat links here with `?prs=open`, so the stack opens where it was pointed to.
  const [open, setOpen] = useState(params.get("prs") === "open");
  const [confirming, setConfirming] = useState<{ top: Proposal; goes: Proposal[] } | null>(null);
  const approveStack = useApproveProposalStack();
  const { toast } = useToast();
  const list = proposals.data ?? [];
  // The server answers its lead's stack for a child's chat: this strip is for the lead's only.
  const mine = list.filter((p) => p.leadThreadId === threadId);
  if (mine.length === 0) return null;
  const live = mine.filter(isLiveProposal);
  const ended = mine.filter((p) => !isLiveProposal(p));
  const levels = levelsOf(live);
  const byId = new Map(mine.map((p) => [p.id, p]));
  const stacks = stacksToApprove(live);
  const id = `proposals-${threadId}`;
  const waiting = live.some(proposalWaits);

  const sendStack = () => {
    if (!confirming) return;
    // Each for what its card showed when "Approve stack" was pressed: one that changed since is
    // `changed`, and nothing above it goes.
    const items = confirming.goes.map((p) => ({ id: p.id, ...seenOf(p) }));
    approveStack.mutate(
      { id: confirming.top.id, items },
      {
        onSuccess: (res) => {
          setConfirming(null);
          toast(stackOutcome(res));
        },
        onError: (err) => {
          setConfirming(null);
          toast({
            title: errorMessage(err, "Couldn't approve the stack. Try again."),
            variant: "danger",
          });
        },
      },
    );
  };

  return (
    <section
      className={`proposal-stack${waiting ? " proposal-stack--needs" : ""}`}
      aria-label="Pull requests of this chat"
      data-testid="proposal-stack"
    >
      <Button
        variant="ghost"
        className="proposal-stack__summary"
        leadingIcon={<Icon icon={GitPullRequestIcon} size={18} />}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="proposal-stack__words">{proposalsSummary(mine)}</span>
        <Icon icon={CaretUpIcon} size={16} className="proposal-stack__caret" />
      </Button>
      {open ? (
        <div className="proposal-stack__body polvo-scroll" id={id}>
          {stacks.length > 0 ? (
            <div className="proposal-stack__bar">
              {stacks.map((s) => (
                <Button
                  key={s.top.id}
                  size="sm"
                  variant="primary"
                  leadingIcon={<Icon icon={StackIcon} size={14} />}
                  onClick={() => setConfirming(s)}
                >
                  {stacks.length === 1 ? "Approve stack" : `Approve stack up to ${s.top.title}`}
                </Button>
              ))}
            </div>
          ) : null}
          {live.length > 0 ? (
            <ol className="proposal-stack__rows" aria-label="Bottom of the stack first">
              {live.map((p) => (
                <li
                  key={p.id}
                  className="proposal-stack__row"
                  style={{
                    ["--proposal-level" as string]: String(Math.min(levels.get(p.id) ?? 0, 4)),
                  }}
                >
                  <ProposalCard
                    proposal={p}
                    lower={p.parentId ? (byId.get(p.parentId) ?? null) : null}
                    hereId={threadId}
                  />
                </li>
              ))}
            </ol>
          ) : null}
          {ended.length > 0 ? (
            <>
              <h3 className="proposal-stack__ended polvo-label">Ended</h3>
              <ul className="proposal-stack__rows" aria-label="Ended">
                {ended.map((p) => (
                  <li key={p.id} className="proposal-stack__row">
                    <EndedRow proposal={p} />
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        onConfirm={sendStack}
        loading={approveStack.isPending}
        tone="primary"
        title={`Approve these ${confirming?.goes.length ?? 0} pull requests?`}
        description="They go out bottom first, each for the commit its card shows. The upper ones wait until the one under them is open."
        confirmLabel={`Approve ${confirming?.goes.length ?? 0}`}
      >
        {confirming ? (
          <>
            <ol className="proposal-confirm__list">
              {confirming.goes.map((p) => (
                <li key={p.id}>
                  <span className="proposal-confirm__title">{p.title}</span>
                  <span className="proposal-confirm__branch">
                    {headOf(p)} → {p.baseBranch}
                  </span>
                </li>
              ))}
            </ol>
            <p className="proposal-confirm__note">
              When a lower pull request merges, the one on top of it switches its base to where the
              lower one went, by itself. That moves no code.
            </p>
          </>
        ) : null}
      </ConfirmDialog>
    </section>
  );
}

/** One that ended: its title, how it ended, its pull request. */
function EndedRow({ proposal: p }: { proposal: Proposal }) {
  const status = proposalStatus(p);
  return (
    <div className="proposal proposal--ended" data-testid="proposal" data-state={p.state}>
      <div className="proposal__head">
        <span className="proposal__title">{p.title}</span>
        <StatusPill tone={status.tone}>{status.label}</StatusPill>
      </div>
      <PrLink proposal={p} />
    </div>
  );
}

/** Its pull request on GitHub, when it has one with a plain `https:` address. */
function PrLink({ proposal: p }: { proposal: Proposal }) {
  const href = httpsHref(p.prUrl);
  if (!href) return null;
  return (
    <a className="proposal__link" href={href} target="_blank" rel="noreferrer">
      Pull request{p.prNumber ? ` #${p.prNumber}` : ""} <Icon icon={ArrowUpRightIcon} size={14} />
    </a>
  );
}

type Lower = Pick<Proposal, "title" | "baseBranch"> & Partial<Pick<Proposal, "state" | "unpushed">>;

/** The lower one's pull request is open but its new commits wait: what sits on it waits for those. */
const lowerWaits = (lower: Lower | null | undefined) =>
  !!lower && lower.state === "open" && lower.unpushed === true;

/** What goes out: from which branch to which, how much, in which folder, what to watch for. */
function Facts({ proposal: p, lower }: { proposal: Proposal; lower: Lower | null }) {
  const lines = `${p.lines.toLocaleString("en-US")} ${p.lines === 1 ? "line" : "lines"}`;
  const warnings = p.reasons.map((r) => proposalReasonWords(r, p));
  return (
    <dl className="proposal__facts">
      <div>
        <dt>Branch</dt>
        <dd>
          <span className="proposal__mono">
            {headOf(p)} → {p.baseBranch}
          </span>
          {p.baseKind === "stack"
            ? ` · on top of ${lower?.title ?? "the pull request under it"}`
            : ""}
        </dd>
      </div>
      <div>
        <dt>Changes</dt>
        <dd>
          {filesWords(p.files)}, {lines}
          {p.draft ? " · draft" : ""}
        </dd>
      </div>
      {p.workspaceName ? (
        <div>
          <dt>Folder</dt>
          <dd>{p.workspaceName}</dd>
        </div>
      ) : null}
      {warnings.length > 0 ? (
        <div>
          <dt>Warnings</dt>
          <dd>{warnings.join("; ")}</dd>
        </div>
      ) : null}
    </dl>
  );
}

/** What went wrong, why it cannot go, and the owner's note. */
function Notes({ proposal: p, lower }: { proposal: Proposal; lower: Lower | null }) {
  return (
    <>
      {p.state === "failed" ? (
        <p className="proposal__problem">{p.error ?? "The push or the pull request failed."}</p>
      ) : null}
      {p.state === "blocked" ? (
        <p className="proposal__problem">
          The pull request under it will not land, so this one cannot go on top of it. Propose it on{" "}
          {lower?.baseBranch ?? "the folder's base branch"} instead: it then also carries the
          changes of the one under it. Or reject it.
        </p>
      ) : null}
      {p.note ? <p className="proposal__note">{p.note}</p> : null}
    </>
  );
}

/**
 * One proposal: what goes out, from where, to where, and the owner's buttons for its state. Used
 * in the chat's stack and on the review page (`inQueue`: the entry has its own title and pill).
 */
export function ProposalCard({
  proposal: p,
  lower,
  hereId,
  inQueue = false,
  onDecided,
}: {
  proposal: Proposal;
  /** The one it sits on, when it is stacked. */
  lower?: Lower | null;
  /** The chat on screen: the source link is left out when it is this chat. */
  hereId?: string;
  inQueue?: boolean;
  onDecided?: () => void;
}) {
  const status = proposalStatus(p);
  const by =
    p.textBy === "agent"
      ? `Written by ${p.source.agentName ?? "an agent"}. Unverified.`
      : p.proposedBy === "agent"
        ? `Proposed by ${p.source.agentName ?? "an agent"}, with your text.`
        : "Proposed by you.";
  return (
    <div
      className={`proposal${status.tone === "failed" ? " proposal--problem" : ""}`}
      data-testid="proposal"
      data-state={p.state}
    >
      {inQueue ? null : (
        <div className="proposal__head">
          <h3 className="proposal__title">{p.title}</h3>
          <StatusPill tone={status.tone}>{status.label}</StatusPill>
        </div>
      )}
      <p className="proposal__by">
        {by}
        {p.source.threadId !== hereId ? (
          <>
            {" From "}
            <Link className="proposal__link" to={`/chat/${p.source.threadId}`}>
              {p.source.title}
            </Link>
            .
          </>
        ) : null}
      </p>
      <Facts proposal={p} lower={lower ?? null} />
      {p.baseKind === "stack" && lower && ["proposed", "approved", "failed"].includes(p.state) ? (
        <p className="proposal__note">
          {lowerWaits(lower)
            ? `It goes out after the new commits of ${lower.title} are sent: approve those first.`
            : `It goes out after ${lower.title} is open.`}{" "}
          When {lower.title} merges, this one switches its base to {lower.baseBranch} by itself.
        </p>
      ) : null}
      {/* As it will be sent, lines kept. Plain text: an agent wrote it. */}
      {p.body.trim() ? (
        <ScrollArea
          maxHeight={220}
          className="proposal__body"
          tabIndex={0}
          role="region"
          aria-label={`Description of ${p.title}`}
        >
          {p.body}
        </ScrollArea>
      ) : (
        <p className="proposal__note">No description.</p>
      )}
      <Notes proposal={p} lower={lower ?? null} />
      <PrLink proposal={p} />
      <ProposalActions proposal={p} lower={lower ?? null} onDecided={onDecided} />
    </div>
  );
}

/** The owner's buttons for a proposal, by its state. */
function ProposalActions({
  proposal: p,
  lower,
  onDecided,
}: {
  proposal: Proposal;
  lower: Lower | null;
  onDecided?: () => void;
}) {
  const decide = useDecideProposal();
  const propose = useProposeFromThread();
  const sync = useSyncProposal();
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [viewing, setViewing] = useState(false);
  const busy = decide.isPending || propose.isPending || sync.isPending;
  const fail = (err: unknown, fallback: string) =>
    toast({ title: errorMessage(err, fallback), variant: "danger" });

  // The approval is for this card as drawn: its commit and its text. Another one is `changed`.
  const run = (decision: "approve" | "retry", fallback: string) =>
    decide.mutate(
      { id: p.id, decision, ...seenOf(p) },
      {
        onSuccess: (res) => {
          toast(
            res.outcome === "waiting_parent" && lower && lowerWaits(lower)
              ? {
                  title: `Approved. It goes out after the new commits of ${lower.title} are sent: approve those first.`,
                  variant: "info",
                }
              : proposalOutcomeWords(res.outcome),
          );
          onDecided?.();
        },
        onError: (err) => fail(err, fallback),
      },
    );
  const onBase = () =>
    propose.mutate(
      { threadId: p.source.threadId, workspaceId: p.workspaceId, stack: "none" },
      {
        onSuccess: (next) => {
          toast({
            title: `Proposed on ${next.baseBranch}. It waits for your OK.`,
            variant: "success",
          });
          onDecided?.();
        },
        onError: (err) => fail(err, "Couldn't propose it again. Try again."),
      },
    );

  const pending = (d: "approve" | "retry" | "reject") =>
    decide.isPending && decide.variables?.decision === d;
  let buttons: ReactNode = null;
  switch (p.state) {
    case "proposed":
      buttons = (
        <>
          <Button
            size="sm"
            variant="primary"
            loading={pending("approve")}
            disabled={busy}
            onClick={() => run("approve", "Couldn't approve it. Try again.")}
          >
            Approve
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setEditing(true)}>
            Edit
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setRejecting(true)}>
            Reject…
          </Button>
        </>
      );
      break;
    case "failed":
      buttons = (
        <>
          <Button
            size="sm"
            variant="primary"
            leadingIcon={<Icon icon={ArrowCounterClockwiseIcon} size={14} />}
            loading={pending("retry")}
            disabled={busy}
            onClick={() => run("retry", "Couldn't try again. Try once more in a moment.")}
          >
            Retry
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setRejecting(true)}>
            Reject…
          </Button>
        </>
      );
      break;
    case "blocked":
      buttons = (
        <>
          <Button
            size="sm"
            variant="primary"
            loading={propose.isPending}
            disabled={busy}
            onClick={onBase}
          >
            Propose on the base instead
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setRejecting(true)}>
            Reject…
          </Button>
        </>
      );
      break;
    case "open":
      // Commits landed on its branch on GitHub: they come in first, or the next push is refused.
      if (p.remoteAhead)
        buttons = (
          <Button
            size="sm"
            variant="primary"
            leadingIcon={<Icon icon={ArrowsClockwiseIcon} size={14} />}
            loading={sync.isPending}
            disabled={busy}
            onClick={() =>
              sync.mutate(p.id, {
                onSuccess: (now) =>
                  toast({
                    title: now.unpushed
                      ? "Synced with GitHub. Send the new commits when you're ready."
                      : "Synced with GitHub. This chat has what landed there.",
                    variant: "success",
                  }),
                onError: (err) => fail(err, "Couldn't sync with GitHub. Try again."),
              })
            }
          >
            Sync with GitHub
          </Button>
        );
      else if (p.unpushed)
        buttons = (
          <Button
            size="sm"
            variant="primary"
            loading={pending("approve")}
            disabled={busy}
            onClick={() => run("approve", "Couldn't send them. Try again.")}
          >
            Send the new commits
          </Button>
        );
      break;
    default:
      break;
  }
  // What it changes, as pinned: always there, before anything is approved.
  const view = (
    <Button
      size="sm"
      variant={buttons ? "ghost" : "secondary"}
      leadingIcon={<Icon icon={GitDiffIcon} size={14} />}
      onClick={() => setViewing(true)}
    >
      View changes
    </Button>
  );
  return (
    <>
      <div className="proposal__actions">
        {buttons}
        {view}
      </div>
      {p.state === "open" && p.unpushed ? (
        <p className="proposal__note">
          New commits on {p.branch} are not in the pull request yet. Sending them pushes them to{" "}
          {headOf(p)}.
        </p>
      ) : null}
      <ProposalChangesSheet open={viewing} proposal={p} onClose={() => setViewing(false)} />
      <EditProposal open={editing} proposal={p} onClose={() => setEditing(false)} />
      <RejectProposal
        open={rejecting}
        proposal={p}
        onClose={() => setRejecting(false)}
        onRejected={onDecided}
      />
    </>
  );
}
