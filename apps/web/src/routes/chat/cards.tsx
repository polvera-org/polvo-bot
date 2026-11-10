import type { ApprovalDetail, ApprovalStatus, AutomationRunDto, ReportFile } from "@polvo/shared";
import {
  AgentAvatar,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  IconButton,
  Markdown,
  Menu,
  MenuItem,
  Sheet,
  useToast,
} from "@polvo/ui";
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  Clock,
  Ellipsis,
  FileText,
  GitPullRequest,
  Globe,
  Hand,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";

import {
  approvalAnsweredOf,
  errorMessage,
  needsDiscardConfirm,
  useCommitSession,
  useDecideApproval,
  useDiscardSession,
  useLiveAutomationRun,
  usePage,
  usePublishPage,
  useRefreshThread,
} from "../../api";
import { formatStamp } from "../../lib/dates";
import { useChatEnv } from "./env";
import {
  formatDuration,
  type ApprovalPart,
  type CardPart,
  type DelegationPart,
  type RunView,
} from "./run";
import { changesHeadline, clock, fileVerb, plural, splitPath } from "./words";

/** A card in the conversation: one thing that happened, and what you can do about it. */
function ChatCard({
  tone,
  icon,
  title,
  children,
  actions,
  testId,
}: {
  tone?: "warning" | "danger" | "success";
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  testId?: string;
}) {
  return (
    <Card className={`chat-card${tone ? ` chat-card--${tone}` : ""}`} data-testid={testId}>
      <div className="chat-card__head">
        {icon ? (
          <span className="chat-card__icon" aria-hidden>
            {icon}
          </span>
        ) : null}
        <h3 className="chat-card__title">{title}</h3>
      </div>
      {children ? <div className="chat-card__body">{children}</div> : null}
      {actions ? <div className="chat-card__actions">{actions}</div> : null}
    </Card>
  );
}

