import type { DiffFile, ThreadSettingsInput } from "@polvo/shared";
import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { GitPullRequestIcon } from "@phosphor-icons/react/dist/csr/GitPullRequest";
import {
  Banner,
  Button,
  Dialog,
  Icon,
  ListGroup,
  ListRow,
  Sheet,
  SkeletonList,
  useToast,
} from "@polvo/ui";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";

import {
  ApiError,
  errorMessage,
  unsavedWorkOf,
  useHarnesses,
  useProposalDiff,
  useSessionActionPending,
  useSessionDiff,
  useUpdateThreadSettings,
  useWorkDiff,
  useWorkspaces,
  type Approval,
  type Proposal,
  type Session,
  type SessionWork,
  type Thread,
  type UnsavedWorkDetails,
  type WorkDecision,
} from "../../api";
import { useAnswerApproval } from "../../components/ApprovalCard";
import { FactValue } from "../../components/ChatCard";
import { safeHref } from "../../lib/links";
import { markdownToPlain } from "../../lib/plainText";
import { fileVerb, plural, splitPath, type FileStatus } from "./words";

/* ---- changes, file by file ---- */

/** A patch's lines with their classes. The header git prints before the first `@@` ("diff --git",
    "--- a/…", "+++ b/…") is quiet like a hunk line: it is not a line added or removed. */
function patchLines(patch: string): { line: string; className: string }[] {
  let body = false;
  return patch.split("\n").map((line) => {
    if (line.startsWith("@@")) body = true;
    return { line, className: body ? lineClass(line) : "diff__line diff__line--hunk" };
  });
}

function lineClass(line: string): string {
  if (line.startsWith("@@")) return "diff__line diff__line--hunk";
  if (line.startsWith("+")) return "diff__line diff__line--add";
  if (line.startsWith("-")) return "diff__line diff__line--del";
  return "diff__line";
}

/** A file as a diff row draws it: the chat's changes, a proposal's, or a run's memory change. */
export type DiffRowFile = Pick<DiffFile, "path" | "additions" | "deletions" | "hidden"> & {
  status: FileStatus;
  /** Null: not shown (hidden, binary, or left out for size). */
  patch: string | null;
  binary?: boolean;
  /** The patch was left out for size. */
  truncated?: boolean;
};

const PRIVATE_NOTE =
  "A private file (keys or logins). What is in it is not shown, and it is never kept.";

/** Why a file has no lines to show, when it is not a private one. */
const unshown = (file: DiffRowFile) =>
  file.binary
    ? "Not a text file, so there are no lines to show."
    : file.truncated
      ? "Too large to show here."
      : "Its lines are not shown.";

export function DiffFileView({
  file,
  startOpen,
  privateNote = PRIVATE_NOTE,
}: {
  file: DiffRowFile;
  startOpen: boolean;
  /** What an open private file says instead of its lines. */
  privateNote?: string;
}) {
  const [open, setOpen] = useState(startOpen);
  const { folder, name } = splitPath(file.path);
  return (
    <li className="diff-file" data-testid="diff-file">
      <Button
        variant="ghost"
        className="diff-file__head chat-plain"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="diff-file__verb">{fileVerb(file.status)}</span>
        <span className="diff-file__path">
          <span className="diff-file__folder">{folder}</span>
          {name}
        </span>
        {file.hidden || file.binary ? null : (
          <span className="diff-file__count">
            <span className="diff-file__add">+{file.additions}</span>{" "}
            <span className="diff-file__del">−{file.deletions}</span>
            <span className="chat-sr">
              : {plural(file.additions, "line")} added, {file.deletions} removed
            </span>
          </span>
        )}
        <Icon icon={CaretDownIcon} size={16} className="diff-file__chevron" />
      </Button>
      {open ? (
        file.hidden ? (
          <p className="diff-file__private">{privateNote}</p>
        ) : file.patch === null ? (
          <p className="diff-file__private">{unshown(file)}</p>
        ) : (
          <pre className="diff polvo-scroll">
            {patchLines(file.patch).map(({ line, className }, i) => (
              <span key={i} className={className}>
                {line === "" ? " " : line}
                {"\n"}
              </span>
            ))}
          </pre>
        )
      ) : null}
    </li>
  );
}

