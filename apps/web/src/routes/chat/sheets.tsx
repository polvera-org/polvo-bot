import type { DiffFile } from "@polvo/shared";
import {
  Banner,
  Button,
  Dialog,
  ListGroup,
  ListRow,
  Sheet,
  SkeletonList,
  useToast,
} from "@polvo/ui";
import { Check, ChevronDown, Folder, MessageCircle } from "lucide-react";
import { useState } from "react";

import {
  ApiError,
  useHarnesses,
  useSessionDiff,
  useUpdateThreadSettings,
  useWorkspaces,
  type Approval,
  type Session,
  type Thread,
} from "../../api";
import { useAnswerApproval } from "./cards";
import { fileVerb, plural, splitPath } from "./words";

/* ---- changes, file by file ---- */

function lineClass(line: string): string {
  if (line.startsWith("@@")) return "diff__line diff__line--hunk";
  if (line.startsWith("+")) return "diff__line diff__line--add";
  if (line.startsWith("-")) return "diff__line diff__line--del";
  return "diff__line";
}

function DiffFileView({ file, startOpen }: { file: DiffFile; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const { folder, name } = splitPath(file.path);
  return (
    <li className="diff-file" data-testid="diff-file">
      <button
        type="button"
        className="diff-file__head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="diff-file__verb">{fileVerb(file.status)}</span>
        <span className="diff-file__path">
          <span className="diff-file__folder">{folder}</span>
          {name}
        </span>
        {file.hidden ? null : (
          <span className="diff-file__count">
            <span className="diff-file__add">+{file.additions}</span>{" "}
            <span className="diff-file__del">−{file.deletions}</span>
            <span className="chat-sr">
              : {plural(file.additions, "line")} added, {file.deletions} removed
            </span>
          </span>
        )}
        <ChevronDown className="diff-file__chevron" aria-hidden />
      </button>
      {open ? (
        file.hidden ? (
          <p className="diff-file__private">
            A private file (keys or logins). What is in it is not shown, and it is never kept.
          </p>
        ) : (
          <pre className="diff polvo-scroll">
            {file.patch.split("\n").map((line, i) => (
              <span key={i} className={lineClass(line)}>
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
 * conversation stays where it was underneath.
 */
export function ChangesSheet({
  open,
  onClose,
  session,
  workspaceName,
  onKeep,
  onDiscard,
  keeping,
}: {
  open: boolean;
  onClose: () => void;
  session: Session | null;
  workspaceName: string | null;
  onKeep: () => void;
  onDiscard: () => void;
  keeping: boolean;
}) {
  const diff = useSessionDiff(session?.id ?? "", open);
  const files = diff.data?.files ?? [];
  const waiting = session?.changes === "uncommitted";
  return (
    <Sheet
      open={open}
      onClose={onClose}
      size="lg"
      title="Changes"
      description={
        diff.data
          ? `${plural(files.length, "file")}${workspaceName ? ` in ${workspaceName}` : ""}. Lines with + were added, lines with − were removed.`
          : undefined
      }
      footer={
        waiting ? (
          <>
            <Button variant="primary" loading={keeping} onClick={onKeep}>
              Keep changes
            </Button>
            <Button variant="ghost" onClick={onDiscard}>
              Discard…
            </Button>
          </>
        ) : undefined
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
          They are still there. Nothing was kept or discarded.
        </Banner>
      ) : files.length === 0 ? (
        <p className="sheet-note">No changes waiting in this conversation.</p>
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

/** The exact thing that will leave the machine, with Approve and Deny. */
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
        ? { title: "Pull request opened", variant: "success" }
        : { title: "Nothing was sent", variant: "info" },
    );
  });
  return (
    <Sheet
      open={approval !== null}
      onClose={onClose}
      size="sm"
      title={approval ? `Needs your OK: ${approval.action}` : "Needs your OK"}
      description={approval?.summary}
      footer={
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
        </>
      }
    >
      <dl className="chat-facts">
        {(approval?.details ?? []).map((d) => (
          <div key={d.label}>
            <dt>{d.label}</dt>
            <dd>{d.value}</dd>
          </div>
        ))}
      </dl>
      <p className="sheet-note">
        Approve does exactly this and nothing else. Close this to decide later; it waits in the chat.
      </p>
    </Sheet>
  );
}

/* ---- what the conversation thinks with ---- */

function useSettings(thread: Thread, onDone: () => void) {
  const update = useUpdateThreadSettings(thread.id);
  const { toast } = useToast();
  const apply = (body: Parameters<typeof update.mutate>[0], done: string) =>
    update.mutate(body, {
      onSuccess: () => {
        toast({ title: done, variant: "success" });
        onDone();
      },
      onError: (err) =>
        toast({
          title: err instanceof ApiError ? err.message : "Couldn't change that. Try again.",
          variant: "danger",
        }),
    });
  return { apply, busy: update.isPending };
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
  const { apply, busy } = useSettings(thread, onClose);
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
          No program is switched on in this space. Switch one on under Plugins.
        </p>
      ) : (
        (harnesses.data ?? []).map((h) => (
          <ListGroup
            key={h.id}
            title={h.name}
            headingLevel={3}
            sticky={false}
            aside={
              harness !== null && harness !== h.id ? "Starts a new conversation" : undefined
            }
          >
            {h.models.map((m) => {
              const current = harness === h.id && model === m.id;
              return (
                <ListRow
                  key={m.id}
                  title={m.name}
                  selected={current}
                  trailing={current ? <Check aria-label="In use" /> : undefined}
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
  const { apply, busy } = useSettings(thread, onClose);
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
              leading={<Folder aria-hidden />}
              title={w.name}
              selected={current === w.id}
              trailing={current === w.id ? <Check aria-label="In use" /> : undefined}
              actionLabel={`${w.name}${current === w.id ? ", in use" : ""}`}
              onClick={busy || current === w.id ? undefined : () => pick(w.id, w.name)}
            />
          ))}
          <ListRow
            leading={<MessageCircle aria-hidden />}
            title="No folder"
            subtitle="Just chat. Nothing to keep or discard."
            selected={current === null}
            trailing={current === null ? <Check aria-label="In use" /> : undefined}
            actionLabel={`No folder${current === null ? ", in use" : ""}`}
            onClick={busy || current === null ? undefined : () => pick(null, "")}
          />
        </ListGroup>
      )}
      <p className="sheet-note">
        {started
          ? "Changing the folder starts a new conversation. Earlier messages stay above a line."
          : "Add folders under Settings › Workspaces."}
      </p>
    </Sheet>
  );
}

/* ---- /new and /clear ---- */

export type ResetMode = "new" | "clear";

/**
 * Asked before a conversation is reset when that would leave something behind: `/clear` always
 * (it hides messages), and either one while changes are waiting (they must be kept or discarded
 * first, and this says so instead of failing).
 */
export function ResetDialog({
  mode,
  agentName,
  hasChanges,
  busy,
  onClose,
  onReset,
}: {
  mode: ResetMode | null;
  agentName: string;
  hasChanges: boolean;
  busy: "keep" | "discard" | "plain" | null;
  onClose: () => void;
  /** `keep` / `discard` settle the waiting changes first, then reset. */
  onReset: (changes: "keep" | "discard" | "plain") => void;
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
        hasChanges ? (
          <>
            <Button
              variant="primary"
              loading={busy === "keep"}
              disabled={busy !== null}
              onClick={() => onReset("keep")}
            >
              Keep changes and {verb}
            </Button>
            <Button
              variant="danger"
              loading={busy === "discard"}
              disabled={busy !== null}
              onClick={() => onReset("discard")}
            >
              Discard changes and {verb}
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button
              variant={clear ? "danger" : "primary"}
              loading={busy === "plain"}
              disabled={busy !== null}
              onClick={() => onReset("plain")}
            >
              {clear ? "Clear this chat" : "Start new conversation"}
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
          </>
        )
      }
    >
      {hasChanges ? (
        <Banner tone="warning" title="There are changes nobody kept or discarded.">
          They belong to this conversation, so decide what happens to them first.
        </Banner>
      ) : null}
    </Dialog>
  );
}