function Details({ details }: { details: readonly ApprovalDetail[] }) {
  if (details.length === 0) return null;
  return (
    <dl className="chat-facts">
      {details.map((d) => (
        <div key={d.label}>
          <dt>{d.label}</dt>
          <dd>{d.value}</dd>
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
  denied: { title: "You said no", note: "It was not done." },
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
 * Approve, Deny and Always allow for one approval, with the failures every answer can meet:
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
 * The agent wants to do something that needs your OK. Says exactly what will happen; Approve does
 * precisely that. Once answered (by you, by the clock, or by stopping the run) it stays in the
 * conversation as a record of what was decided.
 */
export function ApprovalCard({ approval }: { approval: ApprovalView | ApprovalPart }) {
  const env = useChatEnv();
  const { answer, pending, stored } = useAnswerApproval(approval.id);
  // The stream says how it ended; until it does, what the server answered us is the truth.
  const status = approval.status !== "pending" ? approval.status : (stored ?? "pending");
  // "Always allow" is for what an agent does (a tool), never for publishing or a pull request.
  const canRemember = !("kind" in approval) || approval.kind === "tool";
  if (status !== "pending") {
    const words = APPROVAL_OUTCOME[status];
    return (
      <ChatCard
        testId="approval-card"
        icon={status === "approved" ? <Check /> : <X />}
        title={words.title}
      >
        <p>{approval.summary}</p>
        <p className="chat-card__note">{words.note}</p>
      </ChatCard>
    );
  }
  return (
    <ChatCard
      testId="approval-card"
      tone="warning"
      icon={<Hand />}
      title={`Needs your OK: ${approval.action}`}
      actions={
        env.readOnly ? null : (
          <>
            <Button
              variant="primary"
              loading={pending === "approve"}
              disabled={pending !== undefined}
              onClick={() => answer("approve")}
            >
              Approve
            </Button>
            <Button
              loading={pending === "deny"}
              disabled={pending !== undefined}
              onClick={() => answer("deny")}
            >
              Deny
            </Button>
            {canRemember ? (
              <Button
                variant="ghost"
                loading={pending === "always"}
                disabled={pending !== undefined}
                title={`Approve, and let ${env.agent.name} do this again without asking`}
                onClick={() => answer("always")}
              >
                Always allow
              </Button>
            ) : null}
          </>
        )
      }
    >
      <p>{approval.summary}</p>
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
  const [confirming, setConfirming] = useState(false);
  const files = run.report?.files ?? [];
  if (files.length === 0) return null;
  const session = env.session;
  const state = actionable && session ? session.changes : "none";

  const keep = () => {
    if (!session) return;
    commit.mutate(
      { id: session.id, message: run.report?.summary || "Changes from chat" },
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
  if (state === "none") {
    return (
      <ChatCard testId="changes-card" icon={<FileText />} title={head}>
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
          state === "discarded" ? <Trash2 /> : state === "pr_open" ? <GitPullRequest /> : <Check />
        }
        title={head}
        actions={
          state === "committed" && session?.canOpenPr && env.requestPr ? (
            <Button leadingIcon={<GitPullRequest />} onClick={env.requestPr}>
              Open a pull request
            </Button>
          ) : state === "pr_open" && session?.prUrl ? (
            <a className="chat-link" href={session.prUrl} target="_blank" rel="noreferrer">
              See it on GitHub <ArrowUpRight aria-hidden />
            </a>
          ) : null
        }
      >
        <p className="chat-card__note">{outcome}</p>
      </ChatCard>
    );
  }
  return (
    <ChatCard
      testId="changes-card"
      icon={<FileText />}
      title={`${head}. Keep them?`}
      actions={
        <>
          <Button variant="primary" loading={commit.isPending} onClick={keep}>
            Keep changes
          </Button>
          <Button onClick={() => env.openChanges?.()}>View changes</Button>
          <Menu
            aria-label="More about these changes"
            trigger={(p) => (
              <IconButton {...p} icon={<Ellipsis />} aria-label="More about these changes" />
            )}
          >
            {session?.canOpenPr && env.requestPr ? (
              <MenuItem icon={<GitPullRequest />} onSelect={env.requestPr}>
                Open a pull request…
              </MenuItem>
            ) : null}
            <MenuItem icon={<Trash2 />} danger onSelect={() => setConfirming(true)}>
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

/**
 * The agent built a page. Preview is safe and private; publishing makes it reachable, so it asks
 * first and says where it will be.
 */
export function PageCard({ card }: { card: Extract<CardPart["card"], { kind: "page" }> }) {
  const env = useChatEnv();
  const { toast } = useToast();
  const page = usePage(card.pageName);
  const publish = usePublishPage();
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const data = page.data;
  const title = data?.title ?? card.pageName;
  const gone = page.isError;
  const live = data?.status === "live" && data.liveVersion === card.version;
  const newerLive = data?.status === "live" && (data.liveVersion ?? 0) > card.version;
  const where = data?.target.url ?? "";
  // The page's own screen holds the preview, its versions and its address.
  const to = `/pages/${encodeURIComponent(card.pageName)}`;

  return (
    <Card className="chat-card chat-card--page" data-testid="page-card">
      <Link className="page-thumb" to={to} tabIndex={-1} aria-hidden>
        <Globe aria-hidden />
        <span className="page-thumb__title">{title}</span>
      </Link>
      <div className="chat-card__head">
        <h3 className="chat-card__title">{title}</h3>
        {live ? <Badge variant="success">Live</Badge> : <Badge>Draft {card.version}</Badge>}
      </div>
      <div className="chat-card__body">
        <p className="chat-card__note">
          {gone
            ? "This page was removed since."
            : live
              ? `Anyone with the address can open it: ${data.liveUrl ?? where}`
              : newerLive
                ? "A newer version of this page is live."
                : "Only you can see it until you publish it."}
        </p>
      </div>
      {gone ? null : (
        <div className="chat-card__actions">
          <Button variant={live ? "secondary" : "primary"} onClick={() => void navigate(to)}>
            Open preview
          </Button>
          {!live && !env.readOnly ? (
            <Button onClick={() => setAsking(true)}>Publish…</Button>
          ) : null}
        </div>
      )}
      <Sheet
        open={asking}
        onClose={() => setAsking(false)}
        size="sm"
        title={`Publish "${title}"?`}
        description="Publishing needs your OK, because it makes the page reachable by other people."
        footer={
          <>
            <Button
              variant="primary"
              loading={publish.isPending}
              onClick={() =>
                publish.mutate(
                  { name: card.pageName, version: card.version },
                  {
                    onSuccess: () => {
                      setAsking(false);
                      toast({ title: "Page published", variant: "success" });
                    },
                    onError: () =>
                      toast({ title: "Couldn't publish. Try again.", variant: "danger" }),
                  },
                )
              }
            >
              Publish
            </Button>
            <Button onClick={() => setAsking(false)}>Not now</Button>
          </>
        }
      >
        <Details
          details={[
            { label: "Page", value: title },
            { label: "Version", value: String(card.version) },
            ...(where ? [{ label: "Address", value: where }] : []),
            {
              label: "Who can open it",
              value: data?.target.private
                ? "Only devices on your own network"
                : "Anyone with the address",
            },
          ]}
        />
      </Sheet>
    </Card>
  );
}

/* ---- handed-off work ---- */

/** The agent asked another agent for help. One line of status; the helper's work opens read-only. */
export function HandoffCard({ part }: { part: DelegationPart }) {
  const env = useChatEnv();
  const helper = env.lookOf(part.toAgentId);
  const working = part.state === null;
  const failed = part.state !== null && part.state !== "succeeded";
  const status = working
    ? "Working on it…"
    : failed
      ? "Couldn't finish. Open to see why."
      : part.summary || "Done.";
  return (
    <Link
      className="chat-card handoff"
      to={`/chat/${env.threadId}/work/${part.childSessionId}`}
      aria-label={`See ${helper.name}'s work`}
      data-testid="handoff-card"
    >
      <AgentAvatar
        seed={helper.seed}
        size={36}
        state={working ? "working" : failed ? "error" : "idle"}
      />
      <span className="handoff__text">
        <span className="handoff__title">
          {env.agent.name} asked {helper.name}
        </span>
        <span className="handoff__task">{part.task}</span>
        <span className={`handoff__status${failed ? " is-failed" : ""}`}>{status}</span>
      </span>
      <ArrowUpRight className="handoff__go" aria-hidden />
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
        <a className="chat-card chat-linkcard" href={card.url} target="_blank" rel="noreferrer">
          <span className="chat-linkcard__title">{card.title}</span>
          <ArrowUpRight aria-hidden />
        </a>
      );
    case "automation_run":
      return (
        <Link
          className="chat-card chat-linkcard"
          to={`/automations/${card.automationId}/runs/${card.automationRunId}`}
        >
          <Zap aria-hidden />
          <span className="chat-linkcard__title">See the automation run</span>
          <ArrowUpRight aria-hidden />
        </Link>
      );
    case "document":
      return (
        <ChatCard icon={<FileText />} title={card.title} testId="document-card">
          <Markdown compact topHeading={3}>
            {card.body}
          </Markdown>
          <Details details={card.fields ?? []} />
          {card.links?.map((l) => (
            <a key={l.url} className="chat-link" href={l.url} target="_blank" rel="noreferrer">
              {l.label} <ArrowUpRight aria-hidden />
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
      <ChatCard
        testId="end-card"
        tone="warning"
        icon={<Clock />}
        title="Paused at the spending limit"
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
        <p>
          {run.report?.summary ||
            "This task reached the most you allow one task to spend, so it stopped."}
        </p>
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
        tone="warning"
        icon={<CircleAlert />}
        title="The program isn't signed in on this computer"
        actions={
          act && prompt !== "" ? (
            <Button variant="primary" onClick={() => act(prompt)}>
              Try again
            </Button>
          ) : null
        }
      >
        <p>{run.error}</p>
        <p className="chat-card__note">
          Sign in once in a terminal on this computer (for Claude Code: run <code>claude</code> and
          follow the steps), then try again. Settings › Plugins says when it is ready.
        </p>
      </ChatCard>
    );
  }
  if (run.status === "failed" || run.status === "timed_out") {
    return (
      <ChatCard
        testId="end-card"
        tone="danger"
        icon={<CircleAlert />}
        title={run.status === "timed_out" ? "Stopped: it took too long" : "Couldn't finish"}
        actions={
          act && prompt !== "" ? (
            <Button variant="primary" onClick={() => act(prompt)}>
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

const RUN_WORDS: Record<
  AutomationRunDto["status"],
  { label: string; variant: "neutral" | "accent" | "success" | "danger" }
> = {
  queued: { label: "Waiting to start", variant: "neutral" },
  running: { label: "Running…", variant: "accent" },
  succeeded: { label: "Done", variant: "success" },
  failed: { label: "Couldn't finish", variant: "danger" },
  canceled: { label: "Stopped", variant: "neutral" },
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
  const words = waits
    ? { label: "Waiting for you", variant: "accent" as const }
    : RUN_WORDS[run.status];
  const took =
    run.finishedAt !== null
      ? formatDuration(Date.parse(run.finishedAt) - Date.parse(run.startedAt))
      : null;
  const said = summary && !STARTED.test(summary) && !going(run) ? summary : runSentence(run);
  return (
    <Card className="chat-card routine-run" data-testid="routine-run">
      <div className="chat-card__head">
        <span className="chat-card__icon" aria-hidden>
          <Zap />
        </span>
        <h3 className="chat-card__title">{formatStamp(run.startedAt)}</h3>
        <Badge variant={words.variant} dot>
          {words.label}
        </Badge>
      </div>
      <div className="chat-card__body">
        <p>{said}</p>
        <p className="chat-card__note">
          {[TRIGGER_WORDS[run.trigger] ?? `Started by ${run.trigger}`, took ? `took ${took}` : null]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      <div className="chat-card__actions">
        <Link className="chat-link" to={`/automations/${run.automationId}/runs/${run.id}`}>
          See what it did <ArrowUpRight aria-hidden />
        </Link>
      </div>
    </Card>
  );
}