/**
 * What the agent changed, as the lines added and removed in each file. A sheet, so the
 * conversation stays where it was underneath. It is also where the owner acts on the changes by
 * hand: keep them, discard them, or ask for a pull request. Nothing in the conversation asks; the
 * status line under the message box opens this. It also holds what used to stand above the
 * message box: "Fetch and sync" while the folder is behind (`sync`, first), and the chat's pull
 * requests and its work on GitHub (`more`, last, quietly).
 */
export function ChangesSheet({
  open,
  onClose,
  session,
  workspaceName,
  onKeep,
  onDiscard,
  onRequestPr,
  keeping,
  busy = false,
  sync,
  more,
}: {
  open: boolean;
  onClose: () => void;
  session: Session | null;
  workspaceName: string | null;
  onKeep: () => void;
  onDiscard: () => void;
  /** Ask for a pull request (the approval card follows). Null: not from here (a merged child). */
  onRequestPr: (() => void) | null;
  keeping: boolean;
  /** A run is going or the conversation is being compacted: the actions wait. */
  busy?: boolean;
  /** How far the folder is behind its base, with "Fetch and sync". Draws nothing when level. */
  sync?: ReactNode;
  /** The chat's pull requests and its work on GitHub, each under its own small heading. */
  more?: ReactNode;
}) {
  const waiting = session?.changes === "uncommitted";
  // Read only while there is something uncommitted: a clean folder has no diff to show.
  const diff = useSessionDiff(session?.id ?? "", open && waiting);
  const prPending = useSessionActionPending("pr");
  const files = waiting ? (diff.data?.files ?? []) : [];
  const kept = session?.changes === "committed";
  const canPr = Boolean(session?.canOpenPr && onRequestPr && (waiting || kept));
  const prHref = session?.changes === "pr_open" ? safeHref(session.prUrl) : undefined;
  const wait = busy ? "Wait until the agent is done." : undefined;
  const pr = canPr ? (
    <Button
      leadingIcon={<Icon icon={GitPullRequestIcon} />}
      loading={prPending}
      disabled={busy}
      title={wait}
      onClick={onRequestPr ?? undefined}
    >
      {prPending ? "Writing the description…" : "Open a pull request…"}
    </Button>
  ) : null;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      size="lg"
      title="Changes"
      description={
        waiting && diff.data
          ? `${plural(files.length, "file")}${workspaceName ? ` in ${workspaceName}` : ""}. Lines with + were added, lines with − were removed.`
          : undefined
      }
      footer={
        waiting ? (
          <>
            <Button variant="ghost" disabled={busy} title={wait} onClick={onDiscard}>
              Discard…
            </Button>
            {pr}
            <Button
              variant="primary"
              loading={keeping}
              disabled={busy}
              title={wait}
              onClick={onKeep}
            >
              {keeping ? "Writing the message…" : "Keep changes"}
            </Button>
          </>
        ) : (
          (pr ?? undefined)
        )
      }
    >
      {sync}
      {!waiting ? (
        <p className="sheet-note" data-testid="changes-none">
          {kept ? KEPT_NOTE : prHref ? SENT_NOTE : NONE_NOTE}
        </p>
      ) : diff.isPending ? (
        <SkeletonList label="Loading the changes" rows={4} />
      ) : diff.isError ? (
        <Banner
          tone="danger"
          title="Couldn't load the changes."
          action={
            <Button size="sm" onClick={() => void diff.refetch()}>
              Try again
            </Button>
          }
        >
          They are still there. Nothing was kept or discarded.
        </Banner>
      ) : files.length === 0 ? (
        <p className="sheet-note" data-testid="changes-none">
          {NONE_NOTE}
        </p>
      ) : (
        <ul className="diff-files" role="list">
          {files.map((f, i) => (
            <DiffFileView key={f.path} file={f} startOpen={i === 0 && !f.hidden} />
          ))}
        </ul>
      )}
      {waiting && files.length > 0 ? <p className="sheet-note">{WAITING_NOTE}</p> : null}
      {prHref ? (
        <p className="sheet-note">
          <a className="polvo-link" href={prHref} target="_blank" rel="noreferrer">
            See the pull request on GitHub
          </a>
        </p>
      ) : null}
      {more}
    </Sheet>
  );
}

