// Pure operations on an automation's graph, in the shape @polvo/automations stores: one trigger,
// then steps; connections leave a step through a port (`out`, or `true` / `false` on a branch).
// The owner never wires anything by hand: every change here keeps the graph connected and tidy.
import {
  GRAPH_NODE_ID_RE,
  graphAncestors,
  graphDescendants,
  type AutomationEdge,
  type AutomationNode,
  type EditorCatalog,
} from "@polvo/shared";

export interface Graph {
  nodes: AutomationNode[];
  edges: AutomationEdge[];
}

export const OUT = "out";
export const portOf = (e: AutomationEdge) => e.sourcePort ?? OUT;

/** A readable, unique step id from a word ("ask", "ask_2"). Ids are what references point at. */
export function newStepId(graph: Graph, base: string): string {
  const clean =
    base
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^[^a-z]+/, "")
      .replace(/_+$/, "")
      .slice(0, 24) || "step";
  const taken = new Set(graph.nodes.map((n) => n.id));
  if (!taken.has(clean)) return clean;
  for (let i = 2; ; i++) {
    const id = `${clean}_${i}`;
    if (!taken.has(id) && GRAPH_NODE_ID_RE.test(id)) return id;
  }
}

const edgeId = (graph: Graph, source: string, port: string, target: string): string => {
  const base = `${source}${port === OUT ? "" : `_${port}`}_to_${target}`.slice(0, 60);
  const taken = new Set(graph.edges.map((e) => e.id));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
};

export function connect(graph: Graph, source: string, port: string, target: string): Graph {
  if (graph.edges.some((e) => e.source === source && portOf(e) === port && e.target === target))
    return graph;
  const edge: AutomationEdge = {
    id: edgeId(graph, source, port, target),
    source,
    target,
    ...(port === OUT ? {} : { sourcePort: port }),
  };
  return { ...graph, edges: [...graph.edges, edge] };
}

export interface NewStep {
  type: string;
  label: string;
  config: Record<string, unknown>;
  /** A word for its id: "ask", "publish". */
  idHint: string;
}

export function makeNode(graph: Graph, catalog: EditorCatalog, step: NewStep): AutomationNode {
  const kind = catalog.nodeTypes.find((t) => t.type === step.type)?.kind ?? "action";
  return {
    id: newStepId(graph, step.idHint),
    type: step.type,
    kind,
    label: step.label,
    config: step.config,
    position: { x: 0, y: 0 },
  };
}

export const triggerOf = (graph: Graph): AutomationNode | undefined =>
  graph.nodes.find((n) => n.kind === "trigger");

export const nodeById = (graph: Graph, id: string) => graph.nodes.find((n) => n.id === id);

/** Where a new step goes: on a connection, or after a step through one of its ports. */
export type Slot = { edgeId: string } | { after: string; port: string };

/** Adds a step in a slot: on a connection it sits between the two ends. */
export function insertStep(graph: Graph, slot: Slot, node: AutomationNode): Graph {
  let g: Graph = { ...graph, nodes: [...graph.nodes, node] };
  if ("edgeId" in slot) {
    const edge = graph.edges.find((e) => e.id === slot.edgeId);
    if (!edge) return graph;
    g = { ...g, edges: g.edges.filter((e) => e.id !== edge.id) };
    g = connect(g, edge.source, portOf(edge), node.id);
    const ports = node.type === "core.branch" ? ["true"] : [OUT];
    return connect(g, node.id, ports[0]!, edge.target);
  }
  return connect(g, slot.after, slot.port, node.id);
}

/**
 * Removes a step and joins what led into it to what came after. A branch keeps its "yes" path;
 * the steps that only its "otherwise" path reached go with it (the caller offers Undo).
 */
export function removeStep(graph: Graph, id: string): { graph: Graph; removed: string[] } {
  const node = nodeById(graph, id);
  if (!node || node.kind === "trigger") return { graph, removed: [] };
  const incoming = graph.edges.filter((e) => e.target === id);
  const isBranch = node.type === "core.branch";
  const keep = graph.edges
    .filter((e) => e.source === id && (!isBranch || portOf(e) === "true"))
    .map((e) => e.target);
  let g: Graph = {
    nodes: graph.nodes.filter((n) => n.id !== id),
    edges: graph.edges.filter((e) => e.source !== id && e.target !== id),
  };
  for (const inc of incoming)
    for (const child of keep) g = connect(g, inc.source, portOf(inc), child);
  let removed = [id];
  if (isBranch) {
    const no = graph.edges
      .filter((e) => e.source === id && portOf(e) === "false")
      .map((e) => e.target);
    const trig = triggerOf(g);
    const reached = trig ? graphDescendants(g, trig.id) : new Set<string>();
    const orphans = new Set<string>();
    for (const n of no)
      for (const d of [n, ...graphDescendants(graph, n)]) if (!reached.has(d)) orphans.add(d);
    removed = [id, ...orphans];
    g = {
      nodes: g.nodes.filter((n) => !orphans.has(n.id)),
      edges: g.edges.filter((e) => !orphans.has(e.source) && !orphans.has(e.target)),
    };
  }
  return { graph: g, removed };
}

