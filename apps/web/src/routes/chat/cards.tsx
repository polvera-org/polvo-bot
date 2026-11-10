import {
  AgentAvatar,
  Badge,
  Button,
  ConfirmDialog,
  Property,
  PropertyList,
  useToast,
} from "@polvo/ui";
import {
  ArrowRight,
  Check,
  CircleAlert,
  CircleCheck,
  CircleX,
  FileDiff,
  GitBranch,
  LoaderCircle,
  ShieldQuestion,
} from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";

import {
  decideApproval,
  useCommitSession,
  useDiscardSession,
  useOpenPullRequest,
  type Session,
} from "../../api";
import { Disclosure } from "../../components/Disclosure";
import { useAgentLook } from "../../lib/agents";
import type { Block } from "./liveRun";

type BlockOf<K extends Block["kind"]> = Extract<Block, { kind: K }>;

function pretty(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return "(can't show this value)";
  }
}

/** One quiet line per tool call; input and output behind "details". */
export function ToolLine({ block }: { block: BlockOf<"tool"> }) {
  const { result } = block;
  const state = !result ? "running" : result.ok ? "ok" : "failed";
  const icon =
    state === "running" ? (
      <LoaderCircle className="tool-line__icon tool-line__spin" aria-hidden />
    ) : state === "ok" ? (
      <CircleCheck className="tool-line__icon" aria-hidden />
    ) : (
      <CircleX className="tool-line__icon" aria-hidden />
    );
  const label = (
    <>
      {icon}
      <span className="tool-line__text">
        {state === "running" ? "Using" : state === "ok" ? "Used" : "Failed"} {block.name}
      </span>
    </>
  );
  const input = pretty(block.input);
  const output = pretty(result?.output ?? result?.errorMessage);
  const cls = `tool-line tool-line--${state === "running" ? "ok" : state}`;

  return (
    <div className={cls} data-testid="tool-line">
      {input || output ? (
        <Disclosure summary={label}>
          <div className="tool-details">
            {input ? (
              <section className="tool-details__section">
                <h4 className="tool-details__heading">Input</h4>
                <pre className="tool-details__command polvo-scroll">{input}</pre>
              </section>
            ) : null}
            {output ? (
              <section className="tool-details__section">
                <h4 className="tool-details__heading">
                  {result?.ok === false ? "Error" : "Output"}
                </h4>
                <pre className="tool-details__command polvo-scroll">{output}</pre>
              </section>
            ) : null}
          </div>
        </Disclosure>
      ) : (
        <span className="tool-line--plain">{label}</span>
      )}
      {state === "running" && block.progress ? (
        <span className="tool-line__progress">{block.progress}</span>
      ) : null}
    </div>
  );
}

const OUTCOME: Record<"approve" | "deny" | "expired", string> = {
  approve: "Approved",
  deny: "Denied",
  expired: "Expired",
};

