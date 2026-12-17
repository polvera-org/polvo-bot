import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { CaretDownIcon } from "@phosphor-icons/react/dist/csr/CaretDown";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import type { SessionDto, ThreadSegment, ThreadWorkspaceDto } from "@polvo/shared";
import { Button, Icon, Popover, Sheet } from "@polvo/ui";
import { useMemo, useState, type ReactNode } from "react";

import { useHarnesses, useThreadWorkspace, useWorkspaces } from "../../api";
import { useSessionFreshness } from "../../api/chat";
import { useThreadWork } from "../../api/work";
import { useIsPhone } from "../../lib/viewport";
import { Helpers } from "./Helpers";
import type { Row } from "./history";
import { SETUP_TITLE, SetupPanel } from "./SetupPanel";
import { setupLineOf, type SetupLine } from "./setup";
import { useSettings } from "./sheets";
import {
  branchFactsOf,
  statusLineOf,
  statusLineWords,
  type StatusLineInput,
  type StatusPart,
} from "./workState";

/** What the folder held when the newest finished turn of this conversation ended. */
function lastReport(rows: readonly Row[], sessionId: string | null) {
  if (!sessionId) return null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.kind === "turn" && r.sessionId === sessionId && r.run.report) return r.run.report;
  }
  return null;
}

/** "2 folders behind", "2 behind" on a phone. */
const behindText = (n: number, phone: boolean) =>
  phone ? `${n} behind` : `${n} ${n === 1 ? "folder" : "folders"} behind`;

/** "1 more folder picked, not in use by this program". */
const unusedText = (n: number) =>
  `${n} more ${n === 1 ? "folder" : "folders"} picked, not in use by this program`;

/** The setup in words, for the button's name. */
function setupWords(line: SetupLine): string {
  return [
    line.spokenModel,
    line.folders,
    line.unused > 0 ? unusedText(line.unused) : null,
    line.behind > 0 ? behindText(line.behind, false) : null,
  ]
    .filter(Boolean)
    .join(". ");
}

/** Model · folders · how many are behind: the setup part of the line. */
function SetupParts({ line, phone }: { line: SetupLine; phone: boolean }) {
  return (
    <span className="status-line__parts">
      <span className="status-line__part" data-part="model">
        <span className="status-line__name">{line.model}</span>
      </span>
      <span className="status-line__part status-line__part--folders" data-part="folders">
        <Icon icon={FolderIcon} size={14} />
        <span className="status-line__name">{line.folders}</span>
      </span>
      {line.behind > 0 ? (
        <span className="status-line__part" data-part="behind">
          {behindText(line.behind, phone)}
        </span>
      ) : null}
    </span>
  );
}