/** What the Changes sheet says under the files while nobody has kept them. */
export const WAITING_NOTE =
  "Nothing is saved yet. Keeping saves these files in the project's history; discarding puts them back.";
export const NONE_NOTE = "No changes waiting in this conversation.";
/** What it says when everything is kept and nothing went out. */
export const KEPT_NOTE =
  "No uncommitted files. The kept changes are saved in the project's history and not sent anywhere yet.";
/** What it says when everything went out as a pull request. */
export const SENT_NOTE = "No uncommitted files. The changes were sent for review as a pull request.";

/**
 * "View changes" of a pull request proposal: what the owner approves, as pinned (its base commit
 * to its commit), file by file, with the same rows as the chat's changes. Read-only: the card
 * holds the buttons.
 */
export function ProposalChangesSheet({
  open,
  onClose,
  proposal: p,
}: {
  open: boolean;
  onClose: () => void;
  proposal: Proposal;
}) {
  const diff = useProposalDiff(p, open);
  const files = diff.data?.files ?? [];
  // The proposal moved after its card was drawn: this is no longer what the card shows.
  const moved = !!diff.data && diff.data.tipSha !== p.tipSha;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      size="lg"
      title={`Changes in ${p.title}`}
      description={
        diff.data
          ? `${plural(files.length, "file")}, ${diff.data.branch} → ${diff.data.base} at ${diff.data.tipSha.slice(0, 12)}. Lines with + were added, lines with − were removed.`
          : undefined
      }
    >
      {diff.isPending ? (
        <SkeletonList label="Loading the changes" rows={4} />
      ) : diff.isError ? (
        <Banner
          tone="danger"
          title="Couldn't load the changes."
          action={
            <Button size="sm" onClick={() => void diff.refetch()}>
              Try again
            </Button>
          }
        >
          Nothing was approved or sent.
        </Banner>
      ) : (
        <>
          {moved ? (
            <Banner tone="warning" title="This proposal changed since its card was drawn.">
              These are its changes now. Look at its card again before you approve it.
            </Banner>
          ) : null}
          {diff.data?.truncated ? (
            <p className="sheet-note">
              Some files are too large to show here. Their numbers are still counted above.
            </p>
          ) : null}
          {files.length === 0 ? (
            <p className="sheet-note">No changes in this range.</p>
          ) : (
            <ul className="diff-files" role="list">
              {files.map((f, i) => (
                <DiffFileView key={f.path} file={f} startOpen={i === 0 && !f.hidden} />
              ))}
            </ul>
          )}
        </>
      )}
    </Sheet>
  );
}

/**
 * "View changes" of a row of the chat's work on GitHub: the folder's changes, read-only, with the
 * same rows as the chat's changes. Those rows hold no buttons that change anything.
 */
export function WorkChangesSheet({
  open,
  onClose,
  work,
  branch,
}: {
  open: boolean;
  onClose: () => void;
  work: Pick<SessionWork, "sessionId" | "workspaceId" | "workspaceName" | "remoteBranch">;
  branch: string;
}) {
  // Pushed: the branch as the host's mirror has it, base to tip. Not pushed yet: the folder's
  // changes still waiting in the chat.
  const pushed = work.remoteBranch !== null;
  const branchDiff = useWorkDiff(work.sessionId, work.workspaceId, open && pushed);
  const waiting = useSessionDiff(work.sessionId, open && !pushed, work.workspaceId);
  const diff = pushed ? branchDiff : waiting;
  // The API answers 404 when the folder has nothing waiting: that is an empty list, not an error.
  const nothing = diff.error instanceof ApiError && diff.error.status === 404;
  const files = diff.data?.files ?? [];
  return (
    <Sheet
      open={open}
      onClose={onClose}
      size="lg"
      title={`Changes in ${branch}`}
      description={
        diff.data
          ? `${plural(files.length, "file")}${work.workspaceName ? ` in ${work.workspaceName}` : ""}. Lines with + were added, lines with − were removed.`
          : undefined
      }
    >
      {diff.isPending && !nothing ? (
        <SkeletonList label="Loading the changes" rows={4} />
      ) : diff.isError && !nothing ? (
        <Banner
          tone="danger"
          title="Couldn't load the changes."
          action={
            <Button size="sm" onClick={() => void diff.refetch()}>
              Try again
            </Button>
          }
        />
      ) : files.length === 0 ? (
        <p className="sheet-note">No changes waiting in this folder.</p>
      ) : (
        <ul className="diff-files" role="list">
          {files.map((f, i) => (
            <DiffFileView key={f.path} file={f} startOpen={i === 0 && !f.hidden} />
          ))}
        </ul>
      )}
    </Sheet>
  );
}

