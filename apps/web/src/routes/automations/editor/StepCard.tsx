// One step as the owner sees it: who or what does it (an agent's face, a clock, a hand), its name
// and one line about what it is set to do. The same card sits on the flow and in the phone list.
import type { AutomationNode, NodeRunDto } from "@polvo/shared";
import { AgentAvatar, Badge, Button, Card } from "@polvo/ui";
import {
  CircleHelp,
  Clock,
  Globe,
  Hand,
  Hash,
  MessageSquare,
  Play,
  Search,
  Split,
  Wrench,
} from "lucide-react";
import type { ReactNode } from "react";

import { agentSeed } from "../../../lib/agents";
import { useEditor } from "./context";
import { asksFirst, stepLook, type StepLook } from "./model/words";

const ICONS: Record<Exclude<StepLook, "agent">, ReactNode> = {
  clock: <Clock />,
  "hand-start": <Play />,
  ok: <Hand />,
  message: <MessageSquare />,
  branch: <Split />,
  tool: <Wrench />,
  publish: <Globe />,
  slack: <Hash />,
  research: <Search />,
  unknown: <CircleHelp />,
};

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

export function StepIcon({ node }: { node: AutomationNode }) {
  const api = useEditor();
  const look = stepLook(node, api.catalog);
  if (look === "agent") {
    const agent = api.agents.find((a) => a.id === node.config.agentId);
    const r = api.stepRun(node.id);
    const state = asksYou(r)
      ? "waiting"
      : r?.status === "running" || r?.status === "waiting"
        ? "working"
        : r?.status === "failed" && r.reason !== "denied" && r.reason !== "stopped"
          ? "error"
          : "idle";
    return (
      <span className="aed-icon aed-icon--agent" aria-hidden>
        <AgentAvatar
          seed={agentSeed(agent ?? { name: "agent", avatarSeed: null })}
          size="md"
          state={state}
        />
      </span>
    );
  }
  return (
    <span className="aed-icon" data-look={look} aria-hidden>
      {ICONS[look]}
    </span>
  );
}

/** The card's body. `actions` sit at its end (the list's "…" menu). */
export function StepCard({
  node,
  actions,
  compact,
}: {
  node: AutomationNode;
  actions?: ReactNode;
  compact?: boolean;
}) {
  const api = useEditor();
  const issues = api.issuesOf(node.id);
  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.length - errors;
  const r = api.stepRun(node.id);
  const outward = asksFirst(node, api.catalog);
  const trigger = node.kind === "trigger";
  const summary = api.summaryOf(node);

  return (
    <Card
      interactive
      className="aed-card"
      data-trigger={trigger || undefined}
      data-selected={api.selected === node.id || undefined}
      data-problem={errors > 0 ? "error" : warnings > 0 ? "warning" : undefined}
      data-run={
        r ? (asksYou(r) ? "waiting" : r.status === "waiting" ? "running" : r.status) : undefined
      }
      data-compact={compact || undefined}
    >
      {/* The card's whole face opens its settings (a plain button: the Card draws it). */}
      <button
        type="button"
        className="aed-card__main"
        onClick={() => api.select(node.id)}
        aria-label={`${trigger ? "Starts: " : ""}${node.label}. ${summary}${errors ? `. ${errors === 1 ? "1 thing" : `${errors} things`} to fix` : ""}${r ? `. ${runWords(r)}` : ""}`}
      >
        <StepIcon node={node} />
        <span className="aed-card__text">
          <span className="aed-card__kicker">{trigger ? "When" : null}</span>
          <span className="aed-card__title">{node.label}</span>
          <span className="aed-card__summary">{summary}</span>
          <span className="aed-card__tags">
            {outward ? (
              <Badge variant="warning">
                <Hand size={12} aria-hidden /> Asks you first
              </Badge>
            ) : null}
            {errors > 0 ? (
              <Badge variant="danger">
                {errors === 1 ? "1 thing to fix" : `${errors} things to fix`}
              </Badge>
            ) : null}
            {errors === 0 && warnings > 0 ? (
              <Badge variant="warning">{warnings === 1 ? "1 tip" : `${warnings} tips`}</Badge>
            ) : null}
            {r ? (
              <Badge
                variant={
                  r.status === "failed"
                    ? "danger"
                    : r.status === "succeeded"
                      ? "success"
                      : "neutral"
                }
              >
                {runWords(r)}
              </Badge>
            ) : null}
          </span>
        </span>
      </button>
      {asksYou(r) ? (
        <div className="aed-card__decide">
          <Button size="sm" variant="primary" onClick={() => api.decide(node.id, "approve")}>
            Yes, go on
          </Button>
          <Button size="sm" variant="secondary" onClick={() => api.decide(node.id, "deny")}>
            No, stop
          </Button>
        </div>
      ) : null}
      {actions ? <div className="aed-card__actions">{actions}</div> : null}
    </Card>
  );
}