/** The run is paused on this: approve or deny. Answered (or stale) cards show the outcome. */
export function ApprovalCard({
  block,
  runId,
  runEnded,
}: {
  block: BlockOf<"approval">;
  /** Live run id; absent for history (answering is no longer possible). */
  runId?: string;
  runEnded: boolean;
}) {
  const toast = useToast();
  const [pending, setPending] = useState<"approve" | "deny" | null>(null);
  const decision = block.decision ?? (runEnded ? "expired" : undefined);

  async function decide(d: "approve" | "deny") {
    if (!runId) return;
    setPending(d);
    try {
      await decideApproval(runId, block.approvalId, d);
    } catch {
      toast.toast({ title: "Couldn't send your answer. Try again.", variant: "danger" });
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="chat-card chat-card--confirm" data-testid="approval-card">
      <div className="chat-card__row">
        <ShieldQuestion size={16} aria-hidden />
        <span className="chat-card__title">{block.action}</span>
      </div>
      <p className="chat-card__desc">{block.summary}</p>
      {block.details.length > 0 ? (
        <PropertyList className="chat-card__props">
          {block.details.map((d) => (
            <Property key={d.label} label={d.label}>
              {d.value}
            </Property>
          ))}
        </PropertyList>
      ) : null}
      {decision ? (
        <span className={`chat-card__row chat-card__outcome chat-card__outcome--${decision}`}>
          {decision === "approve" ? (
            <Check size={14} aria-hidden />
          ) : (
            <CircleX size={14} aria-hidden />
          )}
          {OUTCOME[decision]}
        </span>
      ) : (
        <div className="chat-card__row">
          <Button
            size="sm"
            variant="primary"
            loading={pending === "approve"}
            disabled={pending !== null || !runId}
            onClick={() => void decide("approve")}
          >
            Approve
          </Button>
          <Button
            size="sm"
            variant="secondary"
            loading={pending === "deny"}
            disabled={pending !== null || !runId}
            onClick={() => void decide("deny")}
          >
            Deny
          </Button>
        </div>
      )}
    </div>
  );
}

/** Work handed to another agent; links to the session the delegate works in. */
export function DelegationCard({ block }: { block: BlockOf<"delegation"> }) {
  const agent = useAgentLook()(block.toAgentId);
  const { threadId = "" } = useParams();
  return (
    <div className="chat-card chat-card--handoff" data-testid="delegation-card">
      <div className="chat-card__row">
        <ArrowRight size={16} aria-hidden />
        <AgentAvatar seed={agent.seed} size="xs" />
        <span className="chat-card__title">Asked {agent.name}</span>
        {block.result ? (
          <Badge variant={block.result.ok ? "success" : "danger"}>
            {block.result.ok ? "Done" : "Failed"}
          </Badge>
        ) : (
          <Badge variant="neutral" dot>
            Working
          </Badge>
        )}
      </div>
      <p className="chat-card__desc chat-card__prompt">{block.prompt}</p>
      {block.result ? <p className="chat-card__desc">{block.result.summary}</p> : null}
      {block.childSessionId ? (
        <Link className="link" to={`/chat/${threadId}/work/${block.childSessionId}`}>
          See {agent.name}'s work <ArrowRight size={14} aria-hidden />
        </Link>
      ) : null}
    </div>
  );
}

const CHANGES_NOTE: Partial<Record<Session["changes"], string>> = {
  committed: "Committed",
  discarded: "Discarded",
  pr_open: "Pull request open",
};

/**
 * What the run changed in the worktree. Actions show only while the session still has
 * uncommitted changes, and only on the latest diff (older ones are history).
 */
export function DiffCard({
  block,
  session,
  actionable,
}: {
  block: BlockOf<"diff">;
  /** Null when the thread has no session to act on (history above a "new conversation" line). */
  session: Session | null;
  actionable: boolean;
}) {
  const toast = useToast();
  const commit = useCommitSession();
  const discard = useDiscardSession();
  const pr = useOpenPullRequest();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const open = session !== null && actionable && session.changes === "uncommitted";
  const busy = commit.isPending || discard.isPending || pr.isPending;
  const title = session?.title || "Agent changes";
  const sessionId = session?.id ?? "";

  const fail = (what: string) => () =>
    toast.toast({ title: `Couldn't ${what}. Try again.`, variant: "danger" });

  return (
    <div className="chat-card chat-card--preview" data-testid="diff-card">
      <div className="chat-card__row">
        <FileDiff size={16} aria-hidden />
        <span className="chat-card__title">
          {block.files.length} {block.files.length === 1 ? "file" : "files"} changed
        </span>
        <span className="chat-card__meta">
          +{block.additions} −{block.deletions}
        </span>
        {session?.branch ? (
          <span className="chat-card__meta">
            <GitBranch size={12} aria-hidden /> {session.branch}
          </span>
        ) : null}
      </div>
      <ul className="tool-details__list">
        {block.files.map((f) => (
          <li key={f.path} className="tool-details__item">
            <span>{f.path}</span>
            <span className="tool-details__meta">
              {f.status} +{f.additions} −{f.deletions}
            </span>
          </li>
        ))}
      </ul>
      {open ? (
        <div className="chat-card__row">
          <Button
            size="sm"
            variant="primary"
            loading={commit.isPending}
            disabled={busy}
            onClick={() =>
              commit.mutate(
                { id: sessionId, message: title },
                {
                  onSuccess: (r) =>
                    toast.toast({
                      title: `Committed ${r.commit.sha.slice(0, 7)}`,
                      variant: "success",
                    }),
                  onError: fail("commit"),
                },
              )
            }
          >
            Commit
          </Button>
          <Button
            size="sm"
            variant="secondary"
            loading={pr.isPending}
            disabled={busy}
            onClick={() =>
              pr.mutate({ id: sessionId, title }, { onError: fail("open the pull request") })
            }
          >
            Open PR
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDiscard(true)}>
            Discard
          </Button>
        </div>
      ) : session && actionable && CHANGES_NOTE[session.changes] ? (
        <span className="chat-card__row chat-card__outcome">
          {session.changes === "discarded" ? (
            <CircleAlert size={14} aria-hidden />
          ) : (
            <Check size={14} aria-hidden />
          )}
          {CHANGES_NOTE[session.changes]}
          {session.prUrl ? (
            <a className="link" href={session.prUrl} target="_blank" rel="noreferrer">
              View pull request
            </a>
          ) : null}
        </span>
      ) : null}
      <ConfirmDialog
        open={confirmDiscard}
        onClose={() => setConfirmDiscard(false)}
        onConfirm={() =>
          discard.mutate(sessionId, {
            onSuccess: () => setConfirmDiscard(false),
            onError: fail("discard the changes"),
          })
        }
        title="Discard these changes?"
        description="The worktree goes back to the last commit. This can't be undone."
        confirmLabel="Discard"
        tone="danger"
        loading={discard.isPending}
      />
    </div>
  );
}
