// One step as the owner sees it, printed on the page: who or what does it (the agent itself, or
// an icon in a ring), its name and one line about what it is set to do. No box round it: the
// flow's line runs from node to node. The same piece sits on the flow and in the phone list.
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import type { AutomationNode, NodeRunDto } from "@polvo/shared";
import { Badge, Button, Card, Icon, StatusPill, type StatusTone } from "@polvo/ui";
import type { ReactNode } from "react";

import { StepGlyph, glyphStateOf, useAutomationContext } from "../parts";
import { useEditor } from "./context";
import { asksFirst, stepLook } from "./model/words";

export function runWords(r: NodeRunDto): string {
  if (r.status === "waiting")
    return r.waitingFor === "approval" ? "Waiting for your OK" : "Working…";
  if (r.status === "running") return "Working…";
  if (r.status === "failed")
    return r.reason === "denied"
      ? "You said no"
      : r.reason === "stopped"
        ? "Stopped"
        : r.reason === "expired"
          ? "Nobody answered"
          : "Didn't work";
  return { pending: "Not yet", succeeded: "Done", skipped: "Skipped" }[r.status];
}

/** The step waits for the owner's yes or no. */
const asksYou = (r: NodeRunDto | undefined) =>
  r?.status === "waiting" && r.waitingFor === "approval";

/** How a step's run reads, in the kit's status look. A no, or a stop, is the owner's choice: nothing broke. */
export function runTone(r: NodeRunDto): StatusTone {
  if (asksYou(r)) return "needs";
  if (r.status === "failed")
    return r.reason === "denied" || r.reason === "stopped" ? "quiet" : "failed";
  if (r.status === "succeeded") return "done";
  if (r.status === "running" || r.status === "waiting") return "working";
  return "quiet";
}

/** The step's node. During a run an agent wears its state; any other step fills its ring. */
export function StepIcon({ node }: { node: AutomationNode }) {
  const api = useEditor();
  const cx = useAutomationContext();
  const look = stepLook(node, api.catalog);
  const r = api.stepRun(node.id);
  return (
    <StepGlyph
      look={look}
      agent={look === "agent" ? cx.agentOf(node) : undefined}
      state={r ? glyphStateOf(r) : "idle"}
    />
  );
}

/** The step. `actions` sit at its end (the list's "…" menu). */
export function StepCard({ node, actions }: { node: AutomationNode; actions?: ReactNode }) {
  const api = useEditor();
  const issues = api.issuesOf(node.id);
  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.length - errors;
  const r = api.stepRun(node.id);
  const outward = asksFirst(node, api.catalog);
  const trigger = node.kind === "trigger";
  const summary = api.summaryOf(node);

  return (
    <div
      className="aed-step"
      data-trigger={trigger || undefined}
      data-selected={api.selected === node.id || undefined}
      data-problem={errors > 0 ? "error" : warnings > 0 ? "warning" : undefined}
      data-run={
        r ? (asksYou(r) ? "waiting" : r.status === "waiting" ? "running" : r.status) : undefined
      }
      data-actions={actions ? true : undefined}
    >
      {/* The whole step opens its settings. */}
      <button
        type="button"
        className="aed-step__main"
        onClick={() => api.select(node.id)}
        aria-label={`${trigger ? "Starts: " : ""}${node.label}. ${summary}${errors ? `. ${errors === 1 ? "1 thing" : `${errors} things`} to fix` : ""}${r ? `. ${runWords(r)}` : ""}`}
      >
        <StepIcon node={node} />
        <span className="aed-step__text">
          <span className="aed-step__kicker">{trigger ? "When" : null}</span>
          <span className="aed-step__title">{node.label}</span>
          <span className="aed-step__summary">{summary}</span>
          <span className="aed-step__tags">
            {outward ? (
              <Badge variant="warning">
                <Icon icon={HandPalmIcon} size={12} /> Asks you first
              </Badge>
            ) : null}
            {errors > 0 ? (
              <Badge variant="danger">
                {errors === 1 ? "1 thing to fix" : `${errors} things to fix`}
              </Badge>
            ) : null}
            {errors === 0 && warnings > 0 ? (
              // A tip is not the owner's turn: neutral, never lime.
              <Badge>{warnings === 1 ? "1 tip" : `${warnings} tips`}</Badge>
            ) : null}
            {r ? <StatusPill tone={runTone(r)}>{runWords(r)}</StatusPill> : null}
          </span>
        </span>
      </button>
      {asksYou(r) ? (
        /* The yes and the no, in the one consent card of the screen. No character inside it. */
        <Card variant="consent" className="aed-step__decide">
          {/* The question with its answers, printed literally (Markdown could hide a link). */}
          <p className="aed-step__question">{r?.summary || "Shall it go on?"}</p>
          <Button size="sm" variant="primary" onClick={() => api.decide(node.id, "approve")}>
            Yes, go on
          </Button>
          <Button size="sm" variant="secondary" onClick={() => api.decide(node.id, "deny")}>
            No, stop
          </Button>
        </Card>
      ) : null}
      {actions ? <div className="aed-step__actions">{actions}</div> : null}
    </div>
  );
}