/* ---- an approval the owner started (a pull request) ---- */

/** The exact thing that will leave the machine, with Allow and Not now. */
export function ApprovalSheet({
  approval,
  onClose,
}: {
  approval: Approval | null;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const { answer, pending } = useAnswerApproval(approval?.id ?? "", (decision) => {
    onClose();
    toast(
      decision === "approve"
        ? { title: "Allowed. The pull request opens in a moment.", variant: "success" }
        : { title: "Nothing was sent", variant: "info" },
    );
  });
  return (
    <Sheet
      open={approval !== null}
      onClose={onClose}
      size="sm"
      title={approval ? `Needs your OK: ${approval.action}` : "Needs your OK"}
      description={approval ? markdownToPlain(approval.summary) : undefined}
      footer={
        <>
          <Button
            loading={pending === "deny"}
            disabled={pending !== undefined}
            onClick={() => answer("deny")}
          >
            Not now
          </Button>
          <Button
            variant="primary"
            loading={pending === "approve"}
            disabled={pending !== undefined}
            onClick={() => answer("approve")}
          >
            Allow
          </Button>
        </>
      }
    >
      <dl className="chat-facts">
        {(approval?.details ?? []).map((d) => (
          <div key={d.label}>
            <dt>{d.label}</dt>
            <FactValue label={d.label} value={d.value} />
          </div>
        ))}
      </dl>
      <p className="sheet-note">
        Allow does exactly this and nothing else. Close this to decide later; it waits in the chat.
      </p>
    </Sheet>
  );
}

/* ---- what the conversation thinks with ---- */

/**
 * Applies a settings change. A change that ends the conversation while changes are waiting comes
 * back 409 `unsaved_work`; then `unsaved` holds the question and `answer` repeats the same change
 * with the owner's decision.
 */
export function useSettings(threadId: string, onDone: () => void) {
  const update = useUpdateThreadSettings(threadId);
  const { toast } = useToast();
  const [asking, setAsking] = useState<{
    body: ThreadSettingsInput;
    done: string;
    unsaved: UnsavedWorkDetails;
  } | null>(null);
  const apply = (body: ThreadSettingsInput, done: string) =>
    update.mutate(body, {
      onSuccess: () => {
        setAsking(null);
        toast({ title: done, variant: "success" });
        onDone();
      },
      onError: (err) => {
        const unsaved = unsavedWorkOf(err);
        if (unsaved && !body.decision) {
          setAsking({ body, done, unsaved });
          return;
        }
        setAsking(null);
        toast({ title: errorMessage(err, "Couldn't change that. Try again."), variant: "danger" });
      },
    });
  const question = (
    <UnsavedWorkDialog
      unsaved={asking?.unsaved ?? null}
      busy={update.isPending && update.variables?.decision ? update.variables.decision : null}
      onClose={() => setAsking(null)}
      onAnswer={(decision) =>
        asking &&
        apply(
          // A commit's message is written by the server.
          { ...asking.body, decision },
          asking.done,
        )
      }
    />
  );
  return { apply, busy: update.isPending, question };
}

/**
 * "Thinks with…": the program and model behind this conversation. Tucked away on purpose: the
 * agent (or the router) picks well on its own, and nobody has to know these names to chat.
 */
export function ModelSheet({
  open,
  onClose,
  thread,
}: {
  open: boolean;
  onClose: () => void;
  thread: Thread;
}) {
  const harnesses = useHarnesses();
  const { apply, busy, question } = useSettings(thread.id, onClose);
  const { harness, model } = thread.segment;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      size="sm"
      title="Thinks with"
      description={`The program and model ${thread.title} uses in this conversation. Left alone, it picks for each task.`}
    >
      {harnesses.isPending ? (
        <SkeletonList label="Loading" rows={3} />
      ) : (harnesses.data ?? []).length === 0 ? (
        <p className="sheet-note">
          No program is switched on in this space.{" "}
          <Link to="/settings/ai" onClick={onClose}>
            Connect one in Settings, AI connection
          </Link>
          .
        </p>
      ) : (
        (harnesses.data ?? []).map((h) => (
          <ListGroup
            key={h.id}
            title={h.name}
            headingLevel={3}
            sticky={false}
            aside={harness !== null && harness !== h.id ? "Starts a new conversation" : undefined}
          >
            {h.models.map((m) => {
              const current = harness === h.id && model === m.id;
              return (
                <ListRow
                  key={m.id}
                  title={m.name}
                  selected={current}
                  trailing={current ? <Icon icon={CheckIcon} label="In use" /> : undefined}
                  actionLabel={`${m.name}${current ? ", in use" : ""}`}
                  onClick={
                    busy || current
                      ? undefined
                      : () =>
                          apply(
                            { harness: h.id, model: m.id },
                            harness !== null && harness !== h.id
                              ? `New conversation with ${m.name}`
                              : `Now thinking with ${m.name}`,
                          )
                  }
                />
              );
            })}
          </ListGroup>
        ))
      )}
      <p className="sheet-note">
        Another model of the same program applies from your next message. Another program starts a
        new conversation, because it cannot read what the first one remembers.
      </p>
      {question}
    </Sheet>
  );
}

