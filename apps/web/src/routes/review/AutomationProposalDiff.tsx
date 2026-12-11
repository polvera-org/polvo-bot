import { automationGraphSchema, graphIssueSchema } from "@polvo/shared";
import type { AutomationNode, ChangeProposalDetail } from "@polvo/shared";

import { LineDiff } from "../../components/WritingHelp";
import { canDiff, diffHunks, type DiffLine } from "../../lib/diff";
import { readingOrder } from "../automations/editor/model/graph";

type Proposal = Extract<ChangeProposalDetail, { kind: "automation" }>;
type Graph = NonNullable<ReturnType<typeof readGraph>>;
type Step = Graph["nodes"][number];

interface GraphDiff {
  added: string[];
  removed: string[];
  changed: string[];
  edgesChanged: boolean;
}
const NO_DIFF: GraphDiff = { added: [], removed: [], changed: [], edgesChanged: false };

const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

/** The server's `graphDiff` (JSON on the wire); anything else reads as "nothing changed". */
function readDiff(raw: unknown): GraphDiff {
  const d = (raw ?? {}) as Record<string, unknown>;
  return isStrings(d.added) && isStrings(d.removed) && isStrings(d.changed)
    ? { added: d.added, removed: d.removed, changed: d.changed, edgesChanged: d.edgesChanged === true }
    : NO_DIFF;
}

/** The graph of a saved automation's snapshot (`{ name, …, graph }`), or null when it has none. */
function readGraph(snapshot: unknown) {
  const graph = (snapshot as { graph?: unknown } | null)?.graph;
  const parsed = automationGraphSchema.safeParse(graph);
  return parsed.success ? parsed.data : null;
}

const MARK = { added: "+", removed: "−", changed: "~", same: " " } as const;
const WORD = {
  added: "Added",
  removed: "Removed",
  changed: "Edited",
  same: "Unchanged",
} as const;
type Status = keyof typeof MARK;

const nameOf = (n: Step) => n.label || n.type;

/** One line per setting of a step, a long text on as many lines as it has: what a diff can show. */
function fieldLines(n: Step): string {
  const lines = [`Name: ${n.label}`, `Type: ${n.type}`];
  for (const [key, value] of Object.entries(n.config)) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    lines.push(`${key}: ${text}`);
  }
  return lines.join("\n");
}

const wholly = (text: string, kind: DiffLine["kind"]): DiffLine[] =>
  text.split("\n").map((line) => ({ kind, text: line }));

/**
 * Every setting of an added step as added lines, of a removed one as removed lines, and of an
 * edited one as hunks; a diff too large to compute shows the whole new text. Nothing is cut.
 */
function stepLines(status: Status, before: Step | undefined, after: Step): DiffLine[][] {
  if (status === "added") return [wholly(fieldLines(after), "added")];
  if (status === "removed") return [wholly(fieldLines(after), "removed")];
  if (status !== "changed" || !before) return [];
  const a = fieldLines(before);
  const b = fieldLines(after);
  return canDiff(a, b) ? diffHunks(a, b) : [wholly(b, "added")];
}

interface Row {
  step: Step;
  status: Status;
  hunks: DiffLine[][];
}

/** The proposal's steps in the order the editor reads them, the removed ones last. */
function stepRows(proposal: Proposal) {
  const facts = readDiff(proposal.graphDiff);
  const before = readGraph(proposal.state === "open" ? proposal.current : proposal.beforeSnapshot)?.nodes ?? [];
  const after = proposal.payload.graph;
  const byId = (steps: Step[]) => new Map(steps.map((s) => [s.id, s]));
  const was = byId(before);
  const now = byId(after.nodes);
  const graph = {
    nodes: after.nodes.map((n): AutomationNode => ({ ...n, kind: n.kind ?? "action" })),
    edges: after.edges,
  };
  const rows = readingOrder(graph).flatMap((id): Row[] => {
    const step = now.get(id);
    if (!step) return [];
    const status: Status = facts.added.includes(id)
      ? "added"
      : facts.changed.includes(id)
        ? "changed"
        : "same";
    const earlier = was.get(id);
    return [{ step, status, hunks: stepLines(status, earlier, step) }];
  });
  for (const id of facts.removed) {
    const step = was.get(id);
    if (step) rows.push({ step, status: "removed", hunks: stepLines("removed", undefined, step) });
  }
  return { rows, edgesChanged: facts.edgesChanged };
}

/**
 * What an automation proposal does to its steps: each step added, removed, edited (with the
 * settings that changed) or untouched, in the order the editor reads them.
 */
export function AutomationProposalDiff({ proposal }: { proposal: Proposal }) {
  const { rows, edgesChanged } = stepRows(proposal);
  const shown = rows.filter((r) => r.status !== "same");
  const unchanged = rows.filter((r) => r.status === "same");
  const issues = graphIssueSchema.array().safeParse(proposal.issues);
  const problems = !proposal.payload.enabled && issues.success ? issues.data : [];
  return (
    <div className="review-automation">
      {problems.length > 0 && (
        <ul className="review-automation__issues" aria-label="Still to fix before it can be switched on">
          {problems.map((issue, i) => (
            <li key={i}>{issue.message}</li>
          ))}
        </ul>
      )}
      <ol className="review-automation__steps" aria-label="Steps">
        {shown.map(({ step, status, hunks }) => (
          <li key={`${status}:${step.id}`} className={`review-automation__step review-automation__step--${status}`}>
            <p className="review-automation__name">
              <span className="review-automation__mark" aria-hidden="true">
                {MARK[status]}
              </span>
              <span className="polvo-sr-only">{WORD[status]}: </span>
              {nameOf(step)}
              <span className="review-automation__type">{step.type}</span>
            </p>
            {hunks.map((hunk, i) => (
              <LineDiff key={i} lines={hunk} label={`Changes to ${nameOf(step)}`} />
            ))}
          </li>
        ))}
      </ol>
      {unchanged.length > 0 && (
        <details className="review-automation__unchanged">
          <summary>Unchanged steps ({unchanged.length})</summary>
          <ol aria-label="Unchanged steps" className="review-automation__steps">
            {unchanged.map(({ step }) => (
              <li key={step.id} className="review-automation__step review-automation__step--same">
                <p className="review-automation__name">
                  {nameOf(step)}
                  <span className="review-automation__type">{step.type}</span>
                </p>
                <LineDiff lines={wholly(fieldLines(step), "same")} label={`Settings of ${nameOf(step)}`} />
              </li>
            ))}
          </ol>
        </details>
      )}
      {edgesChanged && (
        <p className="review-automation__note">The connections between steps changed.</p>
      )}
    </div>
  );
}
