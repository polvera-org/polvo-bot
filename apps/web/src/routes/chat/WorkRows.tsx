import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { Badge, Button, Icon, StatusPill } from "@polvo/ui";
import { useState } from "react";

import { useChildren, useThreadWork, type Child, type SessionWork } from "../../api";
import { safeHref } from "../../lib/links";
import { checksStatus, prStatus, workBranch, workPushed } from "../../lib/work";
import { WorkChangesSheet } from "./sheets";

import "./work.css";

/** The helper a row belongs to: the child whose chat the row's session is a segment of. */
function helperOf(w: SessionWork, children: readonly Child[]): Child | null {
  return children.find((c) => c.threadId === w.threadId) ?? null;
}

function WorkRow({ work: w, helper }: { work: SessionWork; helper: Child | null }) {
  const [viewing, setViewing] = useState(false);
  const branch = workBranch(w);
  const pr = w.pr ? prStatus(w.pr) : null;
  const checks = w.remoteBranch ? checksStatus(w.checks.state, w.seenAt) : null;
  const prHref = safeHref(w.pr?.url);
  const checksHref = safeHref(w.checks.url);
  return (
    <li
      className="work-row"
      data-testid="work-row"
      aria-label={[branch ?? "Not on GitHub yet", helper ? `from ${helper.title}` : null, pr?.label]
        .filter(Boolean)
        .join(", ")}
    >
      <div className="work-row__main">
        <span className="work-row__branch">{branch ?? "Not on GitHub yet"}</span>
        <p className="work-row__facts">
          {helper ? <span>From {helper.title}</span> : null}
          {w.workspaceName ? <span>{w.workspaceName}</span> : null}
          <span>{workPushed(w)}</span>
        </p>
        {w.outsidePrefix || w.rewrittenAt ? (
          <p className="work-row__flags">
            {w.outsidePrefix ? <Badge variant="warning">Pushed outside polvo/</Badge> : null}
            {w.rewrittenAt ? <Badge variant="warning">History was rewritten</Badge> : null}
          </p>
        ) : null}
        {w.pr ? (
          <p className="work-row__pr">
            {prHref ? (
              <a className="work-row__link" href={prHref} target="_blank" rel="noreferrer">
                #{w.pr.number} {w.pr.title}
              </a>
            ) : (
              <span>
                #{w.pr.number} {w.pr.title}
              </span>
            )}
          </p>
        ) : null}
      </div>
      <div className="work-row__status">
        {pr ? (
          <StatusPill tone={pr.tone} data-testid="work-pr">
            {pr.label}
          </StatusPill>
        ) : null}
        {checks ? (
          checksHref ? (
            <a className="work-row__link" href={checksHref} target="_blank" rel="noreferrer">
              <StatusPill tone={checks.tone} data-testid="work-checks">
                {checks.label}
              </StatusPill>
            </a>
          ) : (
            <StatusPill tone={checks.tone} data-testid="work-checks">
              {checks.label}
            </StatusPill>
          )
        ) : null}
        <div className="work-row__actions">
          <Button size="sm" variant="ghost" onClick={() => setViewing(true)}>
            View changes
          </Button>
          {prHref ? (
            <a
              className="polvo-link work-row__out"
              href={prHref}
              target="_blank"
              rel="noreferrer"
            >
              Open on GitHub
              <Icon icon={ArrowSquareOutIcon} size={14} label="(opens GitHub)" />
            </a>
          ) : null}
        </div>
      </div>
      <WorkChangesSheet
        open={viewing}
        onClose={() => setViewing(false)}
        work={w}
        branch={w.remoteBranch ?? w.workspaceName ?? "this folder"}
      />
    </li>
  );
}

/**
 * In the Changes sheet (agent-computer design 8.5): the chat's work as GitHub has it, one row per
 * folder with pushed or unpushed work, then its helpers' rows, each with its pull request, its
 * checks and what it changes. Read-only: nothing to approve. Nothing at all when no folder has
 * work.
 */
export function WorkRows({ threadId }: { threadId: string }) {
  const work = useThreadWork(threadId);
  const children = useChildren(threadId);
  const list = work.data ?? [];
  if (list.length === 0) return null;
  return (
    <section className="work-rows sheet-section" aria-label="Work on GitHub" data-testid="work-rows">
      <h3 className="sheet-section__head polvo-label">On GitHub</h3>
      <ul className="work-rows__list" role="list">
        {list.map((w) => (
          <WorkRow
            key={`${w.sessionId}:${w.workspaceId}`}
            work={w}
            helper={helperOf(w, children.data ?? [])}
          />
        ))}
      </ul>
    </section>
  );
}