/** "Works in…": the folder or code project this conversation may work in. */
export function WorkspaceSheet({
  open,
  onClose,
  thread,
}: {
  open: boolean;
  onClose: () => void;
  thread: Thread;
}) {
  const workspaces = useWorkspaces();
  const { apply, busy, question } = useSettings(thread.id, onClose);
  const current = thread.segment.workspaceId;
  const started = thread.segment.sessionId !== null;
  const pick = (id: string | null, name: string) =>
    apply({ workspaceId: id }, id ? `Now working in ${name}` : "Now just chatting, in no folder");
  return (
    <Sheet
      open={open}
      onClose={onClose}
      size="sm"
      title="Works in"
      description={`The folder or code project ${thread.title} may read and change in this conversation.`}
    >
      {workspaces.isPending ? (
        <SkeletonList label="Loading" rows={3} />
      ) : (
        <ListGroup aria-label="Folders" sticky={false}>
          {(workspaces.data ?? []).map((w) => (
            <ListRow
              key={w.id}
              leading={<Icon icon={FolderIcon} />}
              title={w.name}
              selected={current === w.id}
              trailing={current === w.id ? <Icon icon={CheckIcon} label="In use" /> : undefined}
              actionLabel={`${w.name}${current === w.id ? ", in use" : ""}`}
              onClick={busy || current === w.id ? undefined : () => pick(w.id, w.name)}
            />
          ))}
          <ListRow
            leading={<Icon icon={ChatCircleIcon} />}
            title="No folder"
            subtitle="Just chat. Nothing to keep or discard."
            selected={current === null}
            trailing={current === null ? <Icon icon={CheckIcon} label="In use" /> : undefined}
            actionLabel={`No folder${current === null ? ", in use" : ""}`}
            onClick={busy || current === null ? undefined : () => pick(null, "")}
          />
        </ListGroup>
      )}
      <p className="sheet-note">
        {started
          ? "Changing the folder starts a new conversation. Earlier messages stay above a line."
          : "Add folders under Settings › Folders."}
      </p>
      {question}
    </Sheet>
  );
}

/* ---- unsaved work: asked before a conversation ends ---- */

/** How the owner answered "what about the unsaved work?"; `plain` = there was nothing to ask. */
export type ResetAnswer = WorkDecision | "plain";

/** "3 files changed (+12 −4)", and the steps kept in the app that discarding would drop. */
function unsavedFacts(u: UnsavedWorkDetails): string {
  const files =
    u.files > 0 ? `${plural(u.files, "file")} changed (+${u.additions} −${u.deletions})` : null;
  const kept =
    u.appCommits > 0
      ? `${plural(u.appCommits, "set")} of kept changes not sent anywhere yet. Discarding drops ${u.appCommits === 1 ? "it" : "them"} too.`
      : null;
  return [files ? `${files}.` : null, kept].filter(Boolean).join(" ");
}

