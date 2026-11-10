// The flow you can see, drawn the way the team picture is: steps printed on the page (an agent is
// its own character), thin sky lines from node to node, no boxes. It lays itself out, top to
// bottom, with "add a step" on every connection and at every end. Dragging a step onto a
// connection moves it there, but nothing needs dragging.
import { CornersOutIcon } from "@phosphor-icons/react/dist/csr/CornersOut";
import { MinusIcon } from "@phosphor-icons/react/dist/csr/Minus";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import type { AutomationNode } from "@polvo/shared";
import { Button, Icon, IconButton } from "@polvo/ui";
import {
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  getBezierPath,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChange,
  type NodeProps,
} from "@xyflow/react";
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import "@xyflow/react/dist/base.css";

import { useEditor } from "./context";
import { CARD_H, CARD_W, layout, nodeById, portOf, readingOrder } from "./model/graph";
import { StepCard } from "./StepCard";
import { issueText } from "./StepPanel";

type StepData = { node: AutomationNode; open: { port: string; label: string }[] };
type StepNode = Node<StepData, "step">;
type LinkData = { label?: string; problem?: string; live?: boolean; between: string };
type LinkEdge = Edge<LinkData, "link">;

const PORT_WORDS: Record<string, string> = { true: "if yes", false: "otherwise" };

/**
 * Where a step's node sits across its width: the middle of the 44px node, after the step's 8px
 * inset (`--aed-rail-x` in editor.css). Lines arrive and leave there, so they run node to node.
 */
const RAIL_X = 30;
const FORK = 9;
const onRail: CSSProperties = { left: RAIL_X };

