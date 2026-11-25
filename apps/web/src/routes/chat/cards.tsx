import type { ApprovalDetail, ApprovalStatus, AutomationRunDto, ReportFile } from "@polvo/shared";
import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUpRight";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { ClockIcon } from "@phosphor-icons/react/dist/csr/Clock";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { FileTextIcon } from "@phosphor-icons/react/dist/csr/FileText";
import { GitMergeIcon } from "@phosphor-icons/react/dist/csr/GitMerge";
import { GitPullRequestIcon } from "@phosphor-icons/react/dist/csr/GitPullRequest";
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { LightningIcon } from "@phosphor-icons/react/dist/csr/Lightning";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { WarningCircleIcon } from "@phosphor-icons/react/dist/csr/WarningCircle";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import {
  AgentAvatar,
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  Icon,
  IconButton,
  Markdown,
  Menu,
  MenuItem,
  ScrollArea,
  StatusPill,
  useToast,
  type StatusTone,
} from "@polvo/ui";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";

import {
  approvalAnsweredOf,
  errorMessage,
  isLiveProposal,
  needsDiscardConfirm,
  useCommitSession,
  useDecideApproval,
  useSessionActionPending,
  useDiscardSession,
  useLiveAutomationRun,
  useRefreshThread,
  useThread,
  useThreadProposals,
  type Proposal,
} from "../../api";
import { formatStamp } from "../../lib/dates";
import { safeHref } from "../../lib/links";
import { markdownToPlain } from "../../lib/plainText";
import { useChatEnv } from "./env";
import { PageCard } from "./PageCard";
import {
  formatDuration,
  type ApprovalPart,
  type CardPart,
  type DelegationPart,
  type RunView,
} from "./run";
import { changesHeadline, clock, fileVerb, plural, splitPath } from "./words";

/**
 * One thing that happened in the conversation, and what you can do about it.
 *
 * Printed on the page by default: a line that names it, tied to its details by one rule on the
 * left. No box. The box is kept for the one thing that waits on a yes or a no (`consent`): the
 * kit's consent card, an ink edge, never with a character on it.
 */
function ChatCard({
  consent = false,
  tone,
  pill,
  icon,
  title,
  children,
  actions,
  testId,
}: {
  /** It waits on the owner's yes or no: drawn as the consent card. */
  consent?: boolean;
  /** `needs` = your turn (lime), `failed` = it broke (flame). */
  tone?: "needs" | "failed";
  /** The state in a pill before (or instead of) the title: "Needs your OK". Needs a `tone`. */
  pill?: ReactNode;
  icon?: ReactNode;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  testId?: string;
}) {
  const inside = (
    <>
      <h3 className="chat-card__title">
        {pill && tone ? (
          <StatusPill tone={tone} icon={icon}>
            {pill}
            {title ? <span className="chat-sr">: </span> : null}
          </StatusPill>
        ) : icon ? (
          <span className="chat-card__icon" aria-hidden>
            {icon}
          </span>
        ) : null}
        {title ? <span className="chat-card__name">{title}</span> : null}
      </h3>
      {children ? <div className="chat-card__body">{children}</div> : null}
      {actions ? <div className="chat-card__actions">{actions}</div> : null}
    </>
  );
  const tint = tone ? ` chat-card--${tone}` : "";
  return consent ? (
    <Card variant="consent" className={`chat-card chat-card--consent${tint}`} data-testid={testId}>
      {inside}
    </Card>
  ) : (
    <div className={`chat-card chat-card--printed${tint}`} data-testid={testId}>
      {inside}
    </div>
  );
}

/** A fact long enough to have lines of its own (a pull request's description). */
const isLongFact = (value: string) => value.includes("\n") || value.length > 240;

/**
 * One fact's value. A long one, like a pull request's whole description, is shown in full as
 * written (its lines kept) and scrolls in place: what is approved is exactly what goes out.
 */