/** The files nobody kept and the pull request parts, each after a middle dot. */
function ChangeParts({ parts, phone }: { parts: readonly StatusPart[]; phone: boolean }) {
  return (
    <span className="status-line__parts">
      {parts.map((p) => (
        <span
          key={p.key}
          className={`status-line__part${p.tone === "waiting" ? " is-waiting" : ""}`}
          data-part={p.key}
        >
          {p.diff ? (
            <>
              {phone ? p.diff.short : p.diff.words}{" "}
              <span className="status-line__add">+{p.diff.additions}</span>{" "}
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
 * The Changes sheet's line about the branch, now that the line under the box names none: the
 * branch, where it goes, how far ahead or behind it is and what is not pushed yet.
 */
export function BranchState({
  threadId,
  session,
  workspaceName,
  mergedInto,
}: {
  threadId: string;
  session: SessionDto | null;
  workspaceName: string | null;
  mergedInto: { title: string } | null;
}) {
  const facts = useLineInput({ threadId, session, workspaceName, rows: [], mergedInto });
  const b = branchFactsOf(facts);
  if (!b) return null;
  return (
    <p className="sheet-note branch-state" data-testid="branch-state">
      <span className="branch-state__branch">{b.branch}</span>
      {b.target ? <> → {b.target}</> : null}
      {b.lines.length > 0 ? `. ${b.lines.join(". ")}.` : null}
    </p>
  );
}

/** What the line and the Changes sheet read about the conversation's branch. */
function useLineInput({
  threadId,
  session,
  workspaceName,
  rows,
  mergedInto,
}: {
  threadId: string;
  session: SessionDto | null;
  workspaceName: string | null;
  rows: readonly Row[];
  mergedInto: { title: string } | null;
}): StatusLineInput {
  const hasFolder = workspaceName !== null;
  const workspaces = useWorkspaces().data;
  // The chat's picked target for its start folder (I7), before the folder's default branch.
  const picked = useThreadWorkspace(threadId).data?.folders.find(
    (f) => f.primary && f.workspaceId === session?.workspaceId,
  )?.baseBranch;
  const work = useThreadWork(hasFolder ? threadId : "").data;
  // Only a conversation with a copy of the folder has a branch to measure.
  const measured = hasFolder && session?.branch && !mergedInto ? session.id : null;
  const fresh = useSessionFreshness(measured).data;
  const report = useMemo(() => lastReport(rows, session?.id ?? null), [rows, session?.id]);
  return {
    session,
    workspaceName,
    baseBranch:
      picked ?? workspaces?.find((w) => w.id === session?.workspaceId)?.defaultBranch ?? null,
    report,
    work: work ?? [],
    freshness: fresh?.items.find((f) => f.workspaceId === session?.workspaceId) ?? null,
    mergedInto,
  };
}

/**
 * The one line under the message box, on every chat: what the next message thinks with and where
 * it works (`Opus 4.5 · polvo-bot +2 · 2 folders behind`), then what the last one left
 * (`3 uncommitted files +12 −4`, the pull request). The setup opens its panel (a popover above
 * the line, a sheet on a phone); the changes open the Changes sheet. No branch: the panel's
 * folder rows and the Changes sheet say it.
 */
export function StatusLine({
  threadId,
  segment,
  session,
  rows,
  mergedInto,
  onOpen,
  agentName,
  busy = false,
  open: openProp,
  onOpenChange,
}: {
  threadId: string;
  /** The segment the next message goes to: whether it started, and its folder's name. */
  segment: ThreadSegment;
  session: SessionDto | null;
  rows: readonly Row[];
  mergedInto: { title: string } | null;
  /** Open the Changes sheet. Null: the line is only read (an archived or deleted agent's chat). */
  onOpen: (() => void) | null;
  agentName: string;
  /** A run is going: Sync waits. */
  busy?: boolean;
  /** The setup panel, when the screen opens it too ("/model"). Omit: the line keeps it. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const phone = useIsPhone();
  const [inner, setInner] = useState(false);
  const open = openProp ?? inner;
  const setOpen = (next: boolean | ((v: boolean) => boolean)) => {
    const v = typeof next === "function" ? next(open) : next;
    setInner(v);
    onOpenChange?.(v);
  };
  const harnesses = useHarnesses().data;
  // The setup half waits for the server's word on it; the changes half does not.
  const ws = useThreadWorkspace(threadId).data;
  // Outside the panel: the panel closes on Apply, and the server may still ask about changes.
  const { apply, question } = useSettings(threadId, () => undefined);
  const input = useLineInput({
    threadId,
    session,
    workspaceName: segment.workspaceName,
    rows,
    mergedInto,
  });
  const setup = ws ? setupLineOf(ws, harnesses) : null;
  const changes = statusLineOf(input);
  const waiting = changes.parts.some((p) => p.tone === "waiting");
  const editable = onOpen !== null && mergedInto === null;
  // Kept or sent changes have nothing to count, but the Changes sheet is where they are pushed,
  // proposed and followed (ahead, not pushed yet, the pull requests).
  const kept =
    changes.parts.length === 0 &&
    (session?.changes === "committed" || session?.changes === "pr_open");
  const canOpen = editable && (changes.parts.length > 0 || kept);

  const panel = (ws: ThreadWorkspaceDto, frame: (body: ReactNode, foot: ReactNode) => ReactNode) => (
    <SetupPanel
      ws={ws}
      agentName={agentName}
      started={segment.sessionId !== null}
      sessionId={segment.sessionId}
      busy={busy}
      onApply={apply}
      onClose={() => setOpen(false)}
      frame={frame}
    />
  );
  const trigger = (setup: SetupLine) => (props: object) => (
    <Button
      {...props}
      variant="ghost"
      size="sm"
      className="status-line__setup"
      data-testid="status-setup"
      aria-label={`${setupWords(setup)}. Change model and folders`}
      title={`${setup.spokenModel}. Change model and folders`}
      trailingIcon={<Icon icon={CaretDownIcon} size={12} />}
    >
      <SetupParts line={setup} phone={phone} />
    </Button>
  );

  return (
    <div
      className={`status-line${waiting ? " status-line--waiting" : ""}`}
      data-testid="status-line"
      role="group"
      aria-label="Setup and changes"
    >
      {!ws || !setup ? null : !editable ? (
        <span className="status-line__still" data-testid="status-setup">
          <SetupParts line={setup} phone={phone} />
        </span>
      ) : phone ? (
        <>
          {trigger(setup)({
            "aria-haspopup": "dialog",
            "aria-expanded": open,
            onClick: () => setOpen((v) => !v),
          })}
          {open
            ? panel(ws, (body, foot) => (
                <Sheet
                  open
                  onClose={() => setOpen(false)}
                  title={SETUP_TITLE}
                  hideTitle
                  padded={false}
                  className="setup-panel setup-panel--sheet"
                  footer={foot}
                >
                  {body}
                </Sheet>
              ))
            : null}
        </>
      ) : (
        <Popover
          open={open}
          onOpenChange={setOpen}
          placement="top-start"
          aria-label={SETUP_TITLE}
          className="setup-panel"
          trigger={trigger(setup)}
        >
          {open
            ? panel(ws, (body, foot) => (
                <>
                  {body}
                  {foot}
                </>
              ))
            : null}
        </Popover>
      )}
      <Helpers threadId={threadId} />
      {canOpen ? (
        <Button
          variant="ghost"
          size="sm"
          className="status-line__open"
          data-testid="status-open"
          aria-label={kept ? "Open the changes" : `${statusLineWords(changes)}. Open the changes`}
          title="Open the changes"
          onClick={onOpen ?? undefined}
        >
          {kept ? <span>Changes</span> : <ChangeParts parts={changes.parts} phone={phone} />}
        </Button>
      ) : changes.parts.length > 0 ? (
        <span className="status-line__still">
          <ChangeParts parts={changes.parts} phone={phone} />
        </span>
      ) : null}
      {changes.pr ? (
        changes.pr.href ? (
          <a
            className="polvo-link status-line__pr"
            data-testid="status-pr"
            href={changes.pr.href}
            target="_blank"
            rel="noreferrer"
          >
            <span className="status-line__pr-text">{changes.pr.text}</span>
            <Icon icon={ArrowSquareOutIcon} size={12} label="(opens GitHub)" />
          </a>
        ) : (
          <span className="status-line__pr" data-testid="status-pr">
            <span className="status-line__pr-text">{changes.pr.text}</span>
          </span>
        )
      ) : null}
      {question}
    </div>
  );
}