/**
 * The steps in a simple chain around `id`: its one parent and one child, when both links are
 * plain (`out`). Moving swaps it with a neighbour in that chain.
 */
function chainLink(graph: Graph, id: string, dir: "up" | "down"): { a: string; b: string } | null {
  const plainSingle = (nid: string) => {
    const n = nodeById(graph, nid);
    if (!n || n.kind === "trigger" || n.type === "core.branch") return false;
    const ins = graph.edges.filter((e) => e.target === nid);
    const outs = graph.edges.filter((e) => e.source === nid);
    return ins.length === 1 && outs.length <= 1 && outs.every((e) => portOf(e) === OUT);
  };
  if (!plainSingle(id)) return null;
  if (dir === "up") {
    const parent = graph.edges.find((e) => e.target === id)!.source;
    if (!plainSingle(parent)) return null;
    if (graph.edges.filter((e) => e.source === parent).length !== 1) return null;
    return { a: parent, b: id };
  }
  const child = graph.edges.find((e) => e.source === id)?.target;
  if (!child || !plainSingle(child)) return null;
  return { a: id, b: child };
}

export const canMove = (graph: Graph, id: string, dir: "up" | "down") =>
  chainLink(graph, id, dir) !== null;

/** Swaps a step with the one before (up) or after (down) it in a chain. */
export function moveStep(graph: Graph, id: string, dir: "up" | "down"): Graph {
  const link = chainLink(graph, id, dir);
  if (!link) return graph;
  const { a, b } = link; // a leads into b; afterwards b leads into a
  const into = graph.edges.find((e) => e.target === a)!;
  const after = graph.edges.find((e) => e.source === b);
  const rest = graph.edges.filter((e) => e !== into && e.source !== a && e !== after);
  let g: Graph = { ...graph, edges: rest };
  g = connect(g, into.source, portOf(into), b);
  g = connect(g, b, OUT, a);
  if (after) g = connect(g, a, OUT, after.target);
  return g;
}

/** Moves a step to sit on another connection (drag to rearrange). */
export function moveStepTo(graph: Graph, id: string, slot: Slot): Graph {
  const node = nodeById(graph, id);
  if (!node || node.kind === "trigger" || node.type === "core.branch") return graph;
  if ("edgeId" in slot) {
    const edge = graph.edges.find((e) => e.id === slot.edgeId);
    if (!edge || edge.source === id || edge.target === id) return graph;
  } else if (slot.after === id) return graph;
  const { graph: without } = removeStep(graph, id);
  const target =
    "edgeId" in slot
      ? (() => {
          const e = graph.edges.find((x) => x.id === slot.edgeId)!;
          const same = without.edges.find(
            (x) => x.source === e.source && portOf(x) === portOf(e) && x.target === e.target,
          );
          return same ? { edgeId: same.id } : null;
        })()
      : slot;
  if (!target) return graph;
  return insertStep(without, target, { ...node });
}

export function replaceNode(graph: Graph, id: string, patch: Partial<AutomationNode>): Graph {
  return { ...graph, nodes: graph.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) };
}

/** Steps whose results `id` may use: the ones that lead into it. */
export const upstreamOf = (graph: Graph, id: string): Set<string> => graphAncestors(graph, id);

/** Adds an explicit connection (drag from one step to another). Refuses loops and triggers. */
export function addConnection(graph: Graph, source: string, port: string, target: string): Graph {
  const t = nodeById(graph, target);
  if (!t || t.kind === "trigger" || source === target) return graph;
  if (graphDescendants(graph, target).has(source)) return graph; // would make a loop
  return connect(graph, source, port, target);
}

// ---------- structure: the flow as nested blocks, for the list and the layout ----------

export type Block =
  | { kind: "step"; id: string }
  | { kind: "branch"; id: string; yes: Block[]; no: Block[] }
  | { kind: "parallel"; id: string; lanes: Block[][] };

/**
 * Reads the graph as a sequence from the trigger: a branch holds its two paths, a step with more
 * than one next step holds lanes that run at the same time, and a step that several paths lead
 * into (a join) comes after them. Steps that nothing reaches are listed at the end, so they can
 * still be seen and fixed.
 */