export function FactValue({ label, value }: { label: string; value: string }) {
  if (!isLongFact(value)) return <dd>{value}</dd>;
  return (
    <dd>
      <ScrollArea
        maxHeight={260}
        className="chat-facts__long"
        tabIndex={0}
        role="region"
        aria-label={label}
      >
        {value}
      </ScrollArea>
    </dd>
  );
}

function Details({ details }: { details: readonly ApprovalDetail[] }) {
  if (details.length === 0) return null;
  return (
    <dl className="chat-facts">
      {details.map((d) => (
        <div key={d.label}>
          <dt>{d.label}</dt>
          <FactValue label={d.label} value={d.value} />
        </div>
      ))}
    </dl>
  );
}

/* ---- approval ---- */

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

export interface ApprovalView {
  id: string;
  kind?: "tool" | "pull_request" | "page_publish";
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

/**
 * The agent wants to do something that needs your OK. Says exactly what will happen; Allow does
 * precisely that. Once answered (by you, by the clock, or by stopping the run) it stays in the
 * conversation as a record of what was decided.
 */
export function ApprovalCard({ approval }: { approval: ApprovalView | ApprovalPart }) {
  const env = useChatEnv();
  const { answer, pending, stored } = useAnswerApproval(approval.id);
  // The stream says how it ended; until it does, what the server answered us is the truth.
  const status = approval.status !== "pending" ? approval.status : (stored ?? "pending");
  // "Always allow" is for what an agent does (a tool), never for publishing or a pull request.
  // An approval from the run's stream does not say which it is; the thread does.
  const kind =
    "kind" in approval && approval.kind !== "approval"
      ? approval.kind
      : env.approvalKind?.(approval.id);
  const canRemember = kind === "tool";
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
      tone="needs"
      pill="Needs your OK"
      icon={<Icon icon={HandPalmIcon} size={14} />}
      title={approval.action}
      actions={
        env.readOnly ? null : (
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
            {canRemember ? (
              <Button
                variant="ghost"
                loading={pending === "always"}
                disabled={pending !== undefined}
                title={`Allow it, and let ${env.agent.name} do this again without asking`}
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
      <Details details={approval.details} />
      <p className="chat-card__note">
        {env.readOnly
          ? "Answer this in the chat with the agent you asked."
          : `Waits for you until ${clock(approval.expiresAt)}. After that the answer is no.`}
      </p>
    </ChatCard>
  );
}

/* ---- changes ready ---- */

function FileList({ files }: { files: readonly ReportFile[] }) {
  const shown = files.filter((f) => !f.hidden);
  const hidden = files.length - shown.length;
  const first = shown.slice(0, 5);
  return (
    <>
      <ul className="chat-files" role="list">
        {first.map((f) => {
          const { folder, name } = splitPath(f.path);
          return (
            <li key={f.path}>
              <span className="chat-files__verb">{fileVerb(f.status)}</span>
              <span className="chat-files__path">
                <span className="chat-files__folder">{folder}</span>
                {name}
              </span>
            </li>
          );
        })}
      </ul>
      {shown.length > first.length ? (
        <p className="chat-card__note">and {plural(shown.length - first.length, "more file")}</p>
      ) : null}
      {hidden > 0 ? (
        <p className="chat-card__note">
          {hidden === 1 ? "A private file was" : `${hidden} private files were`} also touched.
          Private files are never shown or kept.
        </p>
      ) : null}
    </>
  );
}

/**
 * The agent changed files and nothing is saved yet. Keep saves them in the project's history,
 * Discard throws them away. Only the newest set of changes of the current conversation can be
 * acted on; older ones stay as a record.
 */
export function ChangesCard({ run, actionable }: { run: RunView; actionable: boolean }) {
  const env = useChatEnv();
  const { toast } = useToast();
  const commit = useCommitSession();
  // Every Keep and pull request button, here and in the sheet: one request at a time.
  const keeping = useSessionActionPending("commit");
  const prPending = useSessionActionPending("pr");
  const [confirming, setConfirming] = useState(false);
  // A child's work proposed as a pull request on its lead: the lead's chat holds it now.
  const proposed = useProposedOnLead(env.threadId, actionable && !env.readOnly);
  const files = run.report?.files ?? [];
  if (files.length === 0) return null;
  const session = env.session;
  const state = actionable && session ? session.changes : "none";

  const keep = () => {
    if (!session || keeping) return;
    commit.mutate(
      // No message: the server writes one for reviewers. The run's summary is a reply to the owner.
      { id: session.id },
      {
        onSuccess: (res) =>
          toast({
            title: "Changes kept",
            description:
              res.skipped.length > 0
                ? `${plural(res.skipped.length, "private file")} left out.`
                : undefined,
            variant: "success",
          }),
        onError: (err) =>
          toast({
            title: errorMessage(err, "Couldn't keep the changes. Try again."),
            variant: "danger",
          }),
      },
    );
  };

  const head = changesHeadline(files);
  // A child its lead merged: the work is in the lead's branch, and its copy and branch are gone.
  const merged = actionable ? env.mergedInto : null;
  if (merged) {
    return (
      <ChatCard
        testId="changes-card"
        icon={<Icon icon={GitMergeIcon} size={16} />}
        title={head}
        actions={
          <Link className="chat-link" to={`/chat/${merged.threadId}`}>
            <span className="chat-link__words">Open {merged.title}</span>
            <Icon icon={ArrowUpRightIcon} size={14} />
          </Link>
        }
      >
        <p className="chat-card__note">
          Merged into {merged.title}. It goes out with that chat&apos;s pull request.
        </p>
      </ChatCard>
    );
  }
  if (proposed && state !== "uncommitted") return <ProposedOnLead head={head} proposal={proposed} />;
  if (state === "none") {
    return (
      <ChatCard testId="changes-card" icon={<Icon icon={FileTextIcon} size={16} />} title={head}>
        <FileList files={files} />
      </ChatCard>
    );
  }
  if (state !== "uncommitted") {
    const outcome =
      state === "committed"
        ? "Kept. They are saved in the project's history."
        : state === "discarded"
          ? "Discarded. The files are back to how they were."
          : "Sent for review as a pull request.";
    return (
      <ChatCard
        testId="changes-card"
        icon={
          <Icon
            icon={
              state === "discarded"
                ? TrashIcon
                : state === "pr_open"
                  ? GitPullRequestIcon
                  : CheckIcon
            }
            size={16}
          />
        }
        title={head}
        actions={
          state === "committed" && session?.canOpenPr && env.requestPr ? (
            <Button
              size="sm"
              leadingIcon={<Icon icon={GitPullRequestIcon} />}
              loading={prPending}
              onClick={env.requestPr}
            >
              {prPending ? "Writing the description…" : "Open a pull request"}
            </Button>
          ) : state === "pr_open" && session?.prUrl ? (
            <a
              className="chat-link"
              href={safeHref(session.prUrl)}
              target="_blank"
              rel="noreferrer"
            >
              See it on GitHub <Icon icon={ArrowUpRightIcon} size={14} />
            </a>
          ) : null
        }
      >
        <p className="chat-card__note">{outcome}</p>
      </ChatCard>
    );
  }
  return (
    // Keep or discard is a yes or a no: the consent card, with ink for Keep.
    <ChatCard
      testId="changes-card"
      consent
      icon={<Icon icon={FileTextIcon} size={16} />}
      title={`${head}. Keep them?`}
      actions={
        <>
          <Button variant="primary" loading={keeping} onClick={keep}>
            {keeping ? "Writing the message…" : "Keep changes"}
          </Button>
          <Button onClick={() => env.openChanges?.()}>View changes</Button>
          <Menu
            aria-label="More about these changes"
            trigger={(p) => (
              <IconButton
                {...p}
                icon={<Icon icon={DotsThreeIcon} />}
                aria-label="More about these changes"
              />
            )}
          >
            {session?.canOpenPr && env.requestPr ? (
              <MenuItem
                icon={<Icon icon={GitPullRequestIcon} />}
                disabled={prPending}
                onSelect={env.requestPr}
              >
                {prPending ? "Writing the description…" : "Open a pull request…"}
              </MenuItem>
            ) : null}
            <MenuItem
              icon={<Icon icon={TrashIcon} />}
              danger
              onSelect={() => setConfirming(true)}
            >
              Discard changes…
            </MenuItem>
          </Menu>
        </>
      }
    >
      <FileList files={files} />
      <p className="chat-card__note">
        Nothing is saved yet. Keeping saves them in {env.workspaceName ?? "the project"}'s history;
        discarding puts the files back.
      </p>
      <DiscardChanges
        open={confirming}
        sessionId={session?.id ?? null}
        onClose={() => setConfirming(false)}
      />
    </ChatCard>
  );
}

/**
 * This chat's live pull request proposal when it shows on another chat (its lead's stack): the
 * server answers a child's chat with its lead's proposals.
 */
function useProposedOnLead(threadId: string, enabled: boolean): Proposal | undefined {
  const list = useThreadProposals(threadId, enabled).data;
  // The stack may be cached for the chat's other cards: only the current one says so.
  if (!enabled) return undefined;
  return list?.find(
    (p) => p.source.threadId === threadId && p.leadThreadId !== threadId && isLiveProposal(p),
  );
}

/** A child's changes card once its work is proposed on its lead: where it went, and a link there. */
function ProposedOnLead({ head, proposal }: { head: string; proposal: Proposal }) {
  const leadTitle = useThread(proposal.leadThreadId).data?.title ?? "the lead's chat";
  return (
    <ChatCard
      testId="changes-card"
      icon={<Icon icon={GitPullRequestIcon} size={16} />}
      title={head}
      actions={
        <Link className="chat-link" to={`/chat/${proposal.leadThreadId}?prs=open`}>
          <span className="chat-link__words">Open the pull requests in {leadTitle}</span>
          <Icon icon={ArrowUpRightIcon} size={14} />
        </Link>
      }
    >
      <p className="chat-card__note">
        Proposed as a pull request in {leadTitle}. {proposedWords(proposal)}
      </p>
    </ChatCard>
  );
}

/** Where a proposed child's pull request stands, said from the child's chat. */
function proposedWords(p: Proposal): string {
  switch (p.state) {
    case "proposed":
      return "It waits for your OK there.";
    case "approved":
    case "publishing":
      return "It is approved and on its way out.";
    case "open":
      return p.unpushed
        ? "Its pull request is open; new commits wait for your OK there."
        : "Its pull request is open.";
    case "failed":
      return "It didn't go out. You can retry it there.";
    case "blocked":
      return "It is blocked: the pull request under it will not land. Decide it there.";
    default:
      return "";
  }
}

export function DiscardDialog(props: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  loading: boolean;
  /** The server said discarding also drops changes kept in the app: say so, ask once more. */
  deep?: boolean;
}) {
  const { deep, ...rest } = props;
  return (
    <ConfirmDialog
      {...rest}
      title={deep ? "Also drop the kept changes?" : "Discard these changes?"}
      description={
        deep
          ? "Some of these changes were already kept in the app. Discarding throws those away too, and the files go back to how they were. This can't be undone."
          : "The files go back to how they were before the agent touched them. This can't be undone."
      }
      confirmLabel={deep ? "Discard everything" : "Discard changes"}
      tone="danger"
      irreversible
    />
  );
}

/**
 * Discard, with the server's own second question: when discarding would also drop changes kept
 * in the app it answers 409 `needs_confirm`, the dialog says so, and the second tap confirms.
 */
export function DiscardChanges({
  open,
  sessionId,
  onClose,
  onDiscarded,
}: {
  open: boolean;
  sessionId: string | null;
  onClose: () => void;
  onDiscarded?: () => void;
}) {
  const discard = useDiscardSession();
  const { toast } = useToast();
  const [deep, setDeep] = useState(false);
  const close = () => {
    setDeep(false);
    onClose();
  };
  return (
    <DiscardDialog
      open={open}
      deep={deep}
      onClose={close}
      loading={discard.isPending}
      onConfirm={() => {
        if (!sessionId) return;
        discard.mutate(
          { id: sessionId, confirm: deep },
          {
            onSuccess: () => {
              toast({ title: "Changes discarded", variant: "success" });
              onDiscarded?.();
              close();
            },
            onError: (err) => {
              if (!deep && needsDiscardConfirm(err)) {
                setDeep(true);
                return;
              }
              toast({
                title: errorMessage(err, "Couldn't discard. Try again."),
                variant: "danger",
              });
              close();
            },
          },
        );
      }}
    />
  );
}

/* ---- page built ---- */

// The page card reads the page's own state: see PageCard.tsx.

/* ---- handed-off work ---- */

/**
 * The agent asked another agent for help. Printed under the answer and tied to it by one rule on
 * the left, no box: the helper's face wearing its state (working, done, failed), who asked whom,
 * the task, and one line of status. The whole row opens the helper's work, read-only.
 */
export function HandoffCard({ part }: { part: DelegationPart }) {
  const env = useChatEnv();
  const helper = env.lookOf(part.toAgentId);
  const working = part.state === null;
  const failed = part.state !== null && part.state !== "succeeded";
  const status = working
    ? "Working on it…"
    : failed
      ? "Couldn't finish. Open to see why."
      : markdownToPlain(part.summary || "") || "Done.";
  return (
    <Link
      className="handoff"
      to={`/chat/${env.threadId}/work/${part.childSessionId}`}
      aria-label={`See ${helper.name}'s work`}
      data-testid="handoff-card"
      data-state={working ? "working" : failed ? "failed" : "done"}
    >
      <AgentAvatar
        seed={helper.seed}
        size={44}
        state={working ? "working" : failed ? "failed" : "done"}
      />
      <span className="handoff__text">
        <span className="handoff__title polvo-label">
          {env.agent.name} asked {helper.name}
        </span>
        <span className="handoff__task">{part.task}</span>
        <StatusPill tone={working ? "working" : failed ? "failed" : "done"}>{status}</StatusPill>
      </span>
      <Icon icon={ArrowUpRightIcon} size={16} className="handoff__go" />
    </Link>
  );
}

/* ---- pictures ---- */

/** A picture in the conversation. Tap to see it large. */
export function Picture({
  url,
  alt,
  width,
  height,
}: {
  url: string;
  alt: string;
  width?: number | null | undefined;
  height?: number | null | undefined;
}) {
  const [open, setOpen] = useState(false);
  const label = alt || "Picture";
  return (
    <>
      <button
        type="button"
        className="chat-picture"
        aria-label={`Open picture: ${label}`}
        onClick={() => setOpen(true)}
      >
        <img src={url} alt={label} loading="lazy" {...(width && height ? { width, height } : {})} />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={label} size="lg">
        <img className="chat-picture__full" src={url} alt={label} />
      </Dialog>
    </>
  );
}

/* ---- other cards an agent can post ---- */

export function OtherCard({ part }: { part: CardPart }) {
  const { card } = part;
  switch (card.kind) {
    case "page":
      return <PageCard card={card} />;
    case "image":
      return <Picture url={card.url} alt={card.alt} width={card.width} height={card.height} />;
    case "link":
      return (
        // A link the agent posted: a link printed on the page, not a card.
        <a className="chat-link" href={safeHref(card.url)} target="_blank" rel="noreferrer">
          <span className="chat-link__words">{card.title}</span>
          <Icon icon={ArrowUpRightIcon} size={14} />
        </a>
      );
    case "automation_run":
      return (
        <Link
          className="chat-link"
          to={`/automations/${card.automationId}/runs/${card.automationRunId}`}
        >
          <Icon icon={LightningIcon} size={14} />
          <span className="chat-link__words">See the automation run</span>
          <Icon icon={ArrowUpRightIcon} size={14} />
        </Link>
      );
    case "document":
      return (
        <ChatCard
          icon={<Icon icon={FileTextIcon} size={16} />}
          title={card.title}
          testId="document-card"
        >
          <Markdown compact topHeading={3}>
            {card.body}
          </Markdown>
          <Details details={card.fields ?? []} />
          {card.links?.map((l) => (
            <a
              key={l.url}
              className="chat-link"
              href={safeHref(l.url)}
              target="_blank"
              rel="noreferrer"
            >
              {l.label} <Icon icon={ArrowUpRightIcon} size={14} />
            </a>
          ))}
        </ChatCard>
      );
  }
}

/* ---- how a run ended, when it did not simply finish ---- */

/** The harness refused to start because nobody signed it in (its own words vary a little). */
const notSignedIn = (error: string | null): boolean =>
  error !== null && /not (signed|logged) in|log ?in required|please (log|sign) in/i.test(error);

/**
 * A run that stopped short says why and what to do next. Shown under the last turn only for the
 * newest run (`canAct`); older ones keep the explanation and lose the buttons.
 */
export function EndCard({
  run,
  prompt,
  canAct,
}: {
  run: RunView;
  prompt: string;
  canAct: boolean;
}) {
  const env = useChatEnv();
  const act = canAct && !env.readOnly && env.say ? env.say : null;
  if (run.status === "capped") {
    return (
      // While it can be continued it waits on the owner: lime, in the consent card, ink for
      // Continue (it lets more be spent). Once it is history it is a printed record.
      <ChatCard
        testId="end-card"
        icon={<Icon icon={ClockIcon} size={act ? 14 : 16} />}
        {...(act
          ? { consent: true, tone: "needs" as const, pill: "Paused at the spending limit" }
          : { title: "Paused at the spending limit" })}
        actions={
          act ? (
            <>
              <Button variant="primary" onClick={() => act("Continue")}>
                Continue
              </Button>
              <Link className="chat-link" to="/settings/budgets">
                Change the limit
              </Link>
            </>
          ) : null
        }
      >
        <Markdown compact>
          {run.report?.summary ||
            "This task reached the most you allow one task to spend, so it stopped."}
        </Markdown>
        <p className="chat-card__note">
          Nothing is lost. Continue picks up where it stopped, with a fresh allowance.
        </p>
      </ChatCard>
    );
  }
  if (run.status === "failed" && notSignedIn(run.error)) {
    return (
      <ChatCard
        testId="end-card"
        {...(act ? { tone: "needs" as const } : {})}
        icon={<Icon icon={WarningCircleIcon} size={16} />}
        title="The program isn't signed in on this computer"
        actions={
          act && prompt !== "" ? (
            // Sending the same words again is conversation: sky.
            <Button variant="sky" onClick={() => act(prompt)}>
              Try again
            </Button>
          ) : null
        }
      >
        <p>{run.error}</p>
        <p className="chat-card__note">
          Sign in from the plugin's page in Plugins, or once in a terminal on this computer (for
          Claude Code: run <code>claude</code> and follow the steps), then try again. Plugins says
          when it is ready.
        </p>
      </ChatCard>
    );
  }
  if (run.status === "failed" || run.status === "timed_out") {
    return (
      // Flame says it failed, in words; what went wrong is printed under it. No box.
      <ChatCard
        testId="end-card"
        tone="failed"
        icon={<Icon icon={XIcon} size={14} />}
        pill={run.status === "timed_out" ? "Stopped: it took too long" : "Couldn't finish"}
        actions={
          act && prompt !== "" ? (
            <Button variant="sky" onClick={() => act(prompt)}>
              Try again
            </Button>
          ) : null
        }
      >
        <p>{run.error ?? "Something went wrong on the way."}</p>
        <p className="chat-card__note">
          What was done before it stopped is kept. Try again, or say it another way.
        </p>
      </ChatCard>
    );
  }
  return null;
}

/* ---- a routine's run, in its thread ---- */

const RUN_WORDS: Record<AutomationRunDto["status"], { label: string; tone: StatusTone }> = {
  queued: { label: "Waiting to start", tone: "quiet" },
  running: { label: "Running…", tone: "working" },
  succeeded: { label: "Done", tone: "done" },
  failed: { label: "Couldn't finish", tone: "failed" },
  canceled: { label: "Stopped", tone: "quiet" },
};

const TRIGGER_WORDS: Record<string, string> = {
  schedule: "On schedule",
  manual: "Started by you",
};

const going = (r: AutomationRunDto) => r.status === "queued" || r.status === "running";
/** Where a run stands, as a key: the status and which steps wait for someone. */
const standing = (r: AutomationRunDto) =>
  `${r.status}|${r.nodes
    .filter((n) => n.status === "waiting")
    .map((n) => n.nodeId)
    .join(",")}`;
/** The placeholder the runner posts with the card; the run itself says more. */
const STARTED = /: run started$/;

/** What a run did or is doing, in one sentence, from the run itself. */
function runSentence(run: AutomationRunDto): string {
  const asks = run.nodes.find((n) => n.status === "waiting" && n.waitingFor === "approval");
  if (asks) return `Waiting for your OK${asks.label ? ` on "${asks.label}"` : ""}.`;
  if (going(run)) {
    const step = run.nodes.find((n) => n.status === "running" || n.status === "waiting");
    return step?.label ? `Working on "${step.label}".` : "Still at it.";
  }
  if (run.status === "failed")
    return run.nodes.find((n) => n.status === "failed")?.error ?? "A step couldn't finish.";
  if (run.status === "canceled") return run.missedReason ?? "Stopped before the end.";
  const last = [...run.nodes].reverse().find((n) => n.status === "succeeded" && n.summary);
  return last?.summary ?? "No summary for this run.";
}

/**
 * One run of a routine: how it went, how long it took, what came of it, and the way in. While
 * the run goes, the card follows it (`GET /automation-runs/:id`), and when it starts waiting for
 * the owner or ends, the thread refetches so the question (an approval) and the end show.
 */
export function RoutineRunCard({
  run: posted,
  summary,
}: {
  run: AutomationRunDto;
  summary: string | null;
}) {
  const env = useChatEnv();
  const live = useLiveAutomationRun(going(posted) ? posted.id : "").data;
  const run = live ?? posted;
  const refresh = useRefreshThread(env.threadId);
  const now = standing(run);
  const before = standing(posted);
  useEffect(() => {
    if (now !== before) void refresh().catch(() => undefined);
  }, [now, before, refresh]);

  const waits = run.nodes.some((n) => n.status === "waiting" && n.waitingFor === "approval");
  // A run that stopped at a question is the owner's turn: lime.
  const words = waits
    ? { label: "Waiting for you", tone: "needs" as const }
    : RUN_WORDS[run.status];
  const took =
    run.finishedAt !== null
      ? formatDuration(Date.parse(run.finishedAt) - Date.parse(run.startedAt))
      : null;
  const said = markdownToPlain(
    summary && !STARTED.test(summary) && !going(run) ? summary : runSentence(run),
  );
  return (
    // A run report is an entry in a log: printed, one under the other, ruled by hairlines.
    <article className="routine-run" data-testid="routine-run" data-status={run.status}>
      <div className="routine-run__head">
        <h3 className="routine-run__stamp">
          <Icon icon={LightningIcon} size={14} weight="fill" />
          {formatStamp(run.startedAt)}
        </h3>
        <StatusPill tone={words.tone}>{words.label}</StatusPill>
      </div>
      <p className="routine-run__said">{said}</p>
      <p className="chat-card__note">
        {[TRIGGER_WORDS[run.trigger] ?? `Started by ${run.trigger}`, took ? `took ${took}` : null]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <Link className="chat-link" to={`/automations/${run.automationId}/runs/${run.id}`}>
        See what it did <Icon icon={ArrowUpRightIcon} size={14} />
      </Link>
    </article>
  );
}
