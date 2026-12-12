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
  if (n.policy && Object.keys(n.policy).length > 0) lines.push(`Policy: ${JSON.stringify(n.policy)}`);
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

type Edge = Graph["edges"][number];
interface Connection {
  status: "added" | "removed";
  text: string;
}

/** "A → B", with the port a branch leaves by: the connections that are new and those that are gone. */
function connectionRows(before: Graph | null, after: Graph): Connection[] {
  const key = (e: Edge) => `${e.source}\u0000${e.sourcePort ?? "out"}\u0000${e.target}`;
  const words = (graph: Graph, e: Edge) => {
    const name = (id: string) => {
      const n = graph.nodes.find((x) => x.id === id);
      return n ? nameOf(n) : id;
    };
    const port = e.sourcePort && e.sourcePort !== "out" ? ` (${e.sourcePort})` : "";
    return `${name(e.source)} → ${name(e.target)}${port}`;
  };
  const was = before?.edges ?? [];
  const wasKeys = new Set(was.map(key));
  const nowKeys = new Set(after.edges.map(key));
  return [
    ...was.filter((e) => !nowKeys.has(key(e))).map((e) => ({ status: "removed" as const, text: words(before!, e) })),
    ...after.edges.filter((e) => !wasKeys.has(key(e))).map((e) => ({ status: "added" as const, text: words(after, e) })),
  ];
}

/** The proposal's steps in the order the editor reads them, the removed ones last. */
function stepRows(proposal: Proposal) {
  const facts = readDiff(proposal.graphDiff);
  const saved = proposal.state === "open" ? proposal.current : proposal.beforeSnapshot;
  const before = readGraph(saved)?.nodes ?? [];
  const after = proposal.payload.graph;
  const byId = (steps: Step[]) => new Map(steps.map((s) => [s.id, s]));
  const was = byId(before);
  const now = byId(after.nodes);
  const graph = {
    nodes: after.nodes.map((n): AutomationNode => ({ ...n, kind: n.kind ?? (n.type === "core.schedule" ? "trigger" : "action") })),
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
  return { rows, connections: connectionRows(readGraph(saved), proposal.payload.graph) };
}

/**
 * What an automation proposal does to its steps: each step added, removed, edited (with the
 * settings that changed) or untouched, in the order the editor reads them.
 */
export function AutomationProposalDiff({ proposal }: { proposal: Proposal }) {
  const { rows, connections } = stepRows(proposal);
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
      {connections.length > 0 && (
        <ul className="review-automation__connections" aria-label="Connections">
          {connections.map((c) => (
            <li key={`${c.status}:${c.text}`} className={`review-automation__connection review-automation__connection--${c.status}`}>
              <span className="review-automation__mark" aria-hidden="true">
                {c.status === "added" ? "+" : "−"}
              </span>
              <span className="polvo-sr-only">{c.status === "added" ? "Added" : "Removed"}: </span>
              {c.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
