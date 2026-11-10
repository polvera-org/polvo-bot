import { useId } from "react";

import {
  APPROVAL_R,
  NODE_PAD,
  TALL,
  WIDE,
  type DiagramLabel,
  type DiagramLayout,
  type DiagramLegendItem,
} from "./machine";

const TITLE =
  "How one message travels through polvo: you, the chat, the router, a wrapped harness, the session's worktree and the tool proxy.";

function Label({ label, size }: { label: DiagramLabel; size: number }) {
  return (
    <text
      className="www-diagram__text"
      x={label.x}
      y={label.y}
      fontSize={size}
      textAnchor={label.anchor ?? "start"}
      transform={label.vertical ? `rotate(-90 ${label.x} ${label.y})` : undefined}
    >
      {label.text}
    </text>
  );
}

function ApprovalMark({ x, y, r }: { x: number; y: number; r: number }) {
  return (
    <g>
      <circle className="www-diagram__approval" cx={x} cy={y} r={r} />
      <text
        className="www-diagram__approval-text"
        x={x}
        y={y}
        fontSize={r}
        textAnchor="middle"
        dominantBaseline="central"
      >
        A
      </text>
    </g>
  );
}

/** Rounded like the app's cards (16px at the drawing's own scale), friendly but still boxes. */
const NODE_RADIUS = 14;
const LEGEND_RADIUS = 5;

function LegendItem({ item, size }: { item: DiagramLegendItem; size: number }) {
  return (
    <g>
      {item.kind === "approval" ? (
        <ApprovalMark x={item.x + 13} y={item.y} r={11} />
      ) : (
        <rect
          className={
            item.kind === "foreign"
              ? "www-diagram__node www-diagram__node--foreign"
              : "www-diagram__node"
          }
          x={item.x + 1}
          y={item.y - 8}
          width={24}
          height={16}
          rx={LEGEND_RADIUS}
        />
      )}
      <text
        className="www-diagram__text"
        x={item.x + 36}
        y={item.y}
        fontSize={size}
        dominantBaseline="central"
      >
        {item.text}
      </text>
    </g>
  );
}

function Diagram({ layout, variant }: { layout: DiagramLayout; variant: "wide" | "tall" }) {
  const id = useId();
  const titleId = `${id}-title`;
  const headId = `${id}-head`;
  const lineHeight = layout.textSize * 1.5;
  return (
    <svg
      className={`www-diagram www-diagram--${variant}`}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-labelledby={titleId}
      focusable="false"
    >
      <title id={titleId}>{TITLE}</title>
      <defs>
        <marker
          id={headId}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path className="www-diagram__head" d="M0 0 10 5 0 10z" />
        </marker>
      </defs>

      {layout.edges.map((edge) => (
        <g key={edge.d}>
          <path className="www-diagram__edge" d={edge.d} markerEnd={`url(#${headId})`} />
          {edge.label ? <Label label={edge.label} size={layout.labelSize} /> : null}
        </g>
      ))}

      {layout.nodes.map((node) => (
        <g key={node.id}>
          <rect
            className={
              node.foreign ? "www-diagram__node www-diagram__node--foreign" : "www-diagram__node"
            }
            x={node.x}
            y={node.y}
            width={node.w}
            height={node.h}
            rx={NODE_RADIUS}
          />
          <text
            className="www-diagram__title"
            x={node.x + NODE_PAD}
            y={node.y + NODE_PAD + layout.titleSize * 0.78}
            fontSize={layout.titleSize}
          >
            {node.title}
          </text>
          {node.lines.map((line, i) => (
            <text
              key={line}
              className="www-diagram__text"
              x={node.x + NODE_PAD}
              y={node.y + NODE_PAD + layout.titleSize + lineHeight * (i + 1) - 2}
              fontSize={layout.textSize}
            >
              {line}
            </text>
          ))}
        </g>
      ))}

      {layout.approvals.map((a) => (
        <ApprovalMark key={`${a.x}-${a.y}`} x={a.x} y={a.y} r={APPROVAL_R} />
      ))}

      {layout.legend.map((item) => (
        <LegendItem key={item.kind} item={item} size={layout.textSize} />
      ))}
    </svg>
  );
}

/**
 * fig. 2, the exact diagram. Two hand-placed drawings of the same machine: CSS shows the wide
 * one on large screens and the tall one elsewhere, so only one is ever exposed. The numbered
 * steps beside it say the same thing in words.
 */
export function MachineDiagram() {
  return (
    <>
      <Diagram layout={WIDE} variant="wide" />
      <Diagram layout={TALL} variant="tall" />
    </>
  );
}
