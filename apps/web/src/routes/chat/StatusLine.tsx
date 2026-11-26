import { GitBranchIcon } from "@phosphor-icons/react/dist/csr/GitBranch";
import type { SessionDto } from "@polvo/shared";
import { Button, Icon } from "@polvo/ui";
import { useMemo } from "react";

import { useWorkspaces } from "../../api";
import { useThreadProposals } from "../../api/proposals";
import { useThreadWork } from "../../api/work";
import type { Row } from "./history";
import { statusLineOf, statusLineWords, type StatusPart } from "./workState";

/** What the folder held when the newest finished turn of this conversation ended. */
function lastReport(rows: readonly Row[], sessionId: string | null) {
  if (!sessionId) return null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.kind === "turn" && r.sessionId === sessionId && r.run.report) return r.run.report;
  }
  return null;
}

function Parts({ parts }: { parts: readonly StatusPart[] }) {
  return (
    <span className="status-line__parts" aria-hidden="true">
      {parts.map((p) => (
        <span
          key={p.key}
          className={`status-line__part status-line__part--${p.key}${p.tone === "waiting" ? " is-waiting" : ""}`}
          data-part={p.key}
        >
          {p.text}
        </span>
      ))}
    </span>
  );
}

/**
 * The line under the message box of a chat that works in a folder: its branch, uncommitted files,
 * kept work not sent yet and its pull request. It opens the Changes sheet, where keeping,
 * discarding and opening a pull request are. Nothing at all for a chat without a folder.
 */
export function StatusLine({
  threadId,
  session,
  workspaceName,
  rows,
  mergedInto,
  onOpen,
}: {
  threadId: string;
  session: SessionDto | null;
  workspaceName: string | null;
  rows: readonly Row[];
  mergedInto: { title: string } | null;
  /** Open the Changes sheet. Null: the line is only read (an archived or deleted agent's chat). */
  onOpen: (() => void) | null;
}) {
  const hasFolder = workspaceName !== null;
  const workspaces = useWorkspaces().data;
  const proposals = useThreadProposals(threadId, hasFolder).data;
  const work = useThreadWork(hasFolder ? threadId : "").data;
  const report = useMemo(() => lastReport(rows, session?.id ?? null), [rows, session?.id]);
  const parts = statusLineOf({
    session,
    workspaceName,
    baseBranch: workspaces?.find((w) => w.id === session?.workspaceId)?.defaultBranch ?? null,
    report,
    proposals: proposals ?? [],
    work: work ?? [],
    threadId,
    mergedInto,
  });
  if (!parts) return null;
  const words = statusLineWords(parts);
  const waiting = parts.some((p) => p.tone === "waiting");
  // No copy to look at: before the first message, and after the lead merged a child.
  const still = !onOpen || !session?.branch || mergedInto !== null;
  if (still) {
    return (
      <p className="status-line status-line--still" data-testid="status-line">
        <Icon icon={GitBranchIcon} size={14} />
        <span className="chat-sr">{words}</span>
        <Parts parts={parts} />
      </p>
    );
  }
  return (
    <Button
      variant="ghost"
      size="sm"
      className={`status-line${waiting ? " status-line--waiting" : ""}`}
      data-testid="status-line"
      leadingIcon={<Icon icon={GitBranchIcon} size={14} />}
      aria-label={`${words}. Open the changes`}
      title="Open the changes"
      onClick={onOpen}
    >
      <Parts parts={parts} />
    </Button>
  );
}