function UnsavedButtons({
  unsaved,
  verb,
  busy,
  onAnswer,
  onClose,
}: {
  unsaved: UnsavedWorkDetails;
  verb: string;
  busy: ResetAnswer | null;
  onAnswer: (answer: ResetAnswer) => void;
  onClose: () => void;
}) {
  const offers = (d: WorkDecision) => unsaved.options.includes(d);
  return (
    <>
      {offers("commit") ? (
        <Button
          variant="primary"
          loading={busy === "commit"}
          disabled={busy !== null}
          onClick={() => onAnswer("commit")}
        >
          Keep changes and {verb}
        </Button>
      ) : null}
      {offers("discard") ? (
        <Button
          variant="danger"
          loading={busy === "discard"}
          disabled={busy !== null}
          onClick={() => onAnswer("discard")}
        >
          Discard changes and {verb}
        </Button>
      ) : null}
      {offers("carry") ? (
        <Button
          loading={busy === "carry"}
          disabled={busy !== null}
          onClick={() => onAnswer("carry")}
        >
          Take the changes along
        </Button>
      ) : null}
      <Button variant="ghost" onClick={onClose}>
        Cancel
      </Button>
    </>
  );
}

function UnsavedNote({ unsaved }: { unsaved: UnsavedWorkDetails }) {
  const facts = unsavedFacts(unsaved);
  return (
    <Banner tone="warning" title="There are changes nobody kept or discarded.">
      They belong to this conversation, so decide what happens to them first.
      {facts ? ` ${facts}` : ""}
    </Banner>
  );
}

/**
 * Changing what the conversation thinks with or where it works ends the conversation; with
 * unsaved changes the server asks first (409), and this is the question.
 */
export function UnsavedWorkDialog({
  unsaved,
  busy,
  onAnswer,
  onClose,
}: {
  unsaved: UnsavedWorkDetails | null;
  busy: ResetAnswer | null;
  onAnswer: (answer: WorkDecision) => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={unsaved !== null}
      onClose={onClose}
      size="sm"
      title="First, the changes"
      description="This starts a new conversation, and the changes from this one are not kept yet."
      footer={
        unsaved ? (
          <UnsavedButtons
            unsaved={unsaved}
            verb="switch"
            busy={busy}
            onAnswer={(a) => a !== "plain" && onAnswer(a)}
            onClose={onClose}
          />
        ) : undefined
      }
    >
      {unsaved ? <UnsavedNote unsaved={unsaved} /> : null}
    </Dialog>
  );
}

/* ---- /new and /clear ---- */

export type ResetMode = "new" | "clear";

/**
 * Asked before a conversation is reset when that would leave something behind: `/clear` always
 * (it hides messages), and either one when the server says changes are waiting (409
 * `unsaved_work`: they must be kept or discarded first, and this asks instead of failing).
 */
export function ResetDialog({
  mode,
  agentName,
  unsaved,
  busy,
  onClose,
  onReset,
}: {
  mode: ResetMode | null;
  agentName: string;
  /** What the server said is unsaved; null when nothing is (or nothing is known yet). */
  unsaved: UnsavedWorkDetails | null;
  busy: ResetAnswer | null;
  onClose: () => void;
  /** A decision settles the waiting changes on the way; `plain` resets with nothing to settle. */
  onReset: (answer: ResetAnswer) => void;
}) {
  const clear = mode === "clear";
  const what = clear
    ? `The messages in this chat are hidden and ${agentName} starts fresh, remembering none of them. What it made (files, pages) stays.`
    : `${agentName} starts fresh and does not remember this conversation. The messages stay above a line.`;
  const verb = clear ? "clear" : "start new";
  return (
    <Dialog
      open={mode !== null}
      onClose={onClose}
      size="sm"
      title={clear ? `Clear this chat with ${agentName}?` : "Start a new conversation?"}
      description={what}
      footer={
        unsaved ? (
          <UnsavedButtons
            unsaved={unsaved}
            verb={verb}
            busy={busy}
            onAnswer={onReset}
            onClose={onClose}
          />
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant={clear ? "danger" : "primary"}
              loading={busy === "plain"}
              disabled={busy !== null}
              onClick={() => onReset("plain")}
            >
              {clear ? "Clear this chat" : "Start new conversation"}
            </Button>
          </>
        )
      }
    >
      {unsaved ? <UnsavedNote unsaved={unsaved} /> : null}
    </Dialog>
  );
}