const StepNodeView = memo(function StepNodeView({ data }: NodeProps<StepNode>) {
  const api = useEditor();
  const { node, open } = data;
  const branch = node.type === "core.branch";
  return (
    <div
      className="aed-node"
      style={{ width: CARD_W }}
      data-ends={open.length > 0 ? open.length : undefined}
      data-branch={branch || undefined}
    >
      {node.kind !== "trigger" ? (
        <Handle
          type="target"
          position={Position.Top}
          className="aed-handle aed-handle--in"
          style={onRail}
        />
      ) : null}
      <StepCard node={node} />
      {branch ? (
        <>
          {/* both paths leave from under the step and fan out; a hair apart, so each can be dragged */}
          <Handle
            type="source"
            id="true"
            position={Position.Bottom}
            className="aed-handle"
            style={{ left: RAIL_X - FORK }}
          />
          <Handle
            type="source"
            id="false"
            position={Position.Bottom}
            className="aed-handle"
            style={{ left: RAIL_X + FORK }}
          />
        </>
      ) : (
        <Handle
          type="source"
          id="out"
          position={Position.Bottom}
          className="aed-handle"
          style={onRail}
        />
      )}
      {open.length > 0 ? (
        <div className="aed-node__ends nodrag nopan">
          {open.map((o) => (
            <Button
              key={o.port}
              size="sm"
              variant="secondary"
              leadingIcon={<Icon icon={PlusIcon} />}
              aria-label={`Add a step after ${node.label}${o.label ? `, ${o.label}` : ""}`}
              onClick={() => api.openAdd({ after: node.id, port: o.port })}
            >
              {o.label ? `Add ${o.label}` : "Add a step"}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
});

function LinkView({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps<LinkEdge>) {
  const api = useEditor();
  // A soft S from node to node, the curve the team picture draws.
  const [path, x, y] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  });
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        className="aed-link"
        data-problem={data?.problem ? "error" : undefined}
        data-live={data?.live || undefined}
      />
      <EdgeLabelRenderer>
        <div
          className="aed-link__label nodrag nopan"
          style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
        >
          {data?.label ? <span className="aed-link__port">{data.label}</span> : null}
          <IconButton
            size="sm"
            variant="secondary"
            icon={<Icon icon={PlusIcon} />}
            aria-label={`Add a step between ${data?.between ?? "these steps"}`}
            onClick={() => api.openAdd({ edgeId: id })}
          />
          {data?.problem ? (
            <span className="aed-link__problem" role="note">
              {data.problem}
            </span>
          ) : null}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

const nodeTypes = { step: StepNodeView };
const edgeTypes = { link: LinkView };

function Canvas() {
  const api = useEditor();
  const rf = useReactFlow();
  const laid = useMemo(() => layout(api.graph), [api.graph]);

  const built = useMemo((): StepNode[] => {
    const order = readingOrder(laid);
    const byOrder = [...laid.nodes].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    return byOrder.map((n) => {
      const ports = n.type === "core.branch" ? ["true", "false"] : ["out"];
      const open = ports
        .filter((p) => !laid.edges.some((e) => e.source === n.id && portOf(e) === p))
        .map((p) => ({ port: p, label: PORT_WORDS[p] ?? "" }));
      return {
        id: n.id,
        type: "step",
        position: n.position,
        data: { node: n, open },
        width: CARD_W,
        selected: api.selected === n.id,
        domAttributes: { "aria-roledescription": "step" },
      };
    });
  }, [laid, api.selected]);

  // xyflow measures the cards into this state; a new layout keeps those measures.
  const [nodes, setNodes] = useState<StepNode[]>(built);
  const [from, setFrom] = useState(built);
  if (from !== built) {
    setFrom(built);
    setNodes((prev) =>
      built.map((n) => ({ ...n, measured: prev.find((p) => p.id === n.id)?.measured })),
    );
  }

  const edges = useMemo((): LinkEdge[] => {
    return laid.edges.map((e) => {
      const s = nodeById(laid, e.source);
      const t = nodeById(laid, e.target);
      const issue = api.edgeIssues(e.id)[0];
      const problem = issue ? issueText(issue, api) : undefined;
      const sr = api.stepRun(e.source);
      const tr = api.stepRun(e.target);
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: portOf(e),
        type: "link",
        ariaLabel: `From ${s?.label ?? e.source} to ${t?.label ?? e.target}`,
        domAttributes: { "aria-roledescription": "connection" },
        data: {
          ...(PORT_WORDS[portOf(e)] ? { label: PORT_WORDS[portOf(e)] } : {}),
          ...(problem ? { problem } : {}),
          live:
            sr?.status === "succeeded" &&
            (tr?.status === "running" || (tr?.status === "waiting" && tr.waitingFor === "agent")),
          between: `${s?.label ?? e.source} and ${t?.label ?? e.target}`,
        },
      };
    });
  }, [laid, api]);

  // Keep everything in view as steps come and go.
  const count = laid.nodes.length;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => void rf.fitView({ padding: 0.2, maxZoom: 1, duration: 200 }), 30);
    return () => clearTimeout(t);
  }, [count, rf]);

  const onNodesChange = (changes: NodeChange<StepNode>[]) =>
    setNodes((ns) => applyNodeChanges(changes, ns));

  /** Dropped on a connection: the step moves there. Anywhere else: it goes back. */
  const onDragStop = (_: unknown, dragged: StepNode) => {
    const cx = dragged.position.x + CARD_W / 2;
    const cy = dragged.position.y + CARD_H / 2;
    let best: { id: string; d: number } | null = null;
    for (const e of laid.edges) {
      if (e.source === dragged.id || e.target === dragged.id) continue;
      const s = nodeById(laid, e.source)!;
      const t = nodeById(laid, e.target)!;
      const mx = (s.position.x + t.position.x) / 2 + CARD_W / 2;
      const my = (s.position.y + CARD_H + t.position.y) / 2;
      const d = Math.hypot(mx - cx, my - cy);
      if (d < 90 && (!best || d < best.d)) best = { id: e.id, d };
    }
    if (best) api.moveTo(dragged.id, { edgeId: best.id });
    else setNodes(built);
  };

  return (
    <ReactFlow<StepNode, LinkEdge>
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={onNodesChange}
      onNodeDragStop={onDragStop}
      onConnect={(c) => {
        if (c.source && c.target) api.connect(c.source, c.sourceHandle ?? "out", c.target);
      }}
      onPaneClick={() => api.select(null)}
      fitView
      fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
      minZoom={0.3}
      maxZoom={1.5}
      nodesConnectable
      nodesFocusable={false}
      edgesFocusable={false}
      elementsSelectable={false}
      ariaLabelConfig={{
        "node.a11yDescription.default": "Open a step to change it.",
        "node.a11yDescription.keyboardDisabled": "Open a step to change it.",
        "edge.a11yDescription.default": "A connection between two steps.",
        "handle.ariaLabel": "Drag to connect",
      }}
      deleteKeyCode={null}
      proOptions={{ hideAttribution: true }}
      className="aed-flow"
      aria-label="The flow"
    >
      <Zoom />
    </ReactFlow>
  );
}

function Zoom() {
  const rf = useReactFlow();
  return (
    <div className="aed-zoom">
      <IconButton
        size="sm"
        variant="secondary"
        icon={<Icon icon={PlusIcon} />}
        aria-label="Zoom in"
        onClick={() => void rf.zoomIn()}
      />
      <IconButton
        size="sm"
        variant="secondary"
        icon={<Icon icon={MinusIcon} />}
        aria-label="Zoom out"
        onClick={() => void rf.zoomOut()}
      />
      <IconButton
        size="sm"
        variant="secondary"
        icon={<Icon icon={CornersOutIcon} />}
        aria-label="Fit the whole flow"
        onClick={() => void rf.fitView({ padding: 0.2, maxZoom: 1, duration: 200 })}
      />
    </div>
  );
}

export function Flow() {
  return (
    <ReactFlowProvider>
      <Canvas />
    </ReactFlowProvider>
  );
}
