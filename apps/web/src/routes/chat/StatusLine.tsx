import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { GitBranchIcon } from "@phosphor-icons/react/dist/csr/GitBranch";
import type { SessionDto } from "@polvo/shared";
import { Button, ConfirmDialog, Icon, Menu, MenuItem } from "@polvo/ui";
import { useMemo, useState } from "react";

import { useWorkspaces } from "../../api";
import { useSessionFreshness } from "../../api/chat";
import { useThreadProposals } from "../../api/proposals";
import { useThreadWork } from "../../api/work";
import type { Row } from "./history";
import { useSettings } from "./sheets";
import { statusLineOf, statusLineWords, type StatusLineState } from "./workState";

/** What the folder held when the newest finished turn of this conversation ended. */
function lastReport(rows: readonly Row[], sessionId: string | null) {
  if (!sessionId) return null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.kind === "turn" && r.sessionId === sessionId && r.run.report) return r.run.report;
  }
  return null;
}

/** A folder the chat's agent may work in. */
export interface LineFolder {
  id: string;
  name: string;
}

/**
 * What the owner is asked before the chat moves to another folder. A conversation that has
 * started ends there; one that has not leaves nothing behind.
 */
export function folderSwitchWords(
  name: string,
  started: boolean,
): { title: string; description: string; confirm: string } {
  return {
    title: `Start a new conversation in ${name}?`,
    description: started
      ? `This conversation ends here, and your next message starts a new one in ${name}. The earlier messages stay above a line, but the agent does not remember them. If this conversation has changes that are not sent yet, you are asked what to do with them first.`
      : `Nothing has been said in this conversation yet, so nothing is left behind. It starts in ${name}.`,
    confirm: "Start new conversation",
  };
}

/** Where the branch goes, then the rest of the state, each part after a middle dot. */
function Middle({ line }: { line: StatusLineState }) {
  if (!line.target && line.parts.length === 0) return null;
  return (
    <span className="status-line__parts">
      {line.target ? (
        <span className="status-line__part status-line__part--target" data-part="target">
          → {line.target}
        </span>
      ) : null}
      {line.parts.map((p) => (
        <span
          key={p.key}
          className={`status-line__part${p.tone === "waiting" ? " is-waiting" : ""}`}
          data-part={p.key}
        >
          {p.diff ? (
            <>
              {p.diff.words} <span className="status-line__add">+{p.diff.additions}</span>{" "}
              <span className="status-line__del">−{p.diff.deletions}</span>
            </>
          ) : (
            p.text
          )}
        </span>
      ))}
    </span>
  );
}

/**
 * The branch, as the way to another folder: a menu of the folders the agent may work in, the
 * current one marked. Picking another asks first, because it starts a new conversation; changes
 * nobody settled are asked about by the same dialog every other change of folder uses.
 */
function BranchMenu({
  threadId,
  head,
  current,
  folders,
  started,
}: {
  threadId: string;
  head: StatusLineState["head"];
  current: string | null;
  folders: readonly LineFolder[];
  started: boolean;
}) {
  const [next, setNext] = useState<LineFolder | null>(null);
  const { apply, question } = useSettings(threadId, () => undefined);
  const words = next ? folderSwitchWords(next.name, started) : null;
  return (
    <>
      <Menu
        aria-label="Folders this agent can work in"
        placement="top-start"
        trigger={(p) => (
          <Button
            {...p}
            variant="ghost"
            size="sm"
            className="status-line__branch"
            data-testid="status-branch"
            leadingIcon={<Icon icon={GitBranchIcon} size={14} />}
            trailingIcon={<Icon icon={CaretDownIcon} size={12} />}
            aria-label={`${head.spoken}. Work in another folder`}
            title="Work in another folder"
          >
            <span className={`status-line__name${head.branch ? " status-line__name--branch" : ""}`}>
              {head.text}
            </span>
          </Button>
        )}
      >
        {folders.map((f) => (
          <MenuItem
            key={f.id}
            icon={<Icon icon={f.id === current ? CheckIcon : FolderIcon} />}
            aria-current={f.id === current ? "true" : undefined}
            onSelect={() => (f.id === current ? undefined : setNext(f))}
          >
            {f.name}
            {f.id === current ? <span className="chat-sr">, in use</span> : null}
          </MenuItem>
        ))}
      </Menu>
      <ConfirmDialog
        open={next !== null}
        onClose={() => setNext(null)}
        onConfirm={() => {
          if (!next) return;
          // The dialog steps aside: the server may still ask about changes nobody settled.
          setNext(null);
          apply({ workspaceId: next.id }, `Now working in ${next.name}`);
        }}
        tone="primary"
        title={words?.title ?? ""}
        description={words?.description}
        confirmLabel={words?.confirm ?? ""}
      />
      {question}
    </>
  );
}