export function structure(graph: Graph): { blocks: Block[]; loose: string[] } {
  const has = (id: string) => graph.nodes.some((n) => n.id === id);
  const parents = (id: string) =>
    graph.edges.filter((e) => e.target === id && has(e.source)).length;
  const children = (id: string, port?: string) =>
    graph.edges
      .filter((e) => e.source === id && (port === undefined || portOf(e) === port) && has(e.target))
      .map((e) => e.target);
  const placed = new Set<string>();

  /** A run of steps from `start`. A lane stops before a join and hands it to its owner. */
  const seq = (
    start: string | undefined,
    lane: boolean,
  ): { blocks: Block[]; join: string | null } => {
    const blocks: Block[] = [];
    let cur = start;
    let check = lane;
    while (cur !== undefined && !placed.has(cur)) {
      if (check && parents(cur) > 1) return { blocks, join: cur };
      check = true;
      placed.add(cur);
      let next: string | null = null;
      if (nodeById(graph, cur)!.type === "core.branch") {
        const yes = seq(children(cur, "true")[0], true);
        const no = seq(children(cur, "false")[0], true);
        blocks.push({ kind: "branch", id: cur, yes: yes.blocks, no: no.blocks });
        next = yes.join ?? no.join;
      } else {
        blocks.push({ kind: "step", id: cur });
        const kids = children(cur);
        if (kids.length === 1) {
          cur = kids[0];
          continue;
        }
        if (kids.length > 1) {
          const lanes = kids.map((k) => seq(k, true));
          blocks.push({ kind: "parallel", id: cur, lanes: lanes.map((l) => l.blocks) });
          next = lanes.map((l) => l.join).find((j) => j !== null) ?? null;
        }
      }
      if (next === null) break;
      cur = next;
      check = false; // the owner of a split places its join
    }
    return { blocks, join: null };
  };

  const trigger = triggerOf(graph);
  const blocks = trigger ? seq(trigger.id, false).blocks : [];
  const loose = graph.nodes.filter((n) => !placed.has(n.id)).map((n) => n.id);
  return { blocks, loose };
}

/** The steps in reading order (the list on a phone, keyboard order on the canvas). */
export function readingOrder(graph: Graph): string[] {
  const out: string[] = [];
  const visit = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.kind === "step") out.push(b.id);
      else if (b.kind === "branch") {
        out.push(b.id);
        visit(b.yes);
        visit(b.no);
      } else for (const lane of b.lanes) visit(lane);
    }
  };
  const { blocks, loose } = structure(graph);
  visit(blocks);
  return [...out, ...loose];
}

// ---------- layout: top to bottom, tidy by itself ----------

export const CARD_W = 288;
export const CARD_H = 92;
const GAP_Y = 64;
const GAP_X = 40;

interface Placed {
  width: number;
  height: number;
  place: (x: number, y: number, out: Map<string, { x: number; y: number }>) => void;
}

function measure(blocks: Block[]): Placed {
  const parts = blocks.map((b): Placed => {
    if (b.kind === "step")
      return {
        width: CARD_W,
        height: CARD_H,
        place: (x, y, out) => out.set(b.id, { x: x - CARD_W / 2, y }),
      };
    if (b.kind === "branch") {
      const yes = measure(b.yes);
      const no = measure(b.no);
      const yesW = Math.max(yes.width, CARD_W);
      const noW = Math.max(no.width, CARD_W);
      const width = yesW + GAP_X + noW;
      const lanesH = Math.max(yes.height, no.height, CARD_H);
      return {
        width,
        height: CARD_H + GAP_Y + lanesH,
        place: (x, y, out) => {
          out.set(b.id, { x: x - CARD_W / 2, y });
          const left = x - width / 2;
          yes.place(left + yesW / 2, y + CARD_H + GAP_Y, out);
          no.place(left + yesW + GAP_X + noW / 2, y + CARD_H + GAP_Y, out);
        },
      };
    }
    const lanes = b.lanes.map(measure);
    const widths = lanes.map((l) => Math.max(l.width, CARD_W));
    const width = widths.reduce((s, w) => s + w, 0) + GAP_X * (lanes.length - 1);
    const height = Math.max(...lanes.map((l) => l.height));
    return {
      width,
      height,
      place: (x, y, out) => {
        let left = x - width / 2;
        lanes.forEach((l, i) => {
          l.place(left + widths[i]! / 2, y, out);
          left += widths[i]! + GAP_X;
        });
      },
    };
  });
  const width = Math.max(CARD_W, ...parts.map((p) => p.width));
  const height = parts.reduce((s, p) => s + p.height + GAP_Y, 0) - (parts.length ? GAP_Y : 0);
  return {
    width,
    height,
    place: (x, y, out) => {
      let top = y;
      for (const p of parts) {
        p.place(x, top, out);
        top += p.height + GAP_Y;
      }
    },
  };
}

/** Positions for every step: the trigger on top, each next step below, paths side by side. */
export function layout(graph: Graph): Graph {
  const { blocks, loose } = structure(graph);
  const m = measure(blocks);
  const pos = new Map<string, { x: number; y: number }>();
  m.place(0, 0, pos);
  loose.forEach((id, i) =>
    pos.set(id, {
      x: m.width / 2 + GAP_X + (i % 2) * (CARD_W + GAP_X),
      y: Math.floor(i / 2) * (CARD_H + GAP_Y),
    }),
  );
  return {
    ...graph,
    nodes: graph.nodes.map((n) => {
      const p = pos.get(n.id);
      return p && (p.x !== n.position.x || p.y !== n.position.y)
        ? { ...n, position: { x: Math.round(p.x), y: Math.round(p.y) } }
        : n;
    }),
  };
}