/**
 * The one line under the message box of a chat that works in a folder, and the only place the
 * folder's state is said: the branch (a menu of the agent's folders), where it goes, how far it is
 * from there, uncommitted files, and the open pull request as a link. The middle opens the Changes
 * sheet, where keeping, discarding, syncing and the pull requests are. Nothing at all for a chat
 * without a folder.
 */
export function StatusLine({
  threadId,
  session,
  workspaceName,
  rows,
  mergedInto,
  onOpen,
  folders = [],
  started = true,
}: {
  threadId: string;
  session: SessionDto | null;
  workspaceName: string | null;
  rows: readonly Row[];
  mergedInto: { title: string } | null;
  /** Open the Changes sheet. Null: the line is only read (an archived or deleted agent's chat). */
  onOpen: (() => void) | null;
  /** The folders the chat's agent may work in, the current one among them. */
  folders?: readonly LineFolder[];
  /** Something was said in this conversation: leaving it for another folder ends it. */
  started?: boolean;
}) {
  const hasFolder = workspaceName !== null;
  const workspaces = useWorkspaces().data;
  const proposals = useThreadProposals(threadId).data;
  const work = useThreadWork(hasFolder ? threadId : "").data;
  // Only a conversation with a copy of the folder has a branch to measure.
  const measured = hasFolder && session?.branch && !mergedInto ? session.id : null;
  const fresh = useSessionFreshness(measured).data;
  const report = useMemo(() => lastReport(rows, session?.id ?? null), [rows, session?.id]);
  const line = statusLineOf({
    session,
    workspaceName,
    baseBranch: workspaces?.find((w) => w.id === session?.workspaceId)?.defaultBranch ?? null,
    report,
    proposals: proposals ?? [],
    work: work ?? [],
    freshness: fresh?.items.find((f) => f.workspaceId === session?.workspaceId) ?? null,
    threadId,
    mergedInto,
  });
  if (!line) return null;
  const words = statusLineWords(line);
  const waiting = line.parts.some((p) => p.tone === "waiting");
  const current = session?.workspaceId ?? workspaces?.find((w) => w.name === workspaceName)?.id ?? null;
  // Offered only when there is another folder to go to, and never where nothing can be changed.
  const canSwitch =
    onOpen !== null &&
    mergedInto === null &&
    line.head.text !== "" &&
    folders.some((f) => f.id !== current);
  // Nothing to look at before the first message and after the lead merged a child, unless a
  // pull request waits there.
  const canOpen =
    onOpen !== null && mergedInto === null && (line.head.branch || line.parts.length > 0);
  const middle = <Middle line={line} />;
  return (
    <div
      className={`status-line${waiting ? " status-line--waiting" : ""}`}
      data-testid="status-line"
      role="group"
      aria-label="Folder and branch"
    >
      {line.head.text === "" ? null : canSwitch ? (
        <BranchMenu
          threadId={threadId}
          head={line.head}
          current={current}
          folders={folders}
          started={started}
        />
      ) : (
        <span className="status-line__head" data-testid="status-branch">
          <Icon icon={GitBranchIcon} size={14} />
          <span className={`status-line__name${line.head.branch ? " status-line__name--branch" : ""}`}>
            {line.head.text}
          </span>
        </span>
      )}
      {canOpen ? (
        <Button
          variant="ghost"
          size="sm"
          className="status-line__open"
          data-testid="status-open"
          aria-label={`${words}. Open the changes`}
          title="Open the changes"
          onClick={onOpen}
        >
          {line.target || line.parts.length > 0 ? middle : <span>Changes</span>}
        </Button>
      ) : line.target || line.parts.length > 0 ? (
        <span className="status-line__still">{middle}</span>
      ) : null}
      {line.pr ? (
        line.pr.href ? (
          <a
            className="polvo-link status-line__pr"
            data-testid="status-pr"
            href={line.pr.href}
            target="_blank"
            rel="noreferrer"
          >
            {line.pr.text}
            <Icon icon={ArrowSquareOutIcon} size={12} label="(opens GitHub)" />
          </a>
        ) : (
          <span className="status-line__pr" data-testid="status-pr">
            {line.pr.text}
          </span>
        )
      ) : null}
    </div>
  );
}
